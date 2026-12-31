import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { isIPv6 } from "node:net";

const valuesFile = process.env.PRIVACY_VALUES || "/mnt/project-files/private/privacy-values.txt";
const stop = message => { console.error(`privacy scan stopped: ${message}`); process.exit(1); };

const readValues = () => {
  let text;
  try { text = readFileSync(valuesFile, "utf8"); } catch (error) { stop(`values file ${valuesFile} cannot be read (${error.code}). Nothing was checked.`); }
  const values = [...text.matchAll(/^(name|user|pc)=(.+)$/gm)].map(([, kind, value]) => [kind, value.trim()]).filter(([, value]) => value);
  const missing = ["name", "user", "pc"].filter(kind => !values.some(([k]) => k === kind));
  if (missing.length) stop(`values file ${valuesFile} has no value for: ${missing.join(", ")}. Nothing was checked.`);
  return values;
};

let loaded;
const values = () => loaded ??= readValues();
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const literal = value => new RegExp(`(?<![A-Za-z0-9])${escape(value)}(?![A-Za-z0-9])`, "gi");
const kinds = { name: "name", user: "user name", pc: "PC name" };
const allowedEmail = /@(users\.noreply\.github\.com|example\.(com|org|net))$|\.(invalid|test|example)$|^(noreply@(anthropic|github)\.com|git@github\.com)$/i;
const placeholderUser = /^([<$%{[].*|you|me|user|username|claude|runner|public|default)$/i;
const patterns = [
  ["email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, match => !allowedEmail.test(match[0]) && !/\.(js|mjs|jsm|css|json|png|svg)$/i.test(match[0])],
  ["IP address", /(?<![\w.])((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/g, match => !/^127\.|^0\.0\.0\.0$/.test(match[0])],
  ["IP address", /(?<![\w:.])[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/g, match => isIPv6(match[0]) && /\d/.test(match[0]) && match[0].split(":").filter(Boolean).length > 1],
  ["Steam ID", /(?<!\d)7656119\d{10}(?!\d)|STEAM_[0-5]:[01]:\d+/g, () => true],
  ["profile path", /(?:[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)|(?<![\w.-])\/(?:home|Users)\/|%2FUsers%2F)([^\\/\s"'`|:*?),;]+)/gi, match => !placeholderUser.test(match[1])],
];

const svgPath = /(?<=["'])[Mm][-\d\s,.MmLlHhVvCcSsQqTtAaZz]*(?=["'\\])/g;
const findings = [];
const check = (place, raw) => {
  const text = raw.replaceAll("\0", "");
  for (const [kind, value] of values()) if (literal(value).test(text)) findings.push([kinds[kind], place]);
  const plain = text.replace(svgPath, "");
  for (const [kind, pattern, counts] of patterns) if ([...(kind === "IP address" ? plain : text).matchAll(pattern)].some(counts)) findings.push([kind, place]);
};
const report = () => {
  if (!findings.length) return;
  let output = [...new Set(findings.map(([kind, place]) => `${kind}: ${place}`))].join("\n");
  for (const [kind, value] of values()) output = output.replace(literal(value), `<${kinds[kind]}>`);
  stop(`private data found. Nothing was sent.\n${output}`);
};

const git = (...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: 1 << 30 });

const checkCommit = commit => {
  const short = commit.slice(0, 8);
  const [parents, author, authorEmail, committer, committerEmail, ...message] = git("show", "-s", "--format=%P%x00%an%x00%ae%x00%cn%x00%ce%x00%B", commit).split("\0");
  check(`commit ${short} author`, `${author}\n${authorEmail}`);
  check(`commit ${short} committer`, `${committer}\n${committerEmail}`);
  check(`commit ${short} message`, message.join("\0"));
  for (const file of git("show", "--format=", "--name-only", "--diff-filter=ACMRT", commit).split("\n").filter(Boolean)) check(`commit ${short} file name ${file}`, file);
  const added = "+".repeat(Math.max(1, parents.split(" ").filter(Boolean).length));
  let file = "", line = 0, hunk = false;
  for (const row of git("show", "--format=", "--cc", "--text", "--unified=0", "--no-ext-diff", "--no-textconv", commit).split("\n")) {
    if (row.startsWith("diff ")) { hunk = false; file = row.replace(/^diff --(git a\/.* b\/|cc |combined )/, ""); }
    else if (row.startsWith("@@")) { hunk = true; line = Number(row.match(/\+(\d+)/)[1]); }
    else if (hunk && !row.startsWith("-")) {
      if (row.startsWith(added)) check(`commit ${short} ${file}:${line}`, row.slice(added.length));
      line++;
    }
  }
};

const prePush = remote => {
  const commits = new Set();
  for (const row of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
    const [, localSha, remoteRef] = row.split(" ");
    if (/^0+$/.test(localSha)) continue;
    check(`ref ${remoteRef}`, remoteRef);
    if (git("cat-file", "-t", localSha).trim() === "tag") check(`tag ${remoteRef}`, git("cat-file", "tag", localSha));
    for (const commit of git("rev-list", localSha, "--not", `--remotes=${remote}`).split("\n").filter(Boolean)) commits.add(commit);
  }
  commits.forEach(checkCommit);
};

const gh = args => {
  const writes = args[0] === "api" && args.some(arg => /^(-f|-F|--field|--raw-field|--input|-X|--method)/.test(arg));
  let input;
  if (writes) {
    const requestedBy = values().filter(([kind]) => kind === "name").map(([, value]) => new RegExp(`^_Requested by \\*\\*${escape(value)}\\*\\*( · \\[project thread\\]\\(https://claude\\.ai/\\S+\\))?_\\r?$`, "gm"));
    const checkText = (place, text) => check(place, requestedBy.reduce((rest, line) => rest.replace(line, ""), text));
    args.forEach((arg, i) => {
      checkText("GitHub request argument", arg.replace(/^(-f|-F|--field=|--raw-field=)?[\w[\]]+=/, ""));
      const file = arg.match(/=@(.+)$/)?.[1] ?? (args[i - 1] === "--input" ? arg : arg.match(/^--input=(.+)$/)?.[1]);
      if (!file) return;
      const body = readFileSync(file === "-" ? 0 : file, "utf8");
      if (file === "-") input = body;
      let texts = [body];
      try { texts = []; JSON.parse(body, (key, value) => { if (typeof value === "string") texts.push(value); return value; }); } catch { texts = [body]; }
      texts.forEach(text => checkText(`GitHub request file ${file}`, text));
    });
    report();
  }
  const result = spawnSync("/usr/local/bin/gh", args, { stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"], input });
  process.exit(result.status ?? 1);
};

const [mode, ...rest] = process.argv.slice(2);
if (mode === "pre-push") prePush(rest[0]);
else if (mode === "text") check("text", readFileSync(0, "utf8"));
else if (mode === "gh") gh(rest);
else stop(`unknown mode ${mode}`);
report();
