import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

const router = await readFile(new URL("../tab-router/tab-router.uc.js", import.meta.url), "utf8");
const groupflow = await readFile(new URL("../groupflow/groupflow.uc.js", import.meta.url), "utf8");
const groupCss = await readFile(new URL("../groupflow/userChrome.css", import.meta.url), "utf8");
const slice = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

// ---- Tab Router: Zen's new-tab address bar ---------------------------------------
function newTabEnv({ overridden = true, on = true, field = true } = {}) {
  const calls = [];
  // Firefox's AboutNewTab: a getter over a private field.
  const page = { get newTabURLOverridden() { return field ? this._newTabURLOverridden : overridden; } };
  if (field) page._newTabURLOverridden = overridden;
  const native = function (...args) {
    calls.push({ args, sawOverride: page.newTabURLOverridden, self: this });
    if (args[0] === "throw") throw new Error("boom");
    // Zen 1.25b: the address bar opens only when nothing replaced the new-tab page.
    return !page.newTabURLOverridden;
  };
  const manager = { handleNewTab: native };
  const ctx = vm.createContext({ window: { gZenUIManager: manager, AboutNewTab: page }, bool: (name, fallback) => (name === "newtab-urlbar" ? on : fallback) });
  vm.runInContext(slice(router, "  const uiManager = window.gZenUIManager", "  function copyWhile(fn) {") + "\nthis.handleNewTab = handleNewTab;", ctx);
  return { calls, page, manager, run: (...args) => ctx.handleNewTab.apply(manager, args) };
}

test("A new tab opens Zen's address bar although an extension replaced the new-tab page, and the page stays replaced", () => {
  const e = newTabEnv();
  assert.equal(e.run(false, false, "tab"), true, "Zen opens its bar (a middle-click on the sidebar, Ctrl+T)");
  assert.equal(e.calls[0].sawOverride, false, "Zen is asked with the replacement out of sight");
  assert.deepEqual(JSON.parse(JSON.stringify(e.calls[0].args)), [false, false, "tab"], "the same question");
  assert.equal(e.calls[0].self, e.manager);
  assert.equal(e.page.newTabURLOverridden, true, "and it is back in place afterwards");
  assert.throws(() => e.run("throw"), /boom/);
  assert.equal(e.page.newTabURLOverridden, true, "also when Zen throws");
});

test("Nothing is touched with the setting off, with no replacement, or where Firefox keeps the fact elsewhere", () => {
  const off = newTabEnv({ on: false });
  assert.equal(off.run(false, false, "tab"), false, "Zen 1.25b's own answer: the extension's page");
  assert.equal(off.calls[0].sawOverride, true);
  const plain = newTabEnv({ overridden: false });
  assert.equal(plain.run(false, false, "tab"), true);
  assert.equal(plain.page._newTabURLOverridden, false);
  const moved = newTabEnv({ field: false });
  assert.equal(moved.run(false, false, "tab"), false, "no field to set aside: Zen is asked as it is");
  assert.equal("_newTabURLOverridden" in moved.page, false, "and none is invented");
});

test("Tab Router puts its new-tab handler on Zen's manager and takes it off again", () => {
  assert.match(router, /if \(typeof nativeHandleNewTab === "function" && Services\.vc\.compare\(Services\.appinfo\.platformVersion, "162\.0a1"\) < 0\)\s*uiManager\.handleNewTab = handleNewTab;/);
  assert.match(router, /if \(uiManager\?\.handleNewTab === handleNewTab\) \{\s*delete uiManager\.handleNewTab;/);
});

// ---- Groupflow: a folder's name and the marks after it ---------------------------
function headerEnv(rows, { glow = true, collapsed = false } = {}) {
  const el = () => {
    const kids = [], style = new Map();
    return { children: kids, dataset: {}, hidden: false, textContent: "", title: "", parent: null,
      style: { getPropertyValue: k => style.get(k) ?? "", setProperty: (k, v) => style.set(k, String(v)), removeProperty: k => style.delete(k) },
      addEventListener() {}, appendChild(child) { kids.push(child); child.parent = this; },
      remove() { const list = this.parent?.children; if (list) list.splice(list.indexOf(this), 1); },
      // As wide as its counts: 14px a figure, hidden halves take none.
      getBoundingClientRect() { return { width: kids.filter(k => !k.hidden).reduce((w, k) => w + 10 + k.textContent.length * 7, 0) }; } };
  };
  const header = el();
  header.matches = () => true;
  header.querySelector = () => header.children.find(c => c.className === "zzgf-out") ?? null;
  const box = { isConnected: true, hasAttribute: () => glow, parentElement: { collapsed, querySelector: () => header },
    getBoundingClientRect: () => ({ top: 100, bottom: 300 }) };
  const row = (top, held = false) => ({ getBoundingClientRect: () => ({ top, bottom: top + 40, height: 40 }), matches: () => held, querySelector: () => null });
  const ctx = vm.createContext({ document: { createElementNS: el }, HTML: "", CURRENT: "current", pageFolder() {}, Math,
    boxRows: () => rows.map(r => (Array.isArray(r) ? row(...r) : row(r))) });
  vm.runInContext(slice(groupflow, "  function markOut(box) {", "  function canScroll(box, dir) {") + "\nthis.markOut = markOut;", ctx);
  return { header, box, run: () => ctx.markOut(box), room: () => header.style.getPropertyValue("--zzgf-out-room"), chip: () => header.querySelector() };
}

test("The folder's name is told how much room the out-of-view chip takes, and gets it back when the chip goes", () => {
  const some = headerEnv([20, 60, 140, 180, 320, 360, 400]);
  some.run();
  assert.deepEqual(some.chip().children.map(b => b.hidden ? "" : b.textContent), ["↑2", "↓3"]);
  assert.equal(some.room(), "54px", "both halves and a gap");
  const below = headerEnv([140, 180, 320]);
  below.run();
  assert.equal(below.room(), "30px", "one half is narrower");
  const none = headerEnv([140, 180, [20, true]]);
  none.header.appendChild(Object.assign({ className: "zzgf-out", children: [], remove() { none.header.children.length = 0; } }));
  none.header.style.setProperty("--zzgf-out-room", "30px");
  none.run();
  assert.equal(none.chip(), null, "every row in view (the held one counts as in view): no chip");
  assert.equal(none.room(), "", "and the name has its full width again");
  const folded = headerEnv([20, 320], { collapsed: true });
  folded.header.style.setProperty("--zzgf-out-room", "30px");
  folded.run();
  assert.equal(folded.room(), "");
});

test("A folder's name ends before the dot, the chip and the count badge instead of running under them", () => {
  // The dot's room outweighs the header's own "no padding" rule (it lost to it:
  // the dot sat on the name's last letter).
  const weight = selector => {
    const plain = selector.replace(/:is\(#navigator-toolbox, \.zen-library-space-tabs\)/, "#navigator-toolbox").replace(/:is\(tab-group:not\(\[split-view-group\]\), zen-folder\)/, "tab-group:not([split-view-group])");
    return [(plain.match(/#[\w-]+/g) || []).length, (plain.match(/\.[\w-]+|\[[^\]]+\]|:root|:has|:hover/g) || []).length];
  };
  const noPadding = ':root[zzgf-standalone] :is(#navigator-toolbox, .zen-library-space-tabs) tab-group:not([split-view-group]) > .tab-group-label-container > .tab-group-label';
  const dotRoom = ':root:root #navigator-toolbox :is(tab-group:not([split-view-group]), zen-folder)[zzgf-has-unseen] > .tab-group-label-container > .tab-group-label.tab-group-label';
  assert.ok(groupCss.includes(noPadding + " {") && groupCss.includes(dotRoom + " {\n    padding-inline-end: 13px !important;"));
  assert.ok(weight(dotRoom)[1] > weight(noPadding)[1], `${weight(dotRoom)} over ${weight(noPadding)}`);
  // The chip: the name stops short of it; the count badge sits beside it.
  assert.match(groupCss, /\.tab-group-label-container\.tab-group-label-container:has\(> \.zzgf-out\) > \.tab-group-label \{\s*max-width: calc\(100% - var\(--zzgf-out-room, 34px\)\) !important;/);
  assert.match(groupCss, /:has\(> \.zzgf-out\) > \.zzgf-count \{\s*inset-inline-end: calc\(8px \+ var\(--zzgf-out-room, 34px\)\);/);
  // The count badge, while it shows: solid, and the name stops short of it too.
  assert.match(groupCss, /background: color-mix\(in srgb, currentColor 14%, Canvas\);/);
  assert.match(groupCss, /:has\(> \.zzgf-count:hover\) > \.tab-group-label \{\s*max-width: calc\(100% - var\(--zzgf-out-room, 0px\) - \(var\(--zzgf-count-len, 4\) \* 6\.5px \+ 18px\)\) !important;/);
  assert.match(groupflow, /header\.style\.setProperty\("--zzgf-count-len", figures\.length\);/);
});
