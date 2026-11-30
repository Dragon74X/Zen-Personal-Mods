import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../peekflow/peekflow.uc.js", import.meta.url), "utf8");
const SHOW = "browser.tabs.hoverPreview.enabled", PICTURES = "browser.tabs.hoverPreview.showThumbnails";
const flush = () => new Promise(resolve => setImmediate(resolve));

function events() {
  const listeners = new Map();
  return {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
    fire: (name, event = {}) => listeners.get(name)?.(event),
  };
}
function environment(initial = {}, defaults = { [SHOW]: false, [PICTURES]: true }) {
  const user = new Map(Object.entries(initial)), windows = [], observers = new Set(), waiting = new Set();
  const get = (name, fallback) => user.has(name) ? user.get(name) : defaults[name] ?? fallback;
  function set(name, value) {
    if (user.has(name) && user.get(name) === value) return;
    user.set(name, value);
    for (const item of [...observers]) if (name.startsWith(item.prefix)) item.observer.observe(null, null, name);
  }
  const Services = { prefs: {
    getBoolPref: get, getIntPref: get, getStringPref: get, setBoolPref: set,
    prefHasUserValue: name => user.has(name), clearUserPref: name => user.delete(name),
    addObserver: (prefix, observer) => observers.add({ prefix, observer }),
    removeObserver: (_, observer) => { for (const item of observers) if (item.observer === observer) observers.delete(item); },
  }, obs: { addObserver: fn => waiting.add(fn), removeObserver: fn => waiting.delete(fn) },
  wm: { getEnumerator: () => windows.values() } };
  // Pictures are fake blobs that carry their own object URL.
  const URL = { createObjectURL: blob => blob.url, revokeObjectURL() {} };
  function add({ started = true } = {}) {
    const pending = [], idle = [], unloaders = [], classes = new Set();
    const box = { firstChild: null, classList: { add: v => classes.add(v), remove: v => classes.delete(v) },
      replaceChildren(child) { this.firstChild?.remove(); this.firstChild = child; child.isConnected = true; child.parent = this; } };
    const panel = { ...events(), querySelector: selector => selector === ".tab-preview-thumbnail-container" ? box : null,
      querySelectorAll: () => [] };
    const tabPanel = Object.create({ get popupOptions() { return {}; }, activate() {} });
    // Sine's reason for unloading: "release" is the mod being turned off or removed.
    const window = { ...events(), gBrowserInit: { delayedStartupFinished: started }, __zzSineUnloadReasons: new Map([["zz-peekflow", "release"]]),
      addUnloadListener: fn => unloaders.push(fn), requestIdleCallback: fn => idle.push(fn),
      PageThumbs: { captureTabPreviewThumbnail: (_, canvas) => new Promise(resolve => pending.push({ resolve, canvas })) } };
    const document = { getElementById: () => panel, createElementNS: (_, tag) => ({ tag, isConnected: false,
      remove() { this.isConnected = false; if (this.parent?.firstChild === this) this.parent.firstChild = null; },
      toBlob: fn => fn({}),
    }) };
    const gBrowser = { tabs: [], tabContainer: { previewPanel: { tabPanel } } };
    const context = { window, document, gBrowser, Services, Intl, URL };
    windows.push(window);
    const inject = () => vm.runInNewContext(source, context);
    inject();
    return { window, panel, tabPanel, box, classes, pending, idle, inject, unload: () => unloaders.forEach(fn => fn()) };
  }
  return { user, get, set, add, waiting };
}
function tab(selected = true) {
  return { selected, linkedBrowser: {}, hasAttribute: () => false };
}

test("Peekflow restores original native values and user-value absence", () => {
  const e = environment({ [SHOW]: false }), w = e.add();
  assert.equal(e.get(SHOW), true);
  assert.equal(e.user.get("zzpeek.saved.show"), false);
  assert.equal(e.user.get("zzpeek.saved.pictures.had"), false);
  e.set("zzpeek.show", false);
  e.set("zzpeek.show", true);
  w.unload();
  assert.equal(e.user.get(SHOW), false);
  assert.equal(e.user.has(PICTURES), false);
  assert.equal([...e.user.keys()].filter(k => k.startsWith("zzpeek.saved.")).length, 0);
});

test("manual native changes survive unrelated settings, new windows, and unload", () => {
  const e = environment({}, { [SHOW]: true, [PICTURES]: true }), a = e.add();
  e.set(SHOW, false);
  e.set("zzpeek.gap", "8");
  const b = e.add();
  assert.equal(e.get(SHOW), false);
  a.unload();
  b.unload();
  assert.equal(e.user.get(SHOW), false);
});

test("clearing a native user value remains cleared on unload", () => {
  const e = environment({ [SHOW]: false }, { [SHOW]: true, [PICTURES]: true }), w = e.add();
  e.user.delete(SHOW);
  w.unload();
  assert.equal(e.user.has(SHOW), false);
  assert.equal(e.get(SHOW), true);
});

test("only final active window restores shared prefs, independent of unload order", () => {
  for (const reverse of [false, true]) {
    const e = environment({ [SHOW]: false }), windows = [e.add(), e.add()];
    if (reverse) windows.reverse();
    windows[0].unload();
    assert.equal(e.get(SHOW), true);
    assert.equal(e.user.has("zzpeek.saved.show"), true);
    windows[1].unload();
    assert.equal(e.get(SHOW), false);
    assert.equal(e.user.has("zzpeek.saved.show"), false);
  }
});

test("reinjection keeps ownership until the replacement unloads", () => {
  const e = environment({ [SHOW]: false }), w = e.add();
  w.inject();
  assert.equal(e.get(SHOW), true);
  w.unload();
  assert.equal(e.get(SHOW), false);
  assert.equal(e.user.has("zzpeek.saved.show"), false);
});

test("closing the browser keeps the settings applied; only turning Peekflow off hands them back", () => {
  const e = environment({ [SHOW]: false }), w = e.add();
  w.window.__zzSineWindowClosing = true;
  w.unload();
  assert.equal(e.get(SHOW), true, "no restore and re-apply at every quit and start");
  assert.equal(e.user.has("zzpeek.saved.show"), true);
  const updated = e.add();
  updated.window.__zzSineUnloadReasons.set("zz-peekflow", "update");
  updated.unload();
  assert.equal(e.get(SHOW), true, "nor when Sine re-injects an update");
});

test("disabling pictures immediately removes selected-tab canvas", async () => {
  const e = environment(), w = e.add();
  w.tabPanel.activate(tab());
  const capture = w.pending.shift();
  capture.resolve(true);
  await flush();
  assert.equal(w.box.firstChild, capture.canvas);
  e.set("zzpeek.pictures", false);
  assert.equal(w.box.firstChild, null);
  assert.equal(capture.canvas.isConnected, false);
  assert.equal(w.classes.has("hide-thumbnail"), true);
  w.tabPanel.activate(tab());
  assert.equal(w.pending.length, 0);
});

test("queued capture cannot return after pictures off, including off then on", async () => {
  for (const enableAgain of [false, true]) {
    const e = environment(), w = e.add();
    w.tabPanel.activate(tab());
    const capture = w.pending.shift();
    e.set("zzpeek.pictures", false);
    if (enableAgain) e.set("zzpeek.pictures", true);
    capture.resolve(true);
    await flush();
    assert.equal(w.box.firstChild, null);
    assert.equal(capture.canvas.isConnected, false);
  }
});

test("same document shares one capture; navigation rejects the old result", async () => {
  const e = environment(), w = e.add(), current = tab();
  w.tabPanel.activate(current); w.tabPanel.activate(current);
  assert.equal(w.pending.length, 1);
  const [first] = w.pending;
  current.linkedBrowser = {};
  w.tabPanel.activate(current);
  assert.equal(w.pending.length, 2);
  const second = w.pending[1]; second.resolve(true); await flush();
  first.resolve(true); await flush();
  assert.equal(w.box.firstChild, second.canvas);
  w.unload(); assert.equal(w.box.firstChild, null);
});

test("idle last-view capture does no work after pictures disabled or window retired", () => {
  for (const retire of [false, true]) {
    const e = environment(), w = e.add();
    let snapshots = 0;
    const loaded = { ...tab(false), isConnected: true, linkedBrowser: { browsingContext: { currentWindowGlobal: { drawSnapshot: () => { snapshots++; return new Promise(() => {}); } } } } };
    w.window.fire("TabAttrModified", { target: loaded, detail: { changed: ["busy"] } });
    // The small hover picture and the whole-page view used when switching.
    assert.equal(w.idle.length, 2);
    if (retire) w.window.fire("unload");
    else { e.set("zzpeek.pictures", false); e.set("zzpeek.switch-preview", false); }
    while (w.idle.length) w.idle.shift()();
    assert.equal(w.pending.length, 0);
    assert.equal(snapshots, 0);
  }
});

test("show off cancels queued/idle captures even when pictures remains on", async () => {
  for (const enableAgain of [false, true]) {
    const e = environment(), w = e.add();
    w.tabPanel.activate(tab());
    const capture = w.pending.shift();
    w.window.fire("TabAttrModified", { target: tab(false), detail: { changed: ["busy"] } });
    e.set("zzpeek.show", false);
    w.idle.shift()();
    assert.equal(w.pending.length, 0);
    if (enableAgain) e.set("zzpeek.show", true);
    capture.resolve(true); await flush();
    assert.equal(w.box.firstChild, null);
  }
});

test("pending and discarded tabs never start thumbnail capture", () => {
  const e = environment(), w = e.add();
  for (const name of ["pending", "discarded"]) {
    const t = tab(); t.hasAttribute = key => key === name;
    w.tabPanel.activate(t);
    assert.equal(w.pending.length, 0, name);
  }
});

test("an unloaded tab's preview shows its newest last view", () => {
  const e = environment(), w = e.add(), t = tab(false);
  let unloaded = false;
  t.hasAttribute = name => name === "pending" && unloaded;
  w.tabPanel.activate(t);
  for (const url of ["blob:first", "blob:second"]) {
    unloaded = false;
    w.panel.fire("TabPreviewThumbnailUpdated", { detail: { thumbnail: { toBlob: fn => fn({ url }) } } });
    unloaded = true;
    w.panel.fire("TabPreviewUpdated");
    assert.equal(w.box.firstChild.src, url);
  }
});

test("delayed startup starts the copy once; retiring or closing first drops the wait", () => {
  const e = environment(), w = e.add({ started: false }), [observer] = e.waiting;
  observer({});
  assert.equal(e.get(SHOW), false, "another window's startup is not this one's");
  observer(w.window);
  assert.equal(e.get(SHOW), true);
  assert.equal(e.waiting.size, 0);
  for (const end of ["retire", "unload"]) {
    const early = e.add({ started: false });
    assert.equal(e.waiting.size, 1);
    if (end === "retire") early.window.__zzpeekInstance.retire(); else early.window.fire("unload");
    assert.equal(e.waiting.size, 0, end);
  }
});
