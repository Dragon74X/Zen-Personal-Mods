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
  const topics = new Map(), removed = [];
  const IOUtils = { remove: async path => { removed.push(path); }, getChildren: async () => [] };
  const PathUtils = { profileDir: "/profile", join: (...parts) => parts.join("/"), filename: path => path.split("/").pop() };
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
  }, obs: { addObserver: (fn, topic) => { if (topic === "browser-delayed-startup-finished") waiting.add(fn); else topics.set(topic, fn); }, removeObserver: fn => waiting.delete(fn) },
  wm: { getEnumerator: () => windows.values() } };
  const URL = { createObjectURL: blob => blob.url, revokeObjectURL() {} };
  function add({ started = true } = {}) {
    const pending = [], idle = [], unloaders = [], classes = new Set(), types = [];
    const box = { firstChild: null, classList: { add: v => classes.add(v), remove: v => classes.delete(v) },
      replaceChildren(child) { this.firstChild?.remove(); this.firstChild = child; child.isConnected = true; child.parent = this; } };
    const panel = { ...events(), querySelector: selector => selector === ".tab-preview-thumbnail-container" ? box : null,
      querySelectorAll: () => [] };
    const tabPanel = Object.create({ get popupOptions() { return {}; }, activate() {} });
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
    const SessionStore = { getCustomTabValue: tab => tab.viewId || "" };
    const context = { window, document, gBrowser, Services, Intl, URL, IOUtils, PathUtils, SessionStore };
    windows.push(window);
    const inject = () => vm.runInNewContext(source, context);
    inject();
    return { window, panel, tabPanel, box, classes, pending, idle, inject, gBrowser, types, unload: () => unloaders.forEach(fn => fn()) };
  }
  return { user, get, set, add, waiting, topics, removed };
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
test("What a page reports is checked: http(s) links only, known kinds, bounded, boxes inside the window", () => {
  const ctx = vm.createContext({ LINK_MAX: 3, ITEM_MAX: 3 });
  vm.runInContext(slice("  const ITEM_KINDS", "  const shared = ") + "\nthis.cleanLinks = cleanLinks; this.cleanItems = cleanItems;", ctx);
  const out = JSON.parse(JSON.stringify(ctx.cleanLinks([
    { href: "https://a.example/x", rects: [[0.1, 0.1, 0.2, 0.2], [0.5, 0.5, 2, 0.6], "no"], blank: true, cursor: "pointer" },
    { href: "javascript:alert(1)", rects: [[0, 0, 1, 1]] },
    { href: "https://b.example/" + "y".repeat(3000), rects: [[0, 0, 1, 1]] },
    { href: "http://c.example/", rects: [[0.3, 0.3, 0.2, 0.4]] },
    { href: "http://d.example/", rects: [[0.3, 0.3, 0.4, 0.4]], blank: "yes", cursor: "url(evil)" },
  ])));
  assert.deepEqual(out, [{ href: "https://a.example/x", rects: [[0.1, 0.1, 0.2, 0.2]], blank: true, noreferrer: false, cursor: "pointer" }],
    "bad schemes, overlong addresses, boxes out of the window or inverted, and entries past the bound are dropped");
  assert.equal(ctx.cleanLinks("nope"), null);
  const items = JSON.parse(JSON.stringify(ctx.cleanItems([
    { kind: "control", rect: [0.1, 0.1, 0.2, 0.2], path: "#play", tag: "button", label: "Play", cursor: "pointer", loose: true },
    { kind: "script", rect: [0.1, 0.1, 0.2, 0.2], path: "x", tag: "div", label: "" },
    { kind: "media", rect: [0, 0, 1, 0.5], path: "video", tag: "video", label: "", media: { time: 12.5, duration: 60, paused: true } },
    { kind: "media", rect: [0, 0, 1, 0.5], path: "video", tag: "video", label: "", media: { time: NaN, duration: 60 } },
    { kind: "field", rect: [0.1, 0.1, 0.2, 0.2], path: "input", tag: "Bad Tag", label: "" },
  ])));
  assert.deepEqual(items, [
    { kind: "control", rect: [0.1, 0.1, 0.2, 0.2], path: "#play", tag: "button", label: "Play", cursor: "pointer", loose: true },
    { kind: "media", rect: [0, 0, 1, 0.5], path: "video", tag: "video", label: "", cursor: "", loose: false, media: { time: 12.5, duration: 60, paused: true } },
  ], "unknown kinds, bad tags and media without a usable time are dropped");
});

test("A point on the picture maps back to the page, and to the smallest link or control under it", () => {
  const links = [{ href: "https://outer.example/", rects: [[0, 0, 0.5, 0.5]] }];
  const items = [{ kind: "control", rect: [0.1, 0.1, 0.2, 0.2], label: "Play" }, { kind: "media", rect: [0, 0, 1, 1] }];
  const img = { naturalWidth: 1000, naturalHeight: 500, getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }) };
  const ctx = vm.createContext({ preview: { img, view: { links, items } } });
  vm.runInContext(slice("  function pointAt(", "  let overHref = \"\";") + "\nthis.pointAt = pointAt; this.hitAt = hitAt;", ctx);
  const at = (clientX, clientY) => { const hit = ctx.hitAt(ctx.pointAt({ clientX, clientY })); return hit?.link?.href ?? hit?.item?.label ?? hit?.item?.kind ?? null; };
  assert.equal(at(250, 120), "Play", "the control inside the link's box");
  assert.equal(at(500, 300), "https://outer.example/");
  assert.equal(at(800, 400), "media", "past the link: the player under it");
  assert.equal(at(90, 120), null, "outside the picture");
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.pointAt({ clientX: 100 + 600, clientY: 50 + 300 }))), { fx: 0.5, fy: 0.5 });
});

const childSource = (await readFile(new URL("../peekflow/page-child.sys.mjs", import.meta.url), "utf8"))
  .replace(/^import .*$/m, "const setTimeout = (fn) => Promise.resolve().then(fn);").replace(/export /g, "");
function childWith(doc, win = {}) {
  const ctx = vm.createContext({ JSWindowActorChild: class {}, Date, Math, Number, String, Promise });
  vm.runInContext(childSource + "\nthis.Child = ZzPeekPageChild;", ctx);
  const child = new ctx.Child();
  Object.defineProperty(child, "document", { value: doc });
  Object.defineProperty(child, "contentWindow", { value: { innerWidth: 1000, innerHeight: 500, document: doc, ...win } });
  return child;
}
const el = (tag, label, [l, t, r, b], extra = {}) => ({ localName: tag, getAttribute: n => n === "aria-label" ? label : null, textContent: label,
  getBoundingClientRect: () => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t }), ...extra });

test("A control is found again only by its tag and label in about the same place; inside a player, by place", () => {
  const play = el("button", "Play", [100, 400, 160, 430]), other = el("button", "Delete", [100, 400, 160, 430]), moved = el("button", "Play", [900, 50, 960, 80]);
  const doc = { querySelector: () => null, getElementsByTagName: () => [other, moved, play] };
  const child = childWith(doc);
  const item = { tag: "button", label: "Play", path: "#x", rect: [0.1, 0.8, 0.16, 0.86] };
  assert.equal(child.find(doc, item, 1000, 500), play, "same label, nearby");
  assert.equal(child.find({ ...doc, getElementsByTagName: () => [other] }, item, 1000, 500), null, "another label in that place is never pressed");
  const pause = el("button", "Pause", [100, 400, 160, 430]);
  assert.equal(child.find({ ...doc, getElementsByTagName: () => [pause] }, { ...item, loose: true }, 1000, 500), pause, "a player's control whose label changed with its state");
});

test("Media go back to their time unless the site resumed within two seconds; a paused one stays paused; an ad is left alone", async () => {
  const video = (time, duration, paused = true) => el("video", "", [0, 0, 640, 360], { currentTime: time, duration, paused, readyState: 4,
    pause() { this.paused = true; }, addEventListener() {}, removeEventListener() {} });
  const saved = [{ rect: [0, 0, 0.64, 0.72], media: { time: 20, duration: 60, paused: true } }];
  for (const [site, playing, expect] of [[17, false, 20], [19, false, 19], [20.5, true, 20.5]]) {
    const v = video(site, 60, !playing), doc = { querySelectorAll: () => [v] }, result = { media: 0 };
    await childWith(doc).restoreMedia(doc, 1000, 500, saved, result);
    assert.equal(v.currentTime, expect, `site at ${site}`);
    assert.equal(v.paused, true, "paused when left paused");
  }
  const ad = video(3, 15, false), doc = { querySelectorAll: () => [ad] }, result = { media: 0 };
  await childWith(doc).restoreMedia(doc, 1000, 500, saved, result);
  assert.deepEqual([ad.currentTime, ad.paused, result.media], [3, false, 0], "a different length (an ad before it): not touched");
});

test("Typed keys reach the focused field as text, Backspace deletes, other keys go to the page as key events", () => {
  const events = [];
  const input = { localName: "input", type: "search", value: "", selectionStart: 0, selectionEnd: 0,
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); this.selectionStart = this.selectionEnd = start + text.length; },
    dispatchEvent(e) { events.push(e.type + ":" + (e.key ?? e.inputType)); return true; } };
  const doc = { activeElement: input, body: input };
  class KeyboardEvent { constructor(type, init) { Object.assign(this, init, { type }); } }
  class InputEvent { constructor(type, init) { Object.assign(this, init, { type }); } }
  const child = childWith(doc, { KeyboardEvent, InputEvent });
  const win = child.contentWindow, result = { keys: 0 };
  child.type(win, ["h", "i", "x", "Backspace", "ArrowDown"].map(key => ({ key, code: "", keyCode: 0 })), result);
  assert.equal(input.value, "hi");
  assert.equal(result.keys, 5);
  assert.ok(events.includes("input:insertText") && events.includes("input:deleteContentBackward") && events.includes("keydown:ArrowDown"), events.join(" "));
});

test("A saved folder preview opens a child in its group and keeps the home tab unloaded", async () => {
  const start = source.indexOf("  function sameSection(");
  const code = source.slice(start, source.indexOf("  const MODIFIERS = event => (event.ctrlKey ? 2 : 0) | (event.metaKey ? 8 : 0);", start));
  const group = {}, tab = { group, isConnected: true, userContextId: 3, hasAttribute: k => k === "zzgf-page-tab",
    linkedBrowser: { currentURI: { scheme: "https", spec: "https://example.org/" } } };
  const added = [], gBrowser = { tabs: [tab], addTab(href, options) { added.push({ href, options }); return {}; } };
  let loads = 0;
  const ctx = vm.createContext({ URL, URLSearchParams, preview: { tab }, gBrowser, privateWindow: false, load: () => loads++,
    Services: { io: { newURI: spec => ({ scheme: "https", spec }) }, scriptSecurityManager: { createContentPrincipal: () => ({}) } },
    window: { Groupflow: { pageKey: url => url }, TabRouter: { selectOpenPage: async () => false } } });
  const follow = vm.runInContext(code + "\nfollow", ctx);
  const link = { href: "https://example.org/detail", noreferrer: true, blank: false };
  await follow(link, false);
  assert.equal(added.length, 1);
  assert.equal(added[0].options.tabGroup, group);
  assert.equal(added[0].options.userContextId, 3);
  assert.equal(gBrowser.selectedTab.openerTab, tab);
  assert.equal(loads, 0);
  tab.hasAttribute = () => false;
  await follow(link, false);
  assert.equal(loads, 1);
  tab.hasAttribute = k => k === "zzgf-page-tab";
  let switches = 0;
  ctx.Services.prefs = { getBoolPref: () => true };
  ctx.window.TabRouter.selectOpenPage = () => { switches++; return false; };
  await follow({ ...link, href: "https://example.org/?tab=images" }, false);
  await follow({ ...link, tabControl: true }, false);
  assert.equal(switches, 0);
  assert.equal(loads, 3);
  assert.equal(added.length, 1);
  await follow({ ...link, href: "https://example.org/?tab=images" }, true);
  assert.equal(added.length, 2);
});

test("Same-page anchors, links acting as buttons and downloads are controls, not links to follow", () => {
  const doc = { documentURI: "https://site.example/page" };
  const child = childWith(doc);
  const a = (href, attrs = {}) => ({ localName: "a", href, hasAttribute: n => n in attrs, getAttribute: n => n === "href" ? (attrs.raw ?? href) : attrs[n] ?? null });
  assert.equal(child.pageLink(doc, a("https://other.example/x")), "https://other.example/x");
  assert.equal(child.pageLink(doc, a("https://site.example/page#more", { raw: "#more" })), null, "#more");
  assert.equal(child.pageLink(doc, a("https://site.example/page#top")), null, "same page with a fragment");
  assert.equal(child.pageLink(doc, a("https://site.example/file.zip", { download: "" })), null, "download");
  assert.equal(child.pageLink(doc, a("https://site.example/x", { role: "button" })), null, "role=button");
  assert.equal(child.pageLink(doc, a("javascript:void(0)")), null);
  assert.equal(child.pageLink(doc, a("https://other.example/x", { target: "named" })), null);
  assert.equal(child.pageLink(doc, a("https://other.example/x"), "named"), null);
  assert.equal(child.pageLink(doc, a("https://other.example/x"), "_blank"), "https://other.example/x");
});

test("A press meant for a video never reaches something else that came with the reload", () => {
  const pressed = [];
  const body = { localName: "body" }, html = { localName: "html" };
  const player = { localName: "div", parentElement: body, contains: el => el === overlay || el === video };
  const video = el("video", "", [0, 0, 640, 360], { parentElement: player, contains: el => el === video });
  const overlay = { localName: "div", contains: () => false }, banner = { localName: "div", contains: () => false };
  body.parentElement = html;
  for (const [top, expect] of [[overlay, "overlay"], [banner, null]]) {
    pressed.length = 0;
    const doc = { body, documentElement: html, querySelector: () => video, getElementsByTagName: () => [video], elementFromPoint: () => top, notifyUserGestureActivation() {} };
    const child = childWith(doc);
    child.press = (win, at) => pressed.push(at === overlay ? "overlay" : at === banner ? "banner" : "other");
    const result = { clicked: false };
    child.click(child.contentWindow, doc, 1000, 500, { item: { kind: "media", tag: "video", path: "video", label: "", rect: [0, 0, 0.64, 0.72], loose: true }, rx: 0.5, ry: 0.5, button: 0 }, result);
    assert.deepEqual(pressed, expect ? [expect] : [], String(expect));
  }
});

function listEnv() {
  const fake = (name, ...attrs) => {
    const a = new Map(attrs.map(k => [k, ""])), events = [];
    return { name, isConnected: true, closing: false, events, get selected() { return a.has("selected"); },
      hasAttribute: k => a.has(k), setAttribute: (k, v) => a.set(k, v), removeAttribute: k => a.delete(k),
      toggleAttribute: (k, on) => { if (on) a.set(k, ""); else a.delete(k); }, closest: () => null,
      dispatchEvent(e) { events.push(e.detail.on ? "on" : "off"); }, state: () => [...a.keys()].sort().join(" ") };
  };
  const timers = [], shown = [], selections = [];
  const gBrowser = { _switcher: null, _selected: null,
    get selectedTab() { return this._selected; },
    set selectedTab(tab) { this._selected?.removeAttribute("selected"); tab.setAttribute("selected", "true"); this._selected = tab; selections.push(tab.name); } };
  const ctx = vm.createContext({ gBrowser, retired: false, encoding: new WeakMap(), saved: null, savedView: async () => ctx.saved,
    showView: (tab, view) => shown.push([tab.name, view]), endPreview: () => ctx.api.unmarkList(),
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  vm.runInContext(slice('  const VISUAL = "visuallyselected";', "  function previewHosts() {") +
    "\nthis.api = { markList, unmarkList, markAway, unpaint, rest, stopResting, resting: () => resting?.tab ?? null, marked: () => marked?.tab ?? null };", ctx);
  const fire = () => { const due = timers.splice(0); for (const t of due) t.fn?.(); };
  return { ctx, api: ctx.api, gBrowser, fake, timers, shown, selections, fire };
}

test("The tab shown takes the selected look in the list and the tab under the picture gives it up; ending puts both back", () => {
  const e = listEnv(), a = e.fake("a", "selected", "visuallyselected"), b = e.fake("b", "pending"), c = e.fake("c", "pending");
  e.gBrowser._selected = a;
  e.api.markList(b);
  assert.equal(b.state(), "pending visuallyselected zzpeek-previewing");
  assert.equal(a.state(), "selected zzpeek-away", "still selected, no longer painted as it");
  assert.deepEqual(b.events, ["on"], "Groupflow is told, so its folders scroll to the tab");
  e.api.markList(c);
  assert.equal(b.state(), "pending", "stepping on: the look moves");
  assert.equal(c.state(), "pending visuallyselected zzpeek-previewing");
  assert.equal(a.state(), "selected zzpeek-away");
  e.api.unmarkList();
  assert.equal(c.state(), "pending");
  assert.equal(a.state(), "selected visuallyselected", "Firefox's paint state is back on the selected tab");
  assert.deepEqual(c.events, ["on", "off"]);
  e.api.unmarkList();
  assert.deepEqual(c.events, ["on", "off"], "ending twice does nothing more");
});

test("A tab Firefox paints selected while a last view shows is unpainted, and painted again at the end if its page is the one showing", () => {
  const e = listEnv(), a = e.fake("a", "visuallyselected"), next = e.fake("next", "selected"), b = e.fake("b", "pending");
  e.gBrowser._selected = next; e.gBrowser._switcher = { visibleTab: a };
  e.api.markList(b);
  assert.equal(a.state(), "", "the page still showing gives the look up too");
  assert.equal(next.state(), "selected zzpeek-away");
  e.gBrowser._switcher = { visibleTab: next };
  next.setAttribute("visuallyselected", ""); e.api.unpaint(next);
  assert.equal(next.state(), "selected zzpeek-away", "only the tab shown looks selected");
  e.api.unmarkList();
  assert.equal(next.state(), "selected visuallyselected");
  assert.equal(a.state(), "", "a tab no longer showing does not get the look back");
  assert.equal(b.state(), "pending");
});

test("The tab shown keeps the look when it becomes the selected one; one it already had is left as found", () => {
  const e = listEnv(), a = e.fake("a", "selected", "visuallyselected"), b = e.fake("b", "pending");
  e.gBrowser._selected = a; e.gBrowser._switcher = { visibleTab: a };
  e.api.markList(b);
  e.gBrowser.selectedTab = b;
  e.api.markAway();
  assert.equal(a.state(), "", "the old tab is simply not selected now");
  e.api.unmarkList();
  assert.equal(b.state(), "pending selected visuallyselected", "no flash back to the old tab while the page paints");
  assert.equal(a.state(), "");
  const pin = e.fake("pin", "pending", "visuallyselected");
  e.api.markList(pin); e.api.unmarkList();
  assert.equal(pin.state(), "pending visuallyselected");
});

test("A tab with no last view loads once the stepping rests on it; passing over it loads nothing", async () => {
  const e = listEnv(), a = e.fake("a", "selected", "visuallyselected"), b = e.fake("b", "pending"), c = e.fake("c", "pending");
  e.gBrowser._selected = a;
  e.api.rest(b);
  assert.equal(e.api.resting(), b);
  assert.equal(b.state(), "pending visuallyselected zzpeek-previewing", "the list shows where you are at once");
  assert.equal(e.timers.at(-1).ms, 220);
  e.api.rest(c);
  e.fire(); await flush();
  assert.deepEqual(e.selections, ["c"], "only the tab rested on is loaded");
  assert.equal(e.api.resting(), null);
  assert.deepEqual(e.shown, []);
});

test("A picture on its way is waited for and shown instead of loading the tab", async () => {
  const e = listEnv(), a = e.fake("a", "selected", "visuallyselected"), b = e.fake("b", "pending"), view = { blob: {} };
  e.gBrowser._selected = a;
  let made; e.ctx.encoding.set(b, new Promise(resolve => { made = resolve; }));
  e.api.rest(b);
  e.fire(); await flush();
  assert.deepEqual(e.selections, [], "the wait outlasts the rest: a tab just unloaded is not loaded again");
  made(view); await flush();
  assert.deepEqual(e.shown, [["b", view]]);
  assert.equal(e.api.resting(), null);
  const c = e.fake("c", "pending");
  e.ctx.saved = view;
  e.api.rest(c); await flush();
  assert.deepEqual(e.shown.at(-1), ["c", view]);
  assert.deepEqual(e.selections, []);
});

test("Stepping away ends the wait: nothing loads afterwards", async () => {
  const e = listEnv(), a = e.fake("a", "selected", "visuallyselected"), b = e.fake("b", "pending");
  e.gBrowser._selected = a;
  e.api.rest(b);
  e.api.stopResting(); e.api.unmarkList();
  e.fire(); await flush();
  assert.deepEqual(e.selections, []);
  assert.equal(a.state(), "selected visuallyselected");
});

test("A page says when it has drawn, however long the rest of its load takes", async () => {
  let ready, frames = 0;
  const doc = { readyState: "loading", addEventListener: (type, fn) => { if (type === "DOMContentLoaded") ready = fn; } };
  const ctx = vm.createContext({ JSWindowActorChild: class {}, Promise });
  vm.runInContext(childSource.replace("const setTimeout = (fn) => Promise.resolve().then(fn);", "const setTimeout = () => {};") + "\nthis.Child = ZzPeekPageChild;", ctx);
  const child = new ctx.Child();
  Object.defineProperty(child, "document", { value: doc });
  Object.defineProperty(child, "contentWindow", { value: { requestAnimationFrame: fn => { frames++; fn(); } } });
  let answer = null;
  child.painted().then(a => { answer = a; });
  await flush();
  assert.equal(frames, 0, "not before the page has its content");
  doc.readyState = "interactive"; ready(); await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), { painted: true });
  assert.equal(frames, 2, "two frames on");
});

test("With the picture already gone, a press made on the page itself stands: the one given to the picture is not done again", async () => {
  const pressed = [];
  const doc = { hasBeenUserGestureActivated: true, activeElement: null };
  const child = childWith(doc);
  child.click = () => pressed.push("click"); child.type = (win, keys) => pressed.push("keys:" + keys.length);
  const click = { item: { kind: "control" } }, keys = [{ key: "a" }];
  const stale = await child.replay({ click, keys, guard: true });
  assert.deepEqual(pressed, []);
  assert.equal(stale.stale, true);
  await child.replay({ click, keys });
  assert.deepEqual(pressed, ["click", "keys:1"], "under the picture nothing else could have pressed: done as before");
});

test("Glassflow and Groupflow paint the tab shown as selected and the tab under the picture as not", async () => {
  const css = name => readFile(new URL(`../${name}/userChrome.css`, import.meta.url), "utf8");
  const [glass, group, peek] = await Promise.all(["glassflow", "groupflow", "peekflow"].map(css));
  for (const [name, text] of [["glassflow", glass], ["groupflow", group]]) {
    assert.equal(text.includes(":is([selected], [visuallyselected])"), false, `${name}: the selected tab under a picture is not the current one`);
    assert.equal(text.includes(":not([selected], [visuallyselected]"), false, name);
  }
  assert.ok(glass.includes(":is(:is([selected]:not(:where([zzpeek-away])), [visuallyselected]):not([pending]), [multiselected], :where([zzpeek-previewing]))"));
  assert.ok(glass.includes(":not([selected]:not(:where([zzpeek-away])), [visuallyselected], [multiselected]):hover"));
  assert.equal(/\.tabbrowser-tab\[pending\](?:\[zen-essential\])?:where\(:not\(\[multiselected\]\)\)/.test(glass), false);
  assert.equal(/\[pending\]\[pinned\]:not\(\[zen-essential\], \[multiselected\]\)(?!:where\(:not\(\[zzpeek-previewing\]\)\))/.test(glass), false);
  assert.match(group, /\.tabbrowser-tab:not\(\[split-view\]\):is\(\[selected\]:not\(:where\(\[zzpeek-away\]\)\), \[visuallyselected\]\),[^{]+\{\s*position: sticky !important;/);
  assert.equal(/outline/.test(peek.slice(peek.indexOf("The tab whose last view shows"))), false, "no second marker beside the selected look");
});

const pinnedWithIntegration = () => ({ selected: true, pinned: true, linkedBrowser: {},
  hasAttribute: a => a === "zen-essential" || a === "zen-integrations-pill" });

test("a preview Zen suppresses for an integration tab leaves nothing behind and the next preview works", async () => {
  const e = environment(), w = e.add();
  const integration = pinnedWithIntegration();
  w.tabPanel.activate(integration);
  assert.doesNotThrow(() => w.panel.fire("popuphidden"));
  w.pending.shift().resolve(true);
  await flush();
  const ordinary = { selected: false, linkedBrowser: {}, hasAttribute: a => a === "pending" };
  w.tabPanel.activate(ordinary);
  w.panel.fire("TabPreviewUpdated");
  assert.equal(w.box.firstChild?.className === "zzpeek-shot" && w.box.firstChild.tag === "canvas", false,
    "the integration tab's picture is not shown on another tab's preview");
  e.set("zzpeek.show", false);
  assert.equal(w.box.firstChild, null, "turning Peekflow off clears everything it added");
});

test("forgetting a site drops that site's saved pictures only, on the topic Firefox sends", () => {
  const e = environment(), w = e.add();
  const site = (host, viewId) => ({ viewId, hasAttribute: () => true, linkedBrowser: { currentURI: { host } } });
  w.gBrowser.tabs.push(site("www.example.org", "11111111-1111-1111-1111-111111111111"),
    site("other.test", "22222222-2222-2222-2222-222222222222"));
  e.topics.get("browser:purge-session-history-for-domain")
    .observe(null, "browser:purge-session-history-for-domain", "example.org");
  assert.deepEqual(e.removed.map(path => path.split("/").pop()), [".webp", ".jpg", ".json"].map(ext => "11111111-1111-1111-1111-111111111111" + ext));
});

test("saved pictures are cleared at start only when shutdown clearing covers browsing history", () => {
  const cleared = history => {
    const e = environment({ "privacy.sanitize.sanitizeOnShutdown": true,
      "privacy.clearOnShutdown_v2.browsingHistoryAndDownloads": history,
      "privacy.clearOnShutdown_v2.historyFormDataAndDownloads": true });
    e.add();
    return e.removed.includes("/profile/zz-peekflow-views");
  };
  assert.equal(cleared(true), true);
  assert.equal(cleared(false), false);
});
