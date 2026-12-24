import assert from "node:assert/strict";
import { test } from "node:test";
import { installSineUpdateGuard } from "../zen-turbo/sine-update-guard.sys.mjs";

const entry = { id: "x", preferences: "preferences.json", scripts: { "x.uc.js": {} } };

function disk() {
  const files = new Map(), writes = [];
  let registry = { x: entry };
  const under = dir => [...files.keys()].filter(f => f === dir || f.startsWith(dir + "/"));
  const IOUtils = {
    async exists(path) { return under(path).length > 0; },
    async remove(path) { for (const f of under(path)) files.delete(f); },
    async copy(from, to) { for (const f of under(from)) files.set(to + f.slice(from.length), files.get(f)); },
    async writeJSON(path, value, options) { writes.push(options); registry = structuredClone(value); },
  };
  const utils = { modsDir: "/m", modsDataFile: "/m/mods.json", getModFolder: id => "/m/" + id,
    async getMods() { return structuredClone(registry); }, async getModPreferences() {} };
  const manager = {
    async updateMods() {}, async installMod() {},
    async processModUpdate() { return { changed: false }; },
    async syncModData(_repo, _list, theme, installed) {
      PathUtils.join(utils.modsDir, "temp");
      if (installed) { await IOUtils.copy("/m/x", "/m/tmp-x"); await IOUtils.remove("/m/x"); }
      throw new Error("download failed");
    },
  };
  const PathUtils = { join: (...parts) => parts.join("/") };
  return { files, writes, manager, utils, IOUtils, PathUtils,
    put: (dir, tag) => { for (const name of ["preferences.json", "x.uc.js"]) files.set(dir + "/" + name, tag); } };
}

const install = f => installSineUpdateGuard(f.manager, f.utils, { IOUtils: f.IOUtils, PathUtils: f.PathUtils });

test("a copy left by a quit mid-update is put back at the next check", async () => {
  const f = disk();
  f.put("/m/tmp-x", "old");
  f.files.set("/m/x/x.uc.js", "half");
  install(f);
  await f.manager.processModUpdate(entry, {}, null);
  assert.equal(f.files.get("/m/x/x.uc.js"), "old");
  assert.equal(f.files.get("/m/x/preferences.json"), "old");
  assert.equal([...f.files.keys()].some(k => k.startsWith("/m/tmp-x")), false);
});

test("a whole mod folder wins over a leftover copy", async () => {
  const f = disk();
  f.put("/m/x", "new");
  f.files.set("/m/tmp-x/x.uc.js", "old, half copied");
  install(f);
  await f.manager.processModUpdate(entry, {}, null);
  assert.equal(f.files.get("/m/x/x.uc.js"), "new");
  assert.equal([...f.files.keys()].some(k => k.startsWith("/m/tmp-x")), false);
});

test("two incomplete copies are both left for the user", async () => {
  const f = disk();
  f.files.set("/m/tmp-x/x.uc.js", "half");
  f.files.set("/m/x/preferences.json", "half");
  install(f);
  await assert.rejects(f.manager.processModUpdate(entry, {}, null), /Recovery copy retained/);
  assert.equal(f.files.size, 2);
});

test("a reinstall is not blocked by a leftover copy and does not delete it", async () => {
  const f = disk();
  f.put("/m/tmp-x", "old");
  install(f);
  await assert.rejects(f.manager.syncModData("r", {}, entry), /download failed/);
  assert.equal(f.files.get("/m/tmp-x/x.uc.js"), "old");
});

test("the mod registry is written through a temporary file, and a second write keeps another writer's change", async () => {
  const f = disk();
  install(f);
  const held = await f.utils.getMods();
  const other = await f.utils.getMods();
  other.x.enabled = false;
  await f.IOUtils.writeJSON(f.utils.modsDataFile, other);
  held.y = { id: "y" };
  await f.IOUtils.writeJSON(f.utils.modsDataFile, held);
  held.z = { id: "z" };
  await f.IOUtils.writeJSON(f.utils.modsDataFile, held);
  const now = await f.utils.getMods();
  assert.equal(now.x.enabled, false);
  assert.ok(now.y && now.z);
  assert.deepEqual(f.writes.at(-1), { tmpPath: "/m/mods.json.tmp" });
});

test("disable and uninstall are told apart from updates even when Sine needs no update guard", async () => {
  const f = disk();
  f.manager.syncModData = async () => "already fixed";
  const window = {}, seen = [];
  f.manager.removeListenersForDOM = () => {};
  f.manager.removeUnloadListeners = async id => seen.push(window.__zzSineUnloadReasons.get(id));
  f.manager.triggerUnloadListener = async () => {};
  const services = { wm: { getEnumerator: () => [window] }, prefs: { getBoolPref: (_k, d) => d } };
  assert.equal(installSineUpdateGuard(f.manager, f.utils, { Services: services }), false);
  await f.manager.removeUnloadListeners("zz-zen-turbo");
  assert.deepEqual(seen, ["release"]);
});
