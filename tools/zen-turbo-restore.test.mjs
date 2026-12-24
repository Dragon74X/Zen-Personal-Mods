import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

test("Turbo restores what it wrote even after a later release changes a pack's value", async () => {
  const values = new Map([["p", 10]]), cleared = [];
  const prefs = { PREF_BOOL: 128, PREF_INT: 64, PREF_STRING: 32, getPrefType: k => (values.has(k) ? 64 : 0),
    getIntPref: k => values.get(k), setIntPref: (k, v) => values.set(k, v), getBoolPref: (_k, d) => d,
    clearUserPref: k => { values.delete(k); cleared.push(k); } };
  const { revertPack, PACKS } = await load("zen-turbo", "revertPack, PACKS", { window: {}, Services: { prefs } });
  const [name, current] = PACKS.network[0];
  values.set(name, current - 1);
  const saved = { [name]: { had: true, v: 6, applied: current - 1 } };
  assert.equal(revertPack("network", saved), true);
  assert.equal(values.get(name), 6);
  assert.deepEqual(saved, {});
  values.set(name, 99);
  const edited = { [name]: { had: false, applied: current } };
  revertPack("network", edited);
  assert.equal(values.get(name), 99);
  assert.deepEqual(cleared, []);
});
