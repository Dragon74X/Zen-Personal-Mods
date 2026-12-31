import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isIPv6 } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const handin = process.env.HANDIN_DIR || "/mnt/project-files/handin";
const valuesFile = process.env.PRIVACY_VALUES || "/mnt/project-files/private/privacy-values.txt";
const stop = message => { console.error(`upload stopped: ${message}`); process.exit(1); };

const run = (command, args, options = {}) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 1 << 30, ...options });
const git = (...args) => run("git", ["-c", "core.quotePath=false", ...args]).replace(/\n$/, "");

const handIn = ([state, branch, title, bodyFile]) => {
  if (!["finished", "checkpoint"].includes(state) || !bodyFile) stop("use: hand-in <finished|checkpoint> <branch> <title> <body file>");
  if (/^(main|master)$/.test(branch)) stop("the target branch must not be main");
  const body = readFileSync(bodyFile, "utf8");
  if (state === "checkpoint" && !/^Next step:/m.test(body)) stop("a checkpoint body needs a line that starts with \"Next step:\"");
  if (git("status", "--porcelain", "--untracked-files=no")) stop("commit your changes first");
  if (git("rev-list", "--count", "origin/main..HEAD") === "0") stop("there is no commit ahead of origin/main");
  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${branch.replace(/[^\w-]+/g, "-")}`;
  const building = join(handin, "building", id);
  mkdirSync(building, { recursive: true });
  mkdirSync(join(handin, "waiting"), { recursive: true });
  const local = join(mkdtempSync(join(tmpdir(), "handin-")), "commits.bundle");
  git("bundle", "create", local, "HEAD", "^origin/main");
  cpSync(local, join(building, "commits.bundle"));
  writeFileSync(join(building, "handin.json"), JSON.stringify({ state, branch, title, body, session: process.env.CLAUDE_CODE_REMOTE_SESSION_ID ?? "" }, null, 1));
  renameSync(building, join(handin, "waiting", id));
  console.log(`handed in: ${join(handin, "waiting", id)}`);
};

let loaded;
const values = () => {
  if (loaded) return loaded;
  let text;
  try { text = readFileSync(valuesFile, "utf8"); } catch (error) { stop(`values file ${valuesFile} cannot be read (${error.code}). Nothing was checked.`); }
  loaded = [...text.matchAll(/^(name|user|pc)=(.+)$/gm)].map(([, kind, value]) => [kind, value.trim()]).filter(([, value]) => value);
  const missing = ["name", "user", "pc"].filter(kind => !loaded.some(([k]) => k === kind));
  if (missing.length) stop(`values file ${valuesFile} has no value for: ${missing.join(", ")}. Nothing was checked.`);
  return loaded;
};

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const allowedEmail = /@(users\.noreply\.github\.com|example\.(com|org|net))$|\.(invalid|test|example|js|mjs|jsm|css|json|png|svg)$|^(noreply@(anthropic|github)\.com|git@github\.com)$/i;
const placeholderUser = /^([<$%{[].*|you|me|user|username|claude|runner|public|default)$/i;
const svgPath = /(?<=["'])[Mm][-\d\s,.MmLlHhVvCcSsQqTtAaZz]*(?=["'\\])/g;
const patterns = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, match => !allowedEmail.test(match[0])],
  ["ip", /(?<![\w.])((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/g, match => !/^127\.|^0\.0\.0\.0$/.test(match[0])],
  ["ip", /(?<![\w:.])[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/g, match => isIPv6(match[0]) && /\d/.test(match[0]) && match[0].split(":").filter(Boolean).length > 1],
  ["steam-id", /(?<!\d)7656119\d{10}(?!\d)|STEAM_[0-5]:[01]:\d+/g, () => true],
  ["user", /(?:[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)|(?<![\w.-])\/(?:home|Users)\/|%2FUsers%2F)([^\\/\s"'`|:*?),;]+)/gid, match => !placeholderUser.test(match[1])],
];

const spansIn = text => {
  const spans = [];
  for (const [kind, value] of values()) for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9])${escape(value)}(?![A-Za-z0-9])`, "gi"))) spans.push([match.index, match.index + match[0].length, kind]);
  const withoutSvg = text.replace(svgPath, path => " ".repeat(path.length));
  for (const [kind, pattern, counts] of patterns) for (const match of (kind === "ip" ? withoutSvg : text).matchAll(pattern)) {
    if (!counts(match)) continue;
    const [start, end] = kind === "user" ? match.indices[1] : [match.index, match.index + match[0].length];
    spans.push([start, end, kind]);
  }
  return spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]).filter((span, i, all) => !all.slice(0, i).some(other => span[0] < other[1]));
};
const masked = (text, spans = spansIn(text)) => spans.reduceRight((out, [start, end, kind]) => `${out.slice(0, start)}<${kind}>${out.slice(end)}`, text);

const scanner = keep => {
  const hits = new Map(), refused = new Set();
  const hit = (kind, field, raw, context, replaceable = true) => {
    const id = createHash("sha1").update([kind, field, raw].join("\0")).digest("hex").slice(0, 8);
    if (keep.has(id)) return true;
    if (!replaceable) refused.add(id);
    hits.set(id, `${id} ${kind} in ${masked(field)}: ${context.trim().slice(0, 160)}`);
    return false;
  };
  const clean = (field, text) => {
    const spans = spansIn(text).filter(([start, end, kind]) => !hit(kind, field, text, masked(text)));
    return masked(text, spans);
  };
  const refuse = (kind, field, raw) => hit(kind, field, raw, masked(raw), false);
  const name = (field, text) => { if (spansIn(text).length) refuse("name-not-replaceable", field, text); };
  return { hits, refused, clean, refuse, name };
};

const unreadable = /\.(zip|7z|rar|gz|tgz|xz|bz2|tar|png|jpe?g|gif|webp|bmp|ico|mp4|webm|pdf|docx|xlsx|etl|dmp|bin|exe|dll|xpi|jar)$/i;
const blob = (commit, file) => run("git", ["cat-file", "blob", `${commit}:${file}`], { encoding: "buffer" });
const changed = commit => git("show", "--format=", "--cc", "--name-only", "--no-renames", "--diff-filter=ACMT", commit).split("\n").filter(Boolean);
const addedLines = (commit, file) => {
  const parents = git("show", "-s", "--format=%P", commit).split(" ").filter(Boolean).length;
  const added = "+".repeat(Math.max(1, parents));
  const lines = [];
  let number = 0, hunk = false;
  for (const row of git("show", "--format=", "--cc", "--text", "--no-renames", "--unified=0", "--no-ext-diff", "--no-textconv", commit, "--", file).split("\n")) {
    if (row.startsWith("@@")) { hunk = true; number = Number(row.match(/\+(\d+)/)[1]); }
    else if (hunk && !row.startsWith("-") && !row.startsWith("\\")) {
      if (row.startsWith(added)) lines.push(number);
      number++;
    }
  }
  return lines;
};

const collectLines = (commits, scan) => {
  const replaced = new Map();
  for (const commit of commits) for (const file of changed(commit)) {
    scan.name("file name", file);
    if (git("ls-tree", commit, "--", file).startsWith("160000")) continue;
    const content = blob(commit, file);
    if (content.includes(0) || unreadable.test(file)) { scan.refuse("unreadable-file", file, createHash("sha1").update(content).digest("hex")); continue; }
    const lines = content.toString("utf8").split("\n");
    for (const number of addedLines(commit, file)) {
      const before = lines[number - 1];
      const after = scan.clean(file, before);
      if (after === before) continue;
      if (!replaced.has(file)) replaced.set(file, new Map());
      replaced.get(file).set(before, after);
    }
  }
  return replaced;
};

const identity = (scan, role, name, email) => {
  const cleanName = scan.clean(`${role} name`, name), cleanEmail = scan.clean(`${role} email`, email);
  return cleanName === name && cleanEmail === email ? [name, email] : ["Claude", "noreply@anthropic.com"];
};

const rewrite = (commits, replaced, scan) => {
  const renamed = new Map();
  const index = join(mkdtempSync(join(tmpdir(), "upload-")), "index");
  const withIndex = (args, input) => run("git", args, { env: { ...process.env, GIT_INDEX_FILE: index }, input }).trim();
  for (const commit of commits) {
    const [tree, parentList, an, ae, ad, cn, ce, cd, ...rest] = git("show", "-s", "--format=%T%x00%P%x00%an%x00%ae%x00%ad%x00%cn%x00%ce%x00%cd%x00%B", "--date=raw", commit).split("\0");
    const message = rest.join("\0");
    const parents = parentList.split(" ").filter(Boolean);
    const newParents = parents.map(parent => renamed.get(parent) ?? parent);
    withIndex(["read-tree", commit]);
    for (const [file, lines] of replaced) {
      const entry = git("ls-tree", commit, "--", file);
      if (!entry) continue;
      const content = blob(commit, file).toString("utf8");
      const next = content.split("\n").map(line => lines.get(line) ?? line).join("\n");
      if (next !== content) withIndex(["update-index", "--cacheinfo", `${entry.split(" ")[0]},${withIndex(["hash-object", "-w", "--stdin"], next)},${file}`]);
    }
    const newTree = withIndex(["write-tree"]);
    const newMessage = message.split("\n").map(line => scan.clean("commit message", line)).join("\n");
    const [newAn, newAe] = identity(scan, "author", an, ae), [newCn, newCe] = identity(scan, "committer", cn, ce);
    const same = newTree === tree && newMessage === message && newAn === an && newAe === ae && newCn === cn && newCe === ce && newParents.every((parent, i) => parent === parents[i]);
    renamed.set(commit, same ? commit : run("git", ["commit-tree", newTree, ...newParents.flatMap(parent => ["-p", parent]), "-F", "-"], {
      input: newMessage,
      env: { ...process.env, GIT_AUTHOR_NAME: newAn, GIT_AUTHOR_EMAIL: newAe, GIT_AUTHOR_DATE: ad, GIT_COMMITTER_NAME: newCn, GIT_COMMITTER_EMAIL: newCe, GIT_COMMITTER_DATE: cd },
    }).trim());
  }
  return renamed;
};

const cleanBody = (scan, body) => {
  const requestedBy = values().filter(([kind]) => kind === "name").map(([, value]) => new RegExp(`^_Requested by \\*\\*${escape(value)}\\*\\*( · \\[project thread\\]\\(https://claude\\.ai/\\S+\\))?_\\r?$`));
  return body.split("\n").map(line => requestedBy.some(allowed => allowed.test(line)) ? line : scan.clean("pull request text", line)).join("\n");
};

const prepare = (dir, keep) => {
  const note = JSON.parse(readFileSync(join(dir, "handin.json"), "utf8"));
  const ref = `refs/handin/${basename(dir)}`;
  git("fetch", "-q", join(dir, "commits.bundle"), `+HEAD:${ref}`);
  const commits = git("rev-list", "--reverse", "--topo-order", ref, "--not", "--remotes=origin").split("\n").filter(Boolean);
  const scan = scanner(keep);
  if (/^(main|master)$/.test(note.branch)) stop(`${basename(dir)} targets main`);
  scan.name("branch name", note.branch);
  const renamed = rewrite(commits, collectLines(commits, scan), scan);
  const tip = renamed.get(commits.at(-1)) ?? git("rev-parse", ref);
  const title = scan.clean("pull request title", note.title);
  const body = cleanBody(scan, note.body);
  const replacements = [...scan.hits].filter(([id]) => !scan.refused.has(id)).map(([, line]) => line);
  const check = scanner(keep);
  const after = commits.map(commit => renamed.get(commit));
  collectLines(after, check);
  for (const commit of after) {
    const [an, ae, cn, ce, ...message] = git("show", "-s", "--format=%an%x00%ae%x00%cn%x00%ce%x00%B", commit).split("\0");
    identity(check, "author", an, ae);
    identity(check, "committer", cn, ce);
    message.join("\0").split("\n").forEach(line => check.clean("commit message", line));
  }
  check.name("branch name", note.branch);
  check.clean("pull request title", title);
  cleanBody(check, body);
  return { dir, note, tip, title, body, replacements, blocked: [...check.hits.values()] };
};

const api = (method, path, data) => {
  const out = run("gh", ["api", "-X", method, path, ...(data ? ["--input", "-"] : [])], data ? { input: JSON.stringify(data) } : {});
  return out.trim() ? JSON.parse(out) : {};
};
const sleep = seconds => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
const checksGreen = (repo, sha) => {
  for (let i = 0; i < 90; i++) {
    const runs = api("GET", `repos/${repo}/commits/${sha}/check-runs?per_page=100`).check_runs;
    if (runs.length && runs.every(check => check.status === "completed")) return runs.every(check => ["success", "neutral", "skipped"].includes(check.conclusion));
    sleep(10);
  }
  return false;
};

const publish = ({ dir, note, tip, title, body }) => {
  git("push", "-q", "origin", `${tip}:refs/heads/${note.branch}`);
  if (git("ls-remote", "origin", `refs/heads/${note.branch}`).split("\t")[0] !== tip) throw new Error("the branch on origin does not show the pushed commit");
  const result = { branch: note.branch, commit: tip, state: note.state };
  const repo = git("remote", "get-url", "origin").match(/github\.com[/:]([^/]+\/[^/]+?)(\.git)?$/)?.[1];
  if (repo) {
    let [pull] = api("GET", `repos/${repo}/pulls?state=open&head=${repo.split("/")[0]}:${note.branch}`);
    if (!pull) pull = api("POST", `repos/${repo}/pulls`, { title, body, head: note.branch, base: "main", draft: note.state === "checkpoint" });
    else {
      api("PATCH", `repos/${repo}/pulls/${pull.number}`, { title, body });
      if (pull.draft && note.state === "finished") api("POST", `repos/${repo}/pulls/${pull.number}/ccr/ready_for_review`);
    }
    result.pull = pull.html_url;
    if (note.state === "finished") {
      if (!checksGreen(repo, tip)) throw new Error(`checks are not green on ${pull.html_url}; not merged`);
      result.merged = api("PUT", `repos/${repo}/pulls/${pull.number}/merge`, { merge_method: "merge", sha: tip }).merged;
      git("fetch", "-q", "origin", "main");
    }
  }
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 1));
  mkdirSync(join(handin, "done"), { recursive: true });
  renameSync(dir, join(handin, "done", basename(dir)));
  console.log(`uploaded: ${JSON.stringify(result)}`);
};

const upload = (send, keep) => {
  values();
  const waiting = join(handin, "waiting");
  const ids = existsSync(waiting) ? readdirSync(waiting).sort() : [];
  if (!ids.length) return console.log("nothing is waiting");
  git("fetch", "-q", "origin");
  let failed = 0;
  for (const id of ids) {
    try {
      const item = prepare(join(waiting, id), keep);
      console.log(`\n${id} (${item.note.state} -> ${item.note.branch})`);
      for (const line of item.replacements) console.log(`  replaced ${line}`);
      for (const line of item.blocked) console.log(`  BLOCKS ${line}`);
      if (item.blocked.length) failed++;
      else if (send) publish(item);
    } catch (error) {
      failed++;
      console.log(`\n${id}: not uploaded: ${masked(String(error.stderr || error.message).trim())}`);
    }
  }
  if (!send) console.log("\nnothing was uploaded. Run again with: send");
  if (failed) process.exit(1);
};

const [mode = "check", ...rest] = process.argv.slice(2);
if (mode === "hand-in") handIn(rest);
else if (mode === "check" || mode === "send") upload(mode === "send", new Set((rest[0] === "--keep" ? rest[1] ?? "" : "").split(",").filter(Boolean)));
else stop(`unknown mode ${mode}`);
