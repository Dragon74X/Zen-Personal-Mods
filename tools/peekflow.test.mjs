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
  }, obs: { addObserver: (fn, topic) => { if (topic === "browser-delayed-startup-finished") waiting.add(fn); }, removeObserver: fn => waiting.delete(fn) },
  wm: { getEnumerator: () => windows.values() } };
  // Pictures are fake blobs that carry their own object URL.
  const URL = { createObjectURL: blob => blob.url, revokeObjectURL() {} };
  function add({ started = true } = {}) {
    const pending = [], idle = [], unloaders = [], classes = new Set(), types = [];
    const box = { firstChild: null, classList: { add: v => classes.add(v), remove: v => classes.delete(v) },
      replaceChildren(child) { this.firstChild?.remove(); this.firstChild = child; child.isConnected = true; child.parent = this; } };
    const panel = { ...events(), querySelector: selector => selector === ".tab-preview-thumbnail-container" ? box : null,
      querySelectorAll: () => [] };
    const tabPanel = Object.create({ get popupOptions() { return {}; }, activate() {} });
    // Sine's reason for unloading: "release" is the mod being turned off or removed.
    const window = { ...events(), gBrowserInit: { delayedStartupFinished: started }, __zzSineUnloadReasons: new Map([["zz-peekflow", "release"]]),
      addUnloadListener: fn => unloaders.push(fn), requestIdleCallback: fn => idle.push(fn),
      PageThumbs: { captureTabPreviewThumbnail: (_, canvas) => new Promise(resolve => pending.push({ resolve, canvas })) } };
    let blobs = 0;
    const document = { getElementById: () => panel, createElementNS: (_, tag) => ({ tag, isConnected: false,
      remove() { this.isConnected = false; if (this.parent?.firstChild === this) this.parent.firstChild = null; },
      getContext: () => ({ drawImage() {} }),
      toBlob: (fn, type) => { types.push(type); fn({ url: "blob:" + ++blobs, type }); },
    }) };
    const gBrowser = { tabs: [], tabContainer: { previewPanel: { tabPanel } }, prepareDiscardBrowser: async () => "flushed" };
    const context = { window, document, gBrowser, Services, Intl, URL };
    windows.push(window);
    const inject = () => vm.runInNewContext(source, context);
    inject();
    return { window, panel, tabPanel, box, classes, pending, idle, inject, gBrowser, types, unload: () => unloaders.forEach(fn => fn()) };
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

// A loaded tab whose page can be drawn; counts the drawings.
function drawable() {
  const t = { ...tab(false), isConnected: true, closing: false, snapshots: 0 };
  t.linkedBrowser = { currentURI: { spec: "https://example.com/" },
    browsingContext: { currentWindowGlobal: { innerWindowId: 1, drawSnapshot: async () => { t.snapshots++; return { width: 800, height: 600, close() {} }; } } } };
  return t;
}

test("Pictures are taken only right before a tab unloads: never on switching or loading", async () => {
  const e = environment(), w = e.add(), t = drawable();
  w.window.fire("TabSelect", { target: tab(), detail: { previousTab: t } });
  w.window.fire("TabAttrModified", { target: t, detail: { changed: ["busy"] } });
  assert.equal(t.snapshots, 0, "switching away or a finished load draws nothing");
  assert.equal(w.idle.length, 0, "and queues nothing");
  assert.equal(await w.gBrowser.prepareDiscardBrowser(t), "flushed", "Firefox's own step still runs and answers");
  assert.equal(t.snapshots, 1, "one drawing, in the unload's first step");
  e.set("zzpeek.pictures", false); e.set("zzpeek.switch-preview", false);
  await w.gBrowser.prepareDiscardBrowser(t);
  assert.equal(t.snapshots, 1, "both pictures off: no drawing at all");
  w.window.fire("unload");
  await w.gBrowser.prepareDiscardBrowser(t);
  assert.equal(t.snapshots, 1, "a retired window leaves the unload alone");
});

test("show off cancels a queued hover capture even when pictures remains on", async () => {
  for (const enableAgain of [false, true]) {
    const e = environment(), w = e.add();
    w.tabPanel.activate(tab());
    const capture = w.pending.shift();
    e.set("zzpeek.show", false);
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

test("an unloaded tab's preview shows the picture taken right before its newest unload", async () => {
  const e = environment(), w = e.add(), t = drawable();
  let unloaded = false;
  t.hasAttribute = name => name === "pending" && unloaded;
  const shown = [];
  for (let i = 0; i < 2; i++) {
    unloaded = false;
    await w.gBrowser.prepareDiscardBrowser(t); await flush();
    unloaded = true;
    w.tabPanel.activate(t);
    w.panel.fire("TabPreviewUpdated");
    shown.push(w.box.firstChild?.src);
  }
  assert.ok(shown[0] && shown[1] && shown[0] !== shown[1], JSON.stringify(shown));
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

test("Views in memory keep within their count and bytes, the oldest going first and the newest always kept", () => {
  const start = source.indexOf("  function trimViews()"), end = source.indexOf("\n  }\n", start) + 4;
  const views = new Map(), ctx = vm.createContext({ views, VIEW_LIMIT: 3, VIEW_BYTES: 100 });
  vm.runInContext(source.slice(start, end) + "\nthis.trimViews = trimViews;", ctx);
  const add = (name, size) => { views.set(name, { blob: { size } }); ctx.trimViews(); return [...views.keys()].join(" "); };
  assert.equal(add("a", 40), "a");
  assert.equal(add("b", 40), "a b");
  assert.equal(add("c", 40), "b c", "over the bytes: the oldest goes");
  assert.equal(add("d", 10), "b c d");
  assert.equal(add("e", 10), "c d e", "over the count");
  assert.equal(add("f", 500), "f", "one view larger than the budget still stays");
});

test("With transparent web content a page is drawn on a clear backing and kept with its transparency; otherwise on white as JPEG", async () => {
  for (const clear of [false, true]) {
    const e = environment({ "browser.tabs.allow_transparent_browser": clear }), w = e.add(), t = drawable(), backings = [];
    const global = t.linkedBrowser.browsingContext.currentWindowGlobal, draw = global.drawSnapshot;
    global.drawSnapshot = (rect, scale, backing) => { backings.push(backing); return draw(); };
    await w.gBrowser.prepareDiscardBrowser(t); await flush();
    assert.deepEqual(backings, [clear ? "transparent" : "white"]);
    assert.ok(w.types.length >= 1 && w.types.every(type => type === (clear ? "image/webp" : "image/jpeg")), JSON.stringify(w.types));
  }
});

const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
test("Links read from a page are checked: http(s) only, bounded, boxes inside the window", () => {
  const ctx = vm.createContext({ LINK_MAX: 3 });
  vm.runInContext(slice("  function cleanLinks(", "  const shared = ") + "\nthis.cleanLinks = cleanLinks;", ctx);
  const out = JSON.parse(JSON.stringify(ctx.cleanLinks([
    { href: "https://a.example/x", rects: [[0.1, 0.1, 0.2, 0.2], [0.5, 0.5, 2, 0.6], "no"], blank: true },
    { href: "javascript:alert(1)", rects: [[0, 0, 1, 1]] },
    { href: "https://b.example/" + "y".repeat(3000), rects: [[0, 0, 1, 1]] },
    { href: "http://c.example/", rects: [[0.3, 0.3, 0.2, 0.4]] },
    { href: "http://d.example/", rects: [[0.3, 0.3, 0.4, 0.4]], blank: "yes" },
  ])));
  assert.deepEqual(out, [{ href: "https://a.example/x", rects: [[0.1, 0.1, 0.2, 0.2]], blank: true }],
    "bad schemes, overlong addresses, boxes out of the window or inverted, and entries past the bound are dropped");
  assert.equal(ctx.cleanLinks("nope"), null);
});

test("A point on the picture maps back to the link under it, the smallest box winning", () => {
  const links = [{ href: "https://outer.example/", rects: [[0, 0, 0.5, 0.5]] }, { href: "https://inner.example/", rects: [[0.1, 0.1, 0.2, 0.2]] }];
  // A 1000x500 picture filling an 800x600 area from its top left corner: scale 1.2, cropped on the right.
  const img = { naturalWidth: 1000, naturalHeight: 500, getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }) };
  const ctx = vm.createContext({ preview: { img, view: { links } } });
  vm.runInContext(slice("  function linkAt(", "  // Over a link, as on the page") + "\nthis.linkAt = linkAt;", ctx);
  const at = (clientX, clientY) => ctx.linkAt({ clientX, clientY })?.href ?? null;
  assert.equal(at(250, 120), "https://inner.example/");
  assert.equal(at(500, 300), "https://outer.example/");
  assert.equal(at(800, 400), null, "past the links");
  assert.equal(at(90, 120), null, "outside the picture");
});
