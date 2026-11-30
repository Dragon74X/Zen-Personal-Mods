// Groupflow's folder order, unseen marks and wheel switching, run on the
// production source with tab, folder and window fakes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

const source = await readFile(new URL("../groupflow/groupflow.uc.js", import.meta.url), "utf8");
const body = source.slice(source.indexOf("  const UNSEEN_VALUE ="), source.indexOf("  function startCollapsedVisibility() {"));

function setup({ order = 1 } = {}) {
  const prefs = new Map([["zzgroup.folder-order", order], ["zzgroup.links-under-source", true], ["zzgroup.wheel-switch-key", 1]]);
  const values = new Map(), timers = [], listeners = {}, selectHandlers = [], library = { isLibraryOpen: false };
  class Box {
    constructor(group) { this.kids = []; this.group = group; }
    get children() { return this.kids; }
    insertBefore(el, ref) {
      this.kids = this.kids.filter(k => k !== el);
      const at = ref ? this.kids.indexOf(ref) : -1;
      this.kids.splice(at < 0 ? this.kids.length : at, 0, el);
      el.group = this.group;
    }
  }
  const attrs = el => ({
    hasAttribute(n) { return el.a.has(n); }, setAttribute(n) { el.a.add(n); }, removeAttribute(n) { el.a.delete(n); },
    toggleAttribute(n, on = !el.a.has(n)) { if (on) el.a.add(n); else el.a.delete(n); return on; },
    getAttribute() { return null; }, closest: () => null, get isConnected() { return true; },
  });
  const group = { tagName: "tab-group", isConnected: true, isZenFolder: false, a: new Set(), label: "G" };
  Object.assign(group, attrs(group), { groupContainer: new Box(group) });
  const tab = (name, { loaded = true } = {}) => {
    const t = { localName: "tab", name, id: "id-" + name, a: new Set(loaded ? [] : ["pending"]), linkedPanel: loaded ? "panel" : null,
      selected: false, closing: false, pinned: false, label: name, linkedBrowser: { currentURI: { spec: "https://" + name + ".example/" } } };
    Object.assign(t, attrs(t));
    Object.defineProperty(t, "nextElementSibling", { get() { const k = t.group.groupContainer.kids; return k[k.indexOf(t) + 1] ?? null; } });
    group.groupContainer.insertBefore(t, null);
    return t;
  };
  const gBrowser = {
    tabs: [], selectedTab: null, isTab: el => el?.localName === "tab", visibleTabs: [],
    zenHandleTabMove: (el, fn) => fn(),
    tabContainer: { addEventListener: (type, fn) => type === "TabSelect" && selectHandlers.push(fn), removeEventListener() {} },
  };
  let observer = null;
  const win = { addEventListener: (type, fn) => (listeners[type] ??= []).push(fn), removeEventListener() {} };
  gBrowser.tabContainer.ariaFocusableItems = null;
  const ctx = vm.createContext({
    window: win, gBrowser, document: { querySelectorAll: () => [] }, gNavToolbox: { addEventListener() {}, removeEventListener() {}, contains: () => true },
    Services: { wm: { getEnumerator: () => [win], getMostRecentWindow: () => win },
      prefs: { addObserver() {}, removeObserver() {} }, eTLD: { getBaseDomainFromHost: h => h } },
    SessionStore: { getCustomTabValue: (t, k) => values.get(t.name + k), setCustomTabValue: (t, k, v) => values.set(t.name + k, v),
      deleteCustomTabValue: (t, k) => values.delete(t.name + k) },
    MutationObserver: class { constructor(fn) { observer = fn; } observe() {} disconnect() {} },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {}, URL, Date,
    PREFIX: "zzgroup.", bool: (k, d) => prefs.get("zzgroup." + k) ?? d, num: (k, d) => prefs.get("zzgroup." + k) ?? d,
    isCopy: () => false, plainGroups: () => [group], fitSoon() {}, console, customElements: { get: () => library },
  });
  vm.runInContext(body + "\nthis.startTabOrder = startTabOrder;", ctx);
  const run = () => { while (timers.length) timers.shift()(); };
  run.step = () => { for (const fn of timers.splice(0)) fn(); };
  const names = () => group.groupContainer.kids.map(t => t.name).join(" ");
  const fire = (type, target, detail) => { for (const fn of listeners[type] ?? []) fn({ type, target, detail }); };
  const select = t => { for (const x of gBrowser.tabs) x.selected = x === t; gBrowser.selectedTab = t; for (const fn of selectHandlers) fn({ target: t }); };
  const unload = t => { t.a.add("pending"); t.linkedPanel = null; observer([{ target: t }]); };
  const load = t => { t.a.delete("pending"); t.linkedPanel = "panel"; observer([{ target: t }]); };
  const handlersOf = type => listeners[type] ?? [];
  return { ctx, tab, gBrowser, group, run, names, fire, select, unload, load, values, prefs, library, handlersOf };
}

test("Open tabs first: loaded tabs stay together at the top; loading joins their bottom, unloading goes just under them", () => {
  const s = setup();
  const [a, b, c, d] = ["a", "b", "c", "d"].map(n => s.tab(n));
  s.gBrowser.tabs = [a, b, c, d];
  s.ctx.startTabOrder(); s.run();
  assert.equal(s.names(), "a b c d");
  s.unload(a); s.run();
  assert.equal(s.names(), "b c d a", "an unloaded tab goes just under the open ones");
  s.unload(c); s.run();
  assert.equal(s.names(), "b d c a", "the most recently unloaded comes first among them");
  s.load(a); s.run();
  assert.equal(s.names(), "b d a c", "a tab that loads joins the bottom of the open ones");
});

test("A link switching to an open tab in the same folder puts it under the tab the link was in, and the order leaves it there", () => {
  const s = setup();
  const [links, a, b] = [s.tab("links"), s.tab("a"), s.tab("b", { loaded: false })];
  s.gBrowser.tabs = [links, a, b];
  s.ctx.startTabOrder(); s.run();
  s.fire("ZzRouterSwitchedTo", b, { from: links });
  assert.equal(s.names(), "links b a");
  s.load(b); s.run();
  assert.equal(s.names(), "links b a", "loading it does not pull it from under its source");
  s.prefs.set("zzgroup.links-under-source", false);
  s.fire("ZzRouterSwitchedTo", a, { from: b });
  assert.equal(s.names(), "links b a", "off: nothing moves");
});

test("Tabs you pick go to the top: a press on the tab then its selection; a selection by other means stays", () => {
  const s = setup({ order: 2 });
  const [a, b, c] = ["a", "b", "c"].map(n => s.tab(n));
  s.gBrowser.tabs = [a, b, c];
  const order = s.ctx.startTabOrder(); s.run();
  s.select(c); s.run();
  assert.equal(s.names(), "a b c", "keyboard or script selection: no move");
  // The press handler is the toolbox's mousedown; call it through the module's listener list.
  const press = [];
  s.ctx.gNavToolbox.addEventListener = (type, fn) => press.push(fn);
  order.cleanup();
  s.ctx.startTabOrder(); s.run();
  press[0]({ button: 0, target: { closest: () => b } });
  s.select(b); s.run();
  assert.equal(s.names(), "b a c");
});

test("Tabs opened in the background are marked until selected, the mark kept as a session value", () => {
  const s = setup();
  const [a, b] = [s.tab("a"), s.tab("b")];
  s.gBrowser.tabs = [a, b];
  s.ctx.startTabOrder(); s.run();
  s.fire("TabOpen", b); s.run();
  assert.ok(b.hasAttribute("zzgf-unseen"));
  assert.equal(s.values.get("bzzgfUnseen"), "1");
  s.select(b); s.run();
  assert.ok(!b.hasAttribute("zzgf-unseen"));
  assert.equal(s.values.has("bzzgfUnseen"), false);
  a.selected = true; s.fire("TabOpen", a); s.run();
  assert.ok(!a.hasAttribute("zzgf-unseen"), "a tab opened in front is not marked");
});

test("A folder holding an unseen tab, and the folders around it, carry the dot attribute until the tab is seen or leaves", () => {
  const s = setup();
  const [a, b] = [s.tab("a"), s.tab("b")];
  s.gBrowser.tabs = [a, b];
  const outer = { a: new Set() };
  Object.assign(outer, { hasAttribute: n => outer.a.has(n), setAttribute: n => outer.a.add(n), removeAttribute: n => outer.a.delete(n), parentElement: { closest: () => null } });
  s.group.parentElement = { closest: () => outer };
  for (const t of [a, b]) t.closest = () => s.group;
  s.ctx.document.querySelectorAll = sel => sel === "[zzgf-has-unseen]" ? [s.group, outer].filter(g => g.a.has("zzgf-has-unseen"))
    : sel.includes("[zzgf-unseen]") ? s.gBrowser.tabs.filter(t => t.a.has("zzgf-unseen")) : [];
  const lit = () => [s.group.a.has("zzgf-has-unseen"), outer.a.has("zzgf-has-unseen")];
  s.ctx.startTabOrder(); s.run();
  assert.deepEqual(lit(), [false, false]);
  s.fire("TabOpen", b); s.run();
  assert.deepEqual(lit(), [true, true], "the folder and the folder around it");
  b.closest = () => null; s.fire("TabUngrouped", b); s.run();
  assert.deepEqual(lit(), [false, false], "moved out of the folder");
  b.closest = () => s.group; s.fire("TabMove", b); s.run();
  assert.deepEqual(lit(), [true, true], "moved back in");
  s.select(b); s.run();
  assert.deepEqual(lit(), [false, false], "seen");
});

test("By site and by title keep a folder sorted", () => {
  const s = setup({ order: 5 });
  const [c, a, b] = ["c", "a", "b"].map(n => s.tab(n));
  s.gBrowser.tabs = [c, a, b];
  s.ctx.startTabOrder(); s.run();
  assert.equal(s.names(), "a b c");
});

test("A tab coming back (restored session, reopened tab) keeps only the mark it was saved with", () => {
  const s = setup();
  const [a, b] = [s.tab("a"), s.tab("b")];
  s.gBrowser.tabs = [a, b];
  s.ctx.startTabOrder(); s.run();
  s.values.set("bzzgfUnseen", "1");
  s.fire("TabOpen", a); s.fire("SSTabRestoring", a);
  s.fire("TabOpen", b); s.fire("SSTabRestoring", b);
  s.run();
  assert.ok(!a.hasAttribute("zzgf-unseen"), "opened before, never marked: not new");
  assert.ok(b.hasAttribute("zzgf-unseen"), "saved unseen: still unseen");
});

test("Nothing moves while Zen's Library is open (it mirrors the tabs); the folder settles once it closes", () => {
  const s = setup();
  const [a, b, c] = ["a", "b", "c"].map(n => s.tab(n));
  s.gBrowser.tabs = [a, b, c];
  s.ctx.startTabOrder(); s.run();
  s.library.isLibraryOpen = true;
  s.unload(a);
  // Run what is due now; the retry stays queued while the Library is open.
  for (let i = 0; i < 5; i++) s.run.step();
  assert.equal(s.names(), "a b c");
  s.library.isLibraryOpen = false;
  s.run();
  assert.equal(s.names(), "b c a");
});

test("Holding Shift, the wheel over the tabs steps through them; Peekflow shows an unloaded one by its last view instead of loading it", () => {
  const s = setup({ order: 0 });
  const [a, b, c] = [s.tab("a"), s.tab("b", { loaded: false }), s.tab("c")];
  s.gBrowser.tabs = [a, b, c];
  s.gBrowser.tabContainer.ariaFocusableItems = [a, b, c];
  s.select(a);
  s.ctx.startTabOrder(); s.run();
  let previewed = null, ended = 0;
  s.ctx.window.Peekflow = { previewSwitch: t => (t.hasAttribute("pending") ? (previewed = t, true) : false),
    previewing: () => previewed, endPreview: () => { previewed = null; ended++; } };
  const inList = { nodeType: 1, closest: sel => (sel.includes("#tabbrowser-tabs") ? {} : null) };
  const wheel = (dy, extra = {}) => {
    const e = { shiftKey: true, altKey: false, ctrlKey: false, metaKey: false, deltaY: dy, deltaX: 0, deltaMode: 1, DOM_DELTA_PIXEL: 0,
      originalTarget: inList, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...extra };
    for (const fn of s.handlersOf("wheel")) fn(e);
    return e;
  };
  assert.ok(wheel(3).prevented);
  assert.equal(previewed, b, "the unloaded tab is shown, not selected");
  assert.equal(s.gBrowser.selectedTab, a);
  wheel(3);
  assert.equal(s.gBrowser.selectedTab, c, "a loaded tab is simply selected; the step started from the tab shown");
  previewed = null; s.select(c);
  wheel(-3);
  assert.equal(previewed, b);
  wheel(3);
  assert.equal(ended, 1, "stepping back onto the current tab ends the preview");
  assert.equal(wheel(3, { shiftKey: false }).prevented, false, "without the key the wheel scrolls");
});
