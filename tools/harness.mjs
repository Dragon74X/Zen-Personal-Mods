import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const root = new URL("../", import.meta.url);

export const mods = readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name !== "zenslop" && existsSync(new URL(`${entry.name}/theme.json`, root)))
  .map(entry => entry.name).sort();

export async function load(mod, names, context) {
  const source = await readFile(new URL(`${mod}/${mod}.uc.js`, root), "utf8");
  const marker = source.includes("\n  const MOD_ID = ") ? `  const MOD_ID = "zz-${mod}";` : "  function start() {";
  assert.ok(source.includes(marker), `${mod} has no load marker`);
  const sandbox = vm.createContext({ console, CustomEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } }, ...context });
  vm.runInContext(source.replace(marker, `  globalThis.harness = {${names}}; return;\n${marker}`), sandbox);
  return sandbox.harness;
}
