import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as acorn from "acorn";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const files = git("ls-files").split("\n");
const errors = [];
const fail = (file, message) => errors.push(`${file}: ${message}`);
const read = file => readFileSync(file, "utf8");
const mods = files.filter(f => f.endsWith("/theme.json") && f.split("/").length === 2).map(f => f.split("/")[0]);

const jsComments = source => {
  const found = [];
  const options = { ecmaVersion: "latest", allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, onComment: (block, text, start) => found.push(start) };
  try { acorn.parse(source, { ...options, sourceType: "module" }); } catch { found.length = 0; acorn.parse(source, options); }
  const header = source.match(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/);
  return found.filter(start => start >= (header ? header[0].length : 0));
};
const cssComments = source => {
  const found = [];
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "/" && source[i + 1] === "*") { found.push(i); i = source.indexOf("*/", i + 2); if (i < 0) break; }
  }
  return found;
};
const lineOf = (source, index) => source.slice(0, index).split("\n").length;

for (const file of files) {
  if (/(^|\/)(AGENTS|CLAUDE)\.md$/i.test(file)) fail(file, "agent instruction files are not allowed; rules live in tools/lint.mjs");
  if (file.endsWith(".md") && file !== "README.md" && !mods.some(m => file === `${m}/README.md`)) fail(file, "markdown is only allowed as the root or a mod README");
  let positions = null;
  if (/\.(js|mjs)$/.test(file)) positions = jsComments(read(file));
  else if (file.endsWith(".css")) positions = cssComments(read(file));
  if (positions?.length) fail(`${file}:${lineOf(read(file), positions[0])}`, `comment (${positions.length} in file)`);
  if (file.endsWith(".py")) {
    const out = execFileSync("python3", ["-c", "import sys,tokenize\nfor t in tokenize.generate_tokens(open(sys.argv[1]).readline):\n    if t.type==tokenize.COMMENT and not t.string.startswith('#!'): print(t.start[0])", file], { encoding: "utf8" }).trim();
    if (out) fail(`${file}:${out.split("\n")[0]}`, "comment");
  }
  if (/\.(ps1|ya?ml)$/.test(file)) {
    const lines = read(file).split("\n");
    lines.forEach((line, i) => { if (/^\s*#(?!!)/.test(line)) fail(`${file}:${i + 1}`, "comment"); });
  }
}

for (const file of files.filter(f => /^tools\/[\w-]*probe[\w-]*\.js$/.test(f))) {
  const source = read(file);
  if (/\bF8\b|>Begin<|'Begin'|'Next'|\bprompt\(|\bconfirm\(|\balert\(/.test(source)) fail(file, "probes run unattended: no F8, Begin/Next controls or prompts");
}

for (const file of files.filter(f => f.startsWith("iconflow/") && /\.(js|css)$/.test(f))) {
  if (/titlebar-(close|min|max|restore)|windowcontrols|window-controls|titlebar-button/.test(read(file))) fail(file, "Iconflow must not touch window controls");
}

const base = process.env.LINT_BASE;
if (base) {
  const changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
  for (const mod of mods) {
    if (!changed.some(f => f.startsWith(`${mod}/`) && f !== `${mod}/theme.json` && f !== `${mod}/README.md`)) continue;
    const before = JSON.parse(git("show", `${base}:${mod}/theme.json`));
    const after = JSON.parse(read(`${mod}/theme.json`));
    if (before.version === after.version) fail(`${mod}/theme.json`, "version not bumped");
    if (!(Date.parse(after.updatedAt) > Date.parse(before.updatedAt))) fail(`${mod}/theme.json`, "updatedAt must be later than the base release");
  }
  for (const script of files.filter(f => f.endsWith(".uc.js"))) {
    const mod = script.split("/")[0];
    if (!changed.some(f => f.startsWith(`${mod}/`) && f.endsWith(".sys.mjs") && !f.endsWith("sine-update-guard.sys.mjs"))) continue;
    for (const [, name] of read(script).matchAll(/\?v=\$\{(\w+)\}/g)) {
      const value = source => new RegExp(`\\b${name} = "([^"]*)"`).exec(source)?.[1];
      let before;
      try { before = value(git("show", `${base}:${script}`)); } catch { continue; }
      if (before !== undefined && before === value(read(script))) fail(script, `${name} must change when an actor file changes`);
    }
  }
}

if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log("lint ok");
