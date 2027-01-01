import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isIPv6 } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, matchesGlob } from "node:path";
import { crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from "node:zlib";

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

const separator = "(?:%20|%2F|%5C|[\\s._+\\\\/-])*";
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = source => new RegExp(`(?<![A-Za-z0-9])(?:${source})(?![A-Za-z0-9])`, "gid");
const flexible = value => value.split(/[\s\\/]+/).filter(Boolean).map(escape).join(separator).replaceAll("@", "(?:@|%40)");
const jayPublic = /^(jay|dragon74x)$/i;

let loaded;
const values = () => {
  if (loaded) return loaded;
  let text = "";
  try { text = readFileSync(valuesFile, "utf8"); } catch (error) { console.log(`values file ${valuesFile} cannot be read (${error.code})`); }
  const entered = [...text.replace(/^\uFEFF/, "").matchAll(/^(email|name|user|pc|ip|profile)=(.+)$/gm)].map(([, kind, value]) => [kind, value.trim()]);
  const parts = entered.flatMap(([kind, value]) => kind === "name" ? value.split(/\s+/).map(part => ["name", part])
    : kind === "email" ? [["email", value.split("@")[0]]] : []).filter(([, part]) => part.length > 2);
  const own = [...entered, ...parts].filter(([, value]) => value && !jayPublic.test(value));
  return loaded = { own, missing: ["name", "user", "pc"].filter(kind => !entered.some(([k, value]) => k === kind && value)) };
};

const allowedEmail = /@(users\.noreply\.github\.com|example\.(com|org|net))$|\.(invalid|test|example|js|mjs|jsm|css|json|png|svg)$|^(noreply@(anthropic|github)\.com|git@github\.com)$/i;
const placeholderUser = /^([<$%{[].*|you|me|user|username|claude|runner|public|default|private-name)$/i;
const svgPath = /(?<=["'])[Mm][-\d\s,.MmLlHhVvCcSsQqTtAaZz]*(?=["'\\])/g;
const credit = /@author\b|\bauthor(s|ed)?\b|\bcopyright\b|\(c\)\s|©|\bcredits?\b|\bmaintainer|\blicen[cs]e holder/i;
const recording = /\.(log|txt|jsonl?|csv|har|etl|out)$/i;
const ipForms = [
  [/(?<![\w.])((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/gd, match => !/^127\.|^0\.0\.0\.0$/.test(match[0])],
  [/(?<![\w:.])[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/gd, match => isIPv6(match[0]) && /\d/.test(match[0]) && match[0].split(":").filter(Boolean).length > 1],
];
const forms = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gd, match => !allowedEmail.test(match[0])],
  ["user", /(?:[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)|(?<![\w.-])\/(?:home|Users)\/|%2FUsers%2F|%5CUsers%5C)(?<value>[^\\/\s"'`|:*?),;%]+)/gid, match => !placeholderUser.test(match.groups.value) && !jayPublic.test(match.groups.value)],
  ["pc", /(?<![A-Za-z0-9-])(?:DESKTOP|LAPTOP|WIN)-[A-Z0-9]{7,11}(?![A-Za-z0-9-])/gd],
  ["pc", /COMPUTERNAME["']?\s*[=:]\s*["']?(?<value>[A-Za-z0-9-]{2,15})(?![\w.(-])/gd],
  ["profile", /Profiles(?:\\{1,2}|\/|%2F|%5C)(?<value>[a-z0-9]{8}\.(?:[\w-]|%20| (?=\())+(?:\([\w ]+\))?)/gid],
  ["steam-id", /(?<!\d)7656119\d{10}(?!\d)|STEAM_[0-5]:[01]:\d+/gd],
  ["mac-address", /(?<![0-9A-Fa-f:-])[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:-])/gd],
  ["windows-sid", /S-1-5-21(?:-\d+){3,4}/gd],
];

const formsIn = (text, ip) => {
  const spans = [];
  const withoutSvg = ip ? text.replace(svgPath, path => " ".repeat(path.length)) : "";
  for (const [kind, pattern, counts] of [...forms, ...(ip ? ipForms.map(([pattern, counts]) => ["ip", pattern, counts]) : [])])
    for (const match of (kind === "ip" ? withoutSvg : text).matchAll(pattern)) {
      if (counts && !counts(match)) continue;
      const [start, end] = match.indices.groups?.value ?? match.indices[0];
      spans.push({ start, end, kind, value: text.slice(start, end).toLowerCase() });
    }
  return spans;
};
const verifiedIn = (text, ip) => new Set(text.split("\n").filter(line => credit.test(line) && !/\bjay\b|dragon74x/i.test(line)).flatMap(line => formsIn(line, ip).map(span => span.value)));
const spansIn = (text, { ip = false, verified = verifiedIn(text, ip) } = {}) => {
  const own = values().own.flatMap(([kind, value]) => [...text.matchAll(word(flexible(value)))].map(match => ({ start: match.index, end: match.index + match[0].length, kind, own: true })));
  const spans = [...own, ...formsIn(text, ip).filter(span => !verified.has(span.value))];
  const kept = [];
  for (const span of spans.sort((a, b) => !!b.own - !!a.own || a.start - b.start || b.end - a.end)) if (!kept.some(other => span.start < other.end && other.start < span.end)) kept.push(span);
  return kept.sort((a, b) => a.start - b.start);
};
const replaceIn = (text, spans) => spans.reduceRight((out, { start, end, kind }) => `${out.slice(0, start)}<${kind}>${out.slice(end)}`, text);
const masked = text => replaceIn(text, spansIn(text, { ip: true }));

const scanner = checked => {
  const redacted = new Set(), waits = new Map(), held = new Set();
  const hold = (file, why) => { held.add(file); waits.set(file, `${masked(file)}: ${why}`); };
  const clean = (where, text, options) => {
    const spans = spansIn(text, options);
    for (const { kind } of spans) redacted.add(`${kind} in ${masked(where)}`);
    return replaceIn(text, spans);
  };
  return { redacted, waits, held, hold, clean, checked };
};

const picture = /\.(png|jpe?g|gif|webp|bmp|ico|mp4|webm|pdf)$/i;
const closed = /\.(7z|rar|xz|bz2|etl|dmp|bin|exe|dll)$/i;
const decode = content => {
  const marker = content.subarray(0, 2).toString("hex");
  if (marker === "fffe") return { text: content.toString("utf16le"), encode: text => Buffer.from(text, "utf16le"), whole: true };
  if (marker === "feff") return { text: Buffer.from(content).swap16().toString("utf16le"), encode: text => Buffer.from(text, "utf16le").swap16(), whole: true };
  return content.includes(0) ? null : { text: content.toString("utf8"), encode: text => Buffer.from(text, "utf8") };
};
const archiveKind = content => content.subarray(0, 4).toString("hex") === "504b0304" ? "zip" : content.subarray(0, 2).toString("hex") === "1f8b" ? "gzip" : null;
const zipEntries = content => {
  const end = content.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (end < 0) throw new Error("no zip directory");
  const entries = [];
  let at = content.readUInt32LE(end + 16);
  for (let i = content.readUInt16LE(end + 10); i > 0; i--) {
    const flags = content.readUInt16LE(at + 8), method = content.readUInt16LE(at + 10), size = content.readUInt32LE(at + 20);
    const nameLength = content.readUInt16LE(at + 28), local = content.readUInt32LE(at + 42);
    const data = local + 30 + content.readUInt16LE(local + 26) + content.readUInt16LE(local + 28);
    if (flags & 1 || ![0, 8].includes(method)) throw new Error("encrypted or unknown compression");
    const raw = content.subarray(data, data + size);
    entries.push({ name: content.toString("utf8", at + 46, at + 46 + nameLength), data: method ? inflateRawSync(raw) : raw });
    at += 46 + nameLength + content.readUInt16LE(at + 30) + content.readUInt16LE(at + 32);
  }
  return entries;
};
const zip = entries => {
  const files = [], directory = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const label = Buffer.from(name), packed = deflateRawSync(data), head = Buffer.alloc(30), record = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(label.length, 26);
    record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); head.copy(record, 6, 4, 30); record.writeUInt32LE(offset, 42);
    files.push(head, label, packed);
    directory.push(record, label);
    offset += head.length + label.length + packed.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
};
const redactContent = (scan, file, name, content) => {
  const kind = archiveKind(content);
  if (kind === "gzip") {
    const data = gunzipSync(content), next = redactContent(scan, file, name.replace(/\.t?gz$/i, ""), data);
    return next === data ? content : gzipSync(next);
  }
  if (kind === "zip") {
    let changed = false;
    const entries = zipEntries(content).map(entry => {
      if (spansIn(entry.name).length) scan.hold(file, "an identifier is in a file name inside the archive");
      const data = redactContent(scan, file, entry.name, entry.data);
      changed ||= data !== entry.data;
      return { name: entry.name, data };
    });
    return changed ? zip(entries) : content;
  }
  const ip = recording.test(name);
  const plain = !picture.test(name) && !closed.test(name) && decode(content);
  if (plain) {
    const verified = verifiedIn(plain.text, ip);
    const next = plain.text.split("\n").map(line => scan.clean(file, line, { ip, verified })).join("\n");
    return next === plain.text ? content : plain.encode(next);
  }
  const id = createHash("sha1").update(content).digest("hex").slice(0, 8);
  const found = [content.toString("latin1"), content.toString("utf16le"), content.subarray(1).toString("utf16le")].some(text => spansIn(text, { ip }).length);
  if (found) scan.hold(file, "an identifier is inside and redacting would break the file");
  else if (!scan.checked.has(id)) scan.hold(file, `cannot be read here (${id}); open it, and if it shows no identifier run with --checked ${id}`);
  return content;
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
  const lineMap = new Map(), blobs = new Map();
  for (const commit of commits) for (const file of changed(commit)) {
    if (spansIn(file).length) scan.hold(file, "an identifier is in the file name");
    const entry = git("ls-tree", commit, "--", file);
    if (entry.startsWith("160000")) continue;
    const content = blob(commit, file);
    const plain = !picture.test(file) && !closed.test(file) && !archiveKind(content) && decode(content);
    if (!plain) {
      try {
        const next = redactContent(scan, file, file, content);
        if (next !== content) blobs.set(entry.split(/\s/)[2], next);
      } catch (error) { scan.hold(file, `cannot be opened (${error.message})`); }
      continue;
    }
    const ip = recording.test(file), verified = verifiedIn(plain.text, ip);
    const lines = plain.text.split("\n");
    for (const number of plain.whole ? lines.map((_, i) => i + 1) : addedLines(commit, file)) {
      const before = lines[number - 1];
      const after = scan.clean(file, before, { ip, verified });
      if (after === before) continue;
      if (!lineMap.has(file)) lineMap.set(file, new Map());
      lineMap.get(file).set(before, after);
    }
  }
  return { lineMap, blobs };
};

const identity = (scan, role, name, email) => {
  const verified = new Set(/\bjay\b|dragon74x/i.test(`${name} ${email}`) ? [] : [email.toLowerCase()]);
  const cleanName = scan.clean(`${role} name`, name, { verified }), cleanEmail = scan.clean(`${role} email`, email, { verified });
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

const rewrite = (commits, { lineMap, blobs }, scan, without) => {
  const renamed = new Map();
  const withIndex = withTemporaryIndex();
  for (const commit of commits) {
    const { tree, parents, who: [an, ae, ad, cn, ce, cd], message } = details(commit);
    const newParents = parents.map(parent => renamed.get(parent) ?? parent);
    const touched = changed(commit, "ACMTD");
    if (touched.length && touched.every(file => without.has(file))) { renamed.set(commit, newParents[0]); continue; }
    withIndex(["read-tree", commit]);
    for (const file of without) setEntry(withIndex, file, newParents[0]);
    for (const file of new Set([...lineMap.keys(), ...changed(commit)])) {
      const entry = !without.has(file) && git("ls-tree", commit, "--", file);
      if (!entry) continue;
      const [mode, , sha] = entry.split(/\s/);
      let next = blobs.get(sha);
      const lines = lineMap.get(file), plain = !next && lines && decode(blob(commit, file));
      if (plain) {
        const text = plain.text.split("\n").map(line => lines.get(line) ?? line).join("\n");
        if (text !== plain.text) next = plain.encode(text);
      }
      if (next) withIndex(["update-index", "--cacheinfo", `${mode},${withIndex(["hash-object", "-w", "--stdin"], next)},${file}`]);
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

const prepare = (dir, checked) => {
  const note = JSON.parse(readFileSync(join(dir, "handin.json"), "utf8"));
  const ref = `refs/handin/${basename(dir)}`;
  const bundle = join(dir, "commits.bundle");
  git("fetch", "-q", bundle, `+${git("bundle", "list-heads", bundle).split(/\s/)[1]}:${ref}`);
  const commits = git("rev-list", "--reverse", "--topo-order", ref, "--not", "--remotes=origin").split("\n").filter(Boolean);
  if (/^(main|master)$/.test(note.branch)) stop(`${basename(dir)} targets main`);
  const scan = scanner(checked);
  const redactions = collectLines(commits, scan);
  const held = scan.held;
  const report = held.size ? incomplete(commits, held, ref) : [];
  const branch = scan.clean("branch name", note.branch).replace(/[<>]/g, "");
  const renamed = rewrite(commits, redactions, scan, held);
  const tip = renamed.get(commits.at(-1)) ?? git("rev-parse", ref);
  const title = scan.clean("pull request title", note.title);
  const body = cleanBody(scan, note.body);
  const check = scanner(checked);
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
  const blocked = [...report, ...[...check.waits.values(), ...check.redacted].map(line => `still present after rewrite: ${line}`)];
  return { dir, note: { ...note, branch }, ref, tip, title, body, held, redacted: [...scan.redacted], waits: [...scan.waits.values()], blocked };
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
const pullRequestPaths = text => {
  const block = text.match(/^on:\s*\n((?:[ \t]+.*\n|\s*\n)+)/m)?.[1];
  if (!block) throw new Error("unknown form of the on: key");
  const lines = block.split("\n").filter(line => line.trim());
  const start = lines.indexOf("  pull_request:");
  if (start < 0) {
    if (/pull_request(?!_)/.test(block)) throw new Error("unknown form of the pull_request trigger");
    return null;
  }
  let paths = null, inPaths = false;
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,2}\S/.test(line)) break;
    const item = inPaths && line.match(/^ {6}- (['"]?)([^'"!]+)\1$/);
    if (item) paths.push(item[2]);
    else if (line === "    paths:") [paths, inPaths] = [[], true];
    else if (line === "    branches: [main]") inPaths = false;
    else throw new Error(`unknown pull_request filter: ${line.trim()}`);
  }
  return paths ?? ["**"];
};
const expectedWorkflows = (repo, number, sha) => {
  const files = [];
  for (let page = 1; ; page++) {
    const batch = api("GET", `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    files.push(...batch.flatMap(file => [file.filename, file.previous_filename].filter(Boolean)));
    if (batch.length < 100) break;
  }
  const disabled = new Set(api("GET", `repos/${repo}/actions/workflows?per_page=100`).workflows.filter(flow => flow.state !== "active").map(flow => flow.path));
  git("fetch", "-q", "origin", "main");
  const tree = git("merge-tree", "--write-tree", "origin/main", sha);
  return git("ls-tree", "--name-only", tree, ".github/workflows/").split("\n").filter(path => /\.ya?ml$/.test(path) && !disabled.has(path)).filter(path => {
    const paths = pullRequestPaths(`${git("cat-file", "blob", `${tree}:${path}`)}\n`);
    return paths && (paths.includes("**") || files.some(file => paths.some(glob => matchesGlob(file, glob))));
  });
};
const passed = item => ["success", "neutral", "skipped"].includes(item.conclusion);
const checksGreen = (repo, number, sha) => {
  const expected = expectedWorkflows(repo, number, sha);
  let missing = expected;
  for (let i = 0; i < 90; i++) {
    const runs = api("GET", `repos/${repo}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`).workflow_runs;
    const checks = api("GET", `repos/${repo}/commits/${sha}/check-runs?per_page=100`).check_runs;
    missing = expected.filter(path => !runs.some(flow => flow.path === path));
    const all = [...runs, ...checks];
    if (all.some(item => item.status === "completed" && !passed(item))) return false;
    if (!missing.length && all.length && all.every(item => item.status === "completed")) return true;
    sleep(10);
  }
  if (missing.length) console.log(`no run appeared for: ${missing.join(", ")}`);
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
      if (!checksGreen(repo, pull.number, tip)) throw new Error(`checks are not green on ${pull.html_url}; not merged`);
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

const upload = (send, checked) => {
  const { missing } = values();
  if (missing.length) console.log(`no value entered for: ${missing.join(", ")}`);
  const waiting = join(handin, "waiting");
  const ids = existsSync(waiting) ? readdirSync(waiting).sort() : [];
  if (!ids.length) return console.log("nothing is waiting");
  git("fetch", "-q", "origin");
  let failed = 0;
  for (const id of ids) {
    try {
      const item = prepare(join(waiting, id), checked);
      console.log(`\n${id} (${item.note.state} -> ${item.note.branch})`);
      for (const line of item.redacted) console.log(`  redacted ${line}`);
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
else if ((mode === "check" || mode === "send") && (!rest.length || rest[0] === "--checked" && rest.length === 2)) upload(mode === "send", new Set((rest[1] ?? "").split(",")));
else stop("use: hand-in ..., check [--checked id,id] or send [--checked id,id]");
