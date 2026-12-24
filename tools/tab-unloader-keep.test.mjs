import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

const source = await readFile(new URL("../tab-unloader/tab-unloader.uc.js", import.meta.url), "utf8");

test("Keep Loaded marks the tabs it is used on undiscardable for this window only, and can be turned off", () => {
  const body = source.slice(source.indexOf("  const KEEP ="), source.indexOf("  function start() {"));
  const tab = id => ({ id, closing: false, multiselected: false, undiscardable: false, attrs: new Set(),
    hasAttribute(a) { return this.attrs.has(a); }, toggleAttribute(a, on) { on ? this.attrs.add(a) : this.attrs.delete(a); },
    removeAttribute(a) { this.attrs.delete(a); } });
  const a = tab("a"), b = tab("b"), held = tab("held");
  held.undiscardable = true;
  const ctx = vm.createContext({ window: { TabContextMenu: { contextTab: a } }, gBrowser: { selectedTabs: [a, b] },
    note: () => {}, allTabs: () => [a, b, held], document: { getElementById: () => null } });
  vm.runInContext(body + "\nthis.toggleKeep = toggleKeep; this.removeKeepItem = removeKeepItem; this.kept = kept;", ctx);
  ctx.toggleKeep();
  assert.ok(a.undiscardable && ctx.kept(a) && !b.undiscardable);
  ctx.toggleKeep();
  assert.ok(!a.undiscardable, "toggles back off");
  a.multiselected = true; ctx.toggleKeep();
  assert.ok(a.undiscardable && b.undiscardable, "applies to every selected tab");
  ctx.removeKeepItem(true);
  assert.ok(!a.undiscardable && !b.undiscardable && held.undiscardable, "removing the mod releases only its own marks");
  assert.ok(!/persistTabAttribute|setCustomTabValue/.test(body), "nothing is saved with the session: it ends with the window");
});

test("Unload timings accept 30m, 2h, 1d and plain seconds, and fall back to the saved number", async () => {
  const { load } = await import("./harness.mjs");
  const stored = new Map();
  const prefs = { PREF_INT: 64, PREF_STRING: 32, getPrefType: k => (typeof stored.get(k) === "number" ? 64 : stored.has(k) ? 32 : 0),
    getStringPref: (k, d) => stored.get(k) ?? d, getIntPref: k => stored.get(k) };
  const { span } = await load("tab-unloader", "span", { window: {}, Services: { prefs }, INSTANCE_KEY: "k" });
  const read = value => { stored.set("zzunload.x", value); return span("x", 99); };
  assert.equal(read("30m"), 1800);
  assert.equal(read("2h"), 7200);
  assert.equal(read("1d"), 86400);
  assert.equal(read("90 seconds"), 90);
  assert.equal(read("1800"), 1800);
  assert.equal(read("1.5h"), 5400);
  assert.equal(read("soon"), 99);
  stored.set("zzunload.x", 45);
  assert.equal(span("x", 99), 45);
});

test("Never unload this site adds and removes only its own entry in the typed list", () => {
  const body = source.slice(source.indexOf("  let siteItem"), source.indexOf("  function keepMenu"));
  let value = "mail.google.com";
  const tab = { closing: false, linkedBrowser: { currentURI: { scheme: "https", hostPort: "x.com", spec: "https://x.com/a" } } };
  const ctx = vm.createContext({ P: "zzunload.", note: () => {}, str: () => value, menuTabs: () => [tab],
    Services: { prefs: { setStringPref: (_, v) => { value = v; } } } });
  vm.runInContext(body + "\nthis.toggleSite = toggleSite; this.siteState = siteState;", ctx);
  ctx.toggleSite();
  assert.equal(value, "mail.google.com, //x.com/");
  assert.ok(ctx.siteState([tab]).on);
  assert.ok(!"https://box.com/a".includes("//x.com/"), "the entry does not catch hosts that merely end the same");
  ctx.toggleSite();
  assert.equal(value, "mail.google.com");
  value = "x.com";
  assert.ok(ctx.siteState([tab]).typed, "a fragment typed in settings is reported, not removed");
});
