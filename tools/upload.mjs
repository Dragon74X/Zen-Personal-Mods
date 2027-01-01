import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isIPv6 } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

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

const kinds = ["email", "name", "user", "pc", "ip", "profile"];
const answersFile = join(dirname(valuesFile), "privacy-answers.json");
const separator = "(?:%20|%2F|%5C|[\\s._+\\\\/-])*";
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = source => new RegExp(`(?<![A-Za-z0-9])(?:${source})(?![A-Za-z0-9])`, "gi");
const flexible = value => value.split(/[\s\\/]+/).filter(Boolean).map(escape).join(separator).replaceAll("@", "(?:@|%40)");

let loaded;
const values = () => {
  if (loaded) return loaded;
  let text = "";
  try { text = readFileSync(valuesFile, "utf8"); } catch (error) { console.log(`values file ${valuesFile} cannot be read (${error.code}); every kind is searched by its form`); }
  const own = [...text.replace(/^\uFEFF/, "").matchAll(/^(email|name|user|pc|ip|profile)=(.+)$/gm)]
    .map(([, kind, value]) => [kind, value.trim()]).filter(([, value]) => value && value.toLowerCase() !== "jay");
  const missing = kinds.filter(kind => !own.some(([k]) => k === kind));
  const parts = own.flatMap(([kind, value]) => kind === "name" ? value.split(/\s+/).map(part => ["name-part", part])
    : kind === "email" ? [["email-part", value.split("@")[0]]] : []).filter(([, part]) => part.length > 2 && part.toLowerCase() !== "jay");
  return loaded = { own, parts, missing };
};

const allowedEmail = /@(users\.noreply\.github\.com|example\.(com|org|net))$|\.(invalid|test|example|js|mjs|jsm|css|json|png|svg)$|^(noreply@(anthropic|github)\.com|git@github\.com)$/i;
const placeholderUser = /^([<$%{[].*|you|me|user|username|claude|runner|public|default|private-name)$/i;
const svgPath = /(?<=["'])[Mm][-\d\s,.MmLlHhVvCcSsQqTtAaZz]*(?=["'\\])/g;
const forms = {
  email: [[/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gd, match => !allowedEmail.test(match[0])]],
  ip: [
    [/(?<![\w.])((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/gd, match => !/^127\.|^0\.0\.0\.0$/.test(match[0])],
    [/(?<![\w:.])[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/gd, match => isIPv6(match[0]) && /\d/.test(match[0]) && match[0].split(":").filter(Boolean).length > 1],
  ],
  user: [[/(?:[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)|(?<![\w.-])\/(?:home|Users)\/|%2FUsers%2F|%5CUsers%5C)([^\\/\s"'`|:*?),;%]+)/gid, match => !placeholderUser.test(match[1])]],
  pc: [[/(?<![A-Za-z0-9-])(?:DESKTOP|LAPTOP|WIN)-[A-Z0-9]{7,11}(?![A-Za-z0-9-])/gd, () => true], [/COMPUTERNAME["']?\s*[=:]\s*["']?([A-Za-z0-9-]{2,15})/gd, () => true]],
  profile: [[/Profiles(?:\\{1,2}|\/|%2F|%5C)([a-z0-9]{8}\.(?:[\w-]|%20| (?=\())+(?:\([\w ]+\))?)/gid, () => true]],
};
const deviceForms = [
  ["steam-id", /(?<!\d)7656119\d{10}(?!\d)|STEAM_[0-5]:[01]:\d+/gd],
  ["mac-address", /(?<![0-9A-Fa-f:-])[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:-])/gd],
  ["windows-sid", /S-1-5-21(?:-\d+){3,4}/gd],
];

const spansIn = text => {
  const { own, parts, missing } = values();
  const spans = [];
  const add = (match, kind, isOwn) => {
    const [start, end] = match.indices?.[1] && kind !== "ip" && kind !== "email" && kind !== "mac-address" ? match.indices[1] : [match.index, match.index + match[0].length];
    spans.push({ start, end, kind, own: isOwn, value: text.slice(start, end) });
  };
  for (const [kind, value] of own) for (const match of text.matchAll(word(flexible(value)))) add({ index: match.index, 0: match[0] }, kind, true);
  for (const [kind, value] of parts) for (const match of text.matchAll(word(escape(value)))) add({ index: match.index, 0: match[0] }, kind, false);
  const withoutSvg = text.replace(svgPath, path => " ".repeat(path.length));
  for (const kind of missing) for (const [pattern, counts] of forms[kind] ?? []) for (const match of (kind === "ip" ? withoutSvg : text).matchAll(pattern)) if (counts(match)) add(match, kind, false);
  for (const [kind, pattern] of deviceForms) for (const match of text.matchAll(pattern)) add(match, kind, false);
  const kept = [];
  for (const span of spans.sort((a, b) => b.own - a.own || a.start - b.start || b.end - a.end)) if (!kept.some(other => span.start < other.end && other.start < span.end)) kept.push(span);
  return kept.sort((a, b) => a.start - b.start);
};
const replaceIn = (text, spans) => spans.reduceRight((out, { start, end, kind }) => `${out.slice(0, start)}<${kind}>${out.slice(end)}`, text);
const masked = text => replaceIn(text, spansIn(text).filter(span => span.own));

const itemId = (kind, value) => createHash("sha1").update(`${kind}\0${value}`).digest("hex").slice(0, 8);
const scanner = answers => {
  const replaced = new Set(), open = new Map(), held = new Set(), texts = new Set();
  const wait = (where, isFile, line) => { (isFile ? held : texts).add(where); open.set(`${where}\0${line}`, line); };
  const judge = (where, isFile, text, canReplace) => spansIn(text).filter(span => {
    const id = itemId(span.kind, span.value.toLowerCase());
    const answer = span.own ? "replace" : answers[id];
    if (answer === "keep") return false;
    if (answer === "replace" && canReplace) { replaced.add(`${span.kind} in ${masked(where)}`); return true; }
    const shown = span.own ? "own value that cannot be replaced here" : `${id} ${JSON.stringify(span.value)} in: ${masked(text).trim().slice(0, 160)}`;
    wait(where, isFile, `${span.kind} in ${masked(where)}: ${shown}`);
    return false;
  });
  const clean = (where, text, isFile = false) => replaceIn(text, judge(where, isFile, text, true));
  const inspect = (where, text, isFile) => { judge(where, isFile, text, false); };
  const unread = (file, content, why) => {
    const id = itemId("unread", createHash("sha1").update(content).digest("hex"));
    if (answers[id] !== "keep") wait(file, true, `unread in ${masked(file)}: ${id} ${why}; open it, check it, then answer`);
  };
  const ask = (where, kind, value) => {
    const id = itemId(kind, value.toLowerCase());
    if (answers[id] !== "keep") wait(where, false, `${kind} in ${where}: ${id} ${JSON.stringify(value)}`);
  };
  return { replaced, open, held, texts, clean, inspect, unread, ask };
};

const picture = /\.(png|jpe?g|gif|webp|bmp|ico|mp4|webm|pdf)$/i;
const closed = /\.(7z|rar|xz|bz2|etl|dmp|bin|exe|dll)$/i;
const decode = content => {
  const marker = content.subarray(0, 2).toString("hex");
  if (marker === "fffe") return { text: content.toString("utf16le"), encode: text => Buffer.from(text, "utf16le"), whole: true };
  if (marker === "feff") return { text: Buffer.from(content).swap16().toString("utf16le"), encode: text => Buffer.from(text, "utf16le").swap16(), whole: true };
  return content.includes(0) ? null : { text: content.toString("utf8"), encode: text => Buffer.from(text, "utf8") };
};
const zipEntries = content => {
  const end = content.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (end < 0) throw new Error("no zip directory");
  const entries = [];
  let at = content.readUInt32LE(end + 16);
  for (let i = content.readUInt16LE(end + 10); i > 0; i--) {
    const flags = content.readUInt16LE(at + 8), method = content.readUInt16LE(at + 10), size = content.readUInt32LE(at + 20);
    const nameLength = content.readUInt16LE(at + 28), local = content.readUInt32LE(at + 42);
    const name = content.toString("utf8", at + 46, at + 46 + nameLength);
    const data = local + 30 + content.readUInt16LE(local + 26) + content.readUInt16LE(local + 28);
    if (flags & 1 || ![0, 8].includes(method)) throw new Error("encrypted or unknown compression");
    const raw = content.subarray(data, data + size);
    entries.push([name, method ? inflateRawSync(raw) : raw]);
    at += 46 + nameLength + content.readUInt16LE(at + 30) + content.readUInt16LE(at + 32);
  }
  return entries;
};
const inside = (scan, file, name, content) => {
  scan.inspect(file, name, true);
  const marker = content.subarray(0, 4).toString("hex");
  try {
    if (marker === "504b0304") return zipEntries(content).forEach(([entry, data]) => inside(scan, file, entry, data));
    if (marker.startsWith("1f8b")) return inside(scan, file, name.replace(/\.t?gz$/i, ""), gunzipSync(content));
  } catch (error) { return scan.unread(file, content, `archive cannot be opened (${error.message})`); }
  const plain = !picture.test(name) && !closed.test(name) && decode(content);
  if (plain) return scan.inspect(file, plain.text, true);
  for (const text of [content.toString("latin1"), content.toString("utf16le"), content.subarray(1).toString("utf16le")]) scan.inspect(file, text, true);
  scan.unread(file, content, picture.test(name) ? "picture" : "binary content");
};

const blob = (commit, file) => run("git", ["cat-file", "blob", `${commit}:${file}`], { encoding: "buffer" });
const changed = (commit, filter = "ACMT") => git("show", "--format=", "--cc", "--name-only", "--no-renames", `--diff-filter=${filter}`, commit).split("\n").filter(Boolean);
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
    scan.inspect(file, file, true);
    if (git("ls-tree", commit, "--", file).startsWith("160000")) continue;
    const content = blob(commit, file);
    const plain = !picture.test(file) && !closed.test(file) && !/^(1f8b|504b0304)/.test(content.subarray(0, 4).toString("hex")) && decode(content);
    if (!plain) { inside(scan, file, file, content); continue; }
    const lines = plain.text.split("\n");
    for (const number of plain.whole ? lines.map((_, i) => i + 1) : addedLines(commit, file)) {
      const before = lines[number - 1];
      const after = scan.clean(file, before, true);
      if (after === before) continue;
      if (!replaced.has(file)) replaced.set(file, new Map());
      replaced.get(file).set(before, after);
    }
  }
  return replaced;
};

const ownIdentities = ["Claude", "GitHub", "Dragon74X"];
const identity = (scan, role, name, email) => {
  if (values().missing.includes("name") && !ownIdentities.includes(name)) scan.ask(`${role} name`, "name", name);
  const cleanName = scan.clean(`${role} name`, name), cleanEmail = scan.clean(`${role} email`, email);
  return cleanName === name && cleanEmail === email ? [name, email] : ["Claude", "noreply@anthropic.com"];
};

const withTemporaryIndex = () => {
  const index = join(mkdtempSync(join(tmpdir(), "upload-")), "index");
  return (args, input) => run("git", args, { env: { ...process.env, GIT_INDEX_FILE: index }, input }).toString().trim();
};
const setEntry = (withIndex, file, from) => {
  const entry = from && git("ls-tree", from, "--", file);
  if (entry) withIndex(["update-index", "--add", "--cacheinfo", `${entry.split(/\s/)[0]},${entry.split(/\s/)[2]},${file}`]);
  else withIndex(["update-index", "--force-remove", "--", file]);
};
const commitTree = (tree, parents, message, [an, ae, ad, cn, ce, cd]) => run("git", ["commit-tree", tree, ...parents.flatMap(parent => ["-p", parent]), "-F", "-"], {
  input: message,
  env: { ...process.env, GIT_AUTHOR_NAME: an, GIT_AUTHOR_EMAIL: ae, GIT_AUTHOR_DATE: ad, GIT_COMMITTER_NAME: cn, GIT_COMMITTER_EMAIL: ce, GIT_COMMITTER_DATE: cd },
}).trim();
const details = commit => {
  const [tree, parents, an, ae, ad, cn, ce, cd, ...message] = git("show", "-s", "--format=%T%x00%P%x00%an%x00%ae%x00%ad%x00%cn%x00%ce%x00%cd%x00%B", "--date=raw", commit).split("\0");
  return { tree, parents: parents.split(" ").filter(Boolean), who: [an, ae, ad, cn, ce, cd], message: message.join("\0") };
};

const rewrite = (commits, replaced, scan, without) => {
  const renamed = new Map();
  const withIndex = withTemporaryIndex();
  for (const commit of commits) {
    const { tree, parents, who: [an, ae, ad, cn, ce, cd], message } = details(commit);
    const newParents = parents.map(parent => renamed.get(parent) ?? parent);
    const touched = changed(commit, "ACMTD");
    if (touched.length && touched.every(file => without.has(file))) { renamed.set(commit, newParents[0]); continue; }
    withIndex(["read-tree", commit]);
    for (const file of without) setEntry(withIndex, file, newParents[0]);
    for (const [file, lines] of replaced) {
      const entry = !without.has(file) && git("ls-tree", commit, "--", file);
      if (!entry) continue;
      const plain = decode(blob(commit, file));
      if (!plain) continue;
      const next = plain.text.split("\n").map(line => lines.get(line) ?? line).join("\n");
      if (next !== plain.text) withIndex(["update-index", "--cacheinfo", `${entry.split(" ")[0]},${withIndex(["hash-object", "-w", "--stdin"], plain.encode(next))},${file}`]);
    }
    const newTree = withIndex(["write-tree"]);
    const newMessage = message.split("\n").map(line => scan.clean("commit message", line)).join("\n");
    const [newAn, newAe] = identity(scan, "author", an, ae), [newCn, newCe] = identity(scan, "committer", cn, ce);
    const same = newTree === tree && newMessage === message && newAn === an && newAe === ae && newCn === cn && newCe === ce && newParents.every((parent, i) => parent === parents[i]);
    renamed.set(commit, same ? commit : commitTree(newTree, newParents, newMessage, [newAn, newAe, ad, newCn, newCe, cd]));
  }
  return renamed;
};

const cleanBody = (scan, body) => body.split("\n").map(line => scan.clean("pull request text", line)).join("\n");

const incomplete = (commits, held, tip) => {
  const reasons = [];
  for (const commit of commits) {
    const touched = changed(commit, "ACMTD");
    if (touched.some(file => held.has(file)) && touched.some(file => !held.has(file))) reasons.push(`commit ${commit.slice(0, 8)} would be incomplete`);
  }
  for (const file of held) {
    const folder = file.split("/")[0];
    if (file.includes("/") && git("ls-tree", tip, "--", `${folder}/theme.json`)) reasons.push(`mod ${folder} would be incomplete`);
  }
  return [...new Set(reasons)];
};

const prepare = (dir, answers) => {
  const note = JSON.parse(readFileSync(join(dir, "handin.json"), "utf8"));
  const ref = `refs/handin/${basename(dir)}`;
  const bundle = join(dir, "commits.bundle");
  git("fetch", "-q", bundle, `+${git("bundle", "list-heads", bundle).split(/\s/)[1]}:${ref}`);
  const commits = git("rev-list", "--reverse", "--topo-order", ref, "--not", "--remotes=origin").split("\n").filter(Boolean);
  if (/^(main|master)$/.test(note.branch)) stop(`${basename(dir)} targets main`);
  const first = scanner(answers);
  const replacedLines = collectLines(commits, first);
  const held = first.held;
  const report = held.size ? incomplete(commits, held, ref) : [];
  const scan = scanner(answers);
  scan.inspect("branch name", note.branch, false);
  const renamed = rewrite(commits, replacedLines, scan, held);
  const tip = renamed.get(commits.at(-1)) ?? git("rev-parse", ref);
  const title = scan.clean("pull request title", note.title);
  const body = cleanBody(scan, note.body);
  const check = scanner(answers);
  const after = [...new Set(commits.map(commit => renamed.get(commit)))].filter(commit => !git("branch", "-r", "--contains", commit));
  collectLines(after, check);
  for (const commit of after) {
    const { who: [an, ae, , cn, ce], message } = details(commit);
    identity(check, "author", an, ae);
    identity(check, "committer", cn, ce);
    message.split("\n").forEach(line => check.clean("commit message", line));
  }
  check.clean("pull request title", title);
  cleanBody(check, body);
  if (commits.length && !after.length && held.size) report.push("nothing is left to upload");
  const replacements = [...new Set([...first.replaced, ...scan.replaced])];
  const waits = [...new Set([...first.open.values(), ...scan.open.values()])];
  const blocked = [...report, ...[...scan.texts].map(text => `${masked(text)} has an open item`), ...new Set([...check.open.values(), ...check.replaced].map(line => `still present after rewrite: ${line}`))];
  return { dir, note, ref, tip, title, body, held, replacements, waits, blocked };
};

const keepHeld = ({ dir, ref, tip, held }) => {
  const withIndex = withTemporaryIndex();
  withIndex(["read-tree", tip]);
  const { who, message } = details(ref);
  let last = tip;
  for (const file of held) {
    setEntry(withIndex, file, ref);
    last = commitTree(withIndex(["write-tree"]), [last], message, who);
  }
  const rest = `refs/handin/rest-${basename(dir)}`;
  git("update-ref", rest, last);
  const local = join(mkdtempSync(join(tmpdir(), "handin-")), "commits.bundle");
  git("bundle", "create", local, rest, `^${tip}`);
  cpSync(local, join(dir, "commits.bundle"));
  console.log(`waiting: ${[...held].map(masked).join(", ")} stays in ${dir}`);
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

const publish = item => {
  const { dir, note, tip, title, body, held } = item;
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
  console.log(`uploaded: ${JSON.stringify(result)}`);
  if (held.size) return keepHeld(item);
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 1));
  mkdirSync(join(handin, "done"), { recursive: true });
  renameSync(dir, join(handin, "done", basename(dir)));
};

const readAnswers = () => existsSync(answersFile) ? JSON.parse(readFileSync(answersFile, "utf8")) : {};
const saveAnswers = args => {
  const answers = readAnswers();
  for (let i = 0; i < args.length; i += 2) {
    const answer = { "--keep": "keep", "--replace": "replace" }[args[i]];
    if (!answer || !args[i + 1]) stop("use: check|send [--keep id,id] [--replace id,id]");
    for (const id of args[i + 1].split(",").filter(Boolean)) answers[id] = answer;
  }
  if (args.length) {
    mkdirSync(dirname(answersFile), { recursive: true });
    writeFileSync(answersFile, JSON.stringify(answers, null, 1));
  }
  return answers;
};

const upload = (send, answers) => {
  const { missing } = values();
  if (missing.length) console.log(`no value entered for: ${missing.join(", ")}; searched by form`);
  const waiting = join(handin, "waiting");
  const ids = existsSync(waiting) ? readdirSync(waiting).sort() : [];
  if (!ids.length) return console.log("nothing is waiting");
  git("fetch", "-q", "origin");
  let failed = 0;
  for (const id of ids) {
    try {
      const item = prepare(join(waiting, id), answers);
      console.log(`\n${id} (${item.note.state} -> ${masked(item.note.branch)})`);
      for (const line of item.replacements) console.log(`  replaced ${line}`);
      for (const line of item.waits) console.log(`  WAITS ${line}`);
      for (const line of item.blocked) console.log(`  NOT UPLOADED ${line}`);
      if (item.blocked.length || item.held.size) failed++;
      if (!item.blocked.length && send) publish(item);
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
else if (mode === "check" || mode === "send") upload(mode === "send", saveAnswers(rest));
else stop(`unknown mode ${mode}`);
