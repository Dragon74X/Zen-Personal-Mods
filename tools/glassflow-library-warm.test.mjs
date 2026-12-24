import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../glassflow-library/glassflow-library.uc.js", import.meta.url), "utf8");

async function run(warm) {
  const node = { hasAttribute: () => false }, imports = [], observers = [], timers = [], idle = [];
  let defined;
  const prefs = new Map([["zzlib.warm", warm], ["zzlib.float.gap", "10px"]]);
  const window = {
    addEventListener() {}, removeEventListener() {},
    requestIdleCallback: callback => idle.push(callback), cancelIdleCallback() {},
    gZenStartup: { promiseInitialized: Promise.resolve() },
  };
  const style = { setProperty() {}, removeProperty() {} };
  vm.runInContext(source, vm.createContext({
    window, console,
    document: {
      documentElement: { style, appendChild() {} },
      querySelector: selector => selector === "zen-library" ? node : null,
      getElementById: () => null,
      createElementNS: () => ({ remove() {} }),
    },
    customElements: { get: () => defined, whenDefined: () => new Promise(() => {}) },
    ChromeUtils: { importESModule: url => { imports.push(url); return {}; } },
    Services: { prefs: {
      PREF_STRING: 32, PREF_INT: 64, PREF_BOOL: 128, PREF_INVALID: 0,
      getPrefType: name => !prefs.has(name) ? 0 : typeof prefs.get(name) === "number" ? 64 : 32,
      getIntPref: name => prefs.get(name), getStringPref: name => prefs.get(name),
      getBranch: () => ({ getChildList: () => [] }),
      addObserver: (branch, observer) => observers.push({ branch, observer }), removeObserver() {},
    } },
    gBrowser: { selectedTab: { hasAttribute: () => false } },
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: () => Promise.reject(new Error("offline")),
    setTimeout: callback => timers.push(callback), clearTimeout() {},
  }));
  await Promise.resolve();
  return { node, imports, observers, timers, idle, define: () => { defined = class {}; } };
}

test("a float setting changed before Zen defines the Library leaves its element alone", async () => {
  const { node, observers } = await run(2);
  observers.find(o => o.branch === "zzlib.").observer.observe(null, null, "zzlib.float.gap");
  observers.find(o => o.branch === "zen.tabs.vertical.right-side").observer.observe();
  assert.equal(Object.hasOwn(node, "openProgress"), false, "an own property would shadow Zen's accessor after the upgrade");
});

test("warm Built loads Zen's Library although its static element is already in the window", async () => {
  const { imports, timers, idle } = await run(2);
  for (const callback of timers) callback();
  for (const callback of idle) callback();
  assert.deepEqual(imports, ["moz-src:///zen/library/ZenLibrary.mjs"]);
});

test("warm Code only loads the sections, and Off loads nothing", async () => {
  for (const [warm, count] of [[1, 7], [0, 0]]) {
    const { imports, timers, idle } = await run(warm);
    for (const callback of timers) callback();
    for (const callback of idle) callback();
    assert.equal(imports.length, count);
    assert.ok(imports.every(url => url.includes("/sections/")));
  }
});
