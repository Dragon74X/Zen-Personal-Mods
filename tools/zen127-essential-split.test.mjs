// Zen 1.27b lets a split view join Essentials: its tabs carry zen-essential="true"
// and split-view, and sit in <tab-group zen-essential split-view-group>. These
// tests run the production skip decisions of Tab Unloader, Tab Router and
// Groupflow against that shape. Iconflow reads only tab attributes (no group
// check), so it needs no skip decision. Fakes only: they do not prove how
// Zen 1.27b lays the group out; the native smoke runs do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL(`../${name}/${name}.uc.js`, import.meta.url), "utf8");
const slice = (source, from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `production source still has ${from} … ${to}`);
  return source.slice(a, b);
};

function fakeTab(attrs = {}, { group = null, pinned = false } = {}) {
  const map = new Map(Object.entries(attrs));
  return { isConnected: true, closing: false, selected: false, pinned, group, lastAccessed: 1,
    linkedBrowser: {}, hasAttribute: a => map.has(a), getAttribute: a => map.get(a) ?? null };
}
function splitEssentialGroup() {
  const group = { hasAttribute: a => a === "split-view-group" || a === "zen-essential", tagName: "tab-group", isZenFolder: false };
  const a = fakeTab({ "zen-essential": "true", "split-view": "true" }, { group, pinned: true });
  const b = fakeTab({ "zen-essential": "true", "split-view": "true" }, { group, pinned: true });
  group.tabs = [a, b];
  return { group, a, b };
}

test("Tab Unloader keeps a split view in Essentials loaded under every exclusion that covers it", async () => {
  const source = await read("tab-unloader");
  const body = slice(source, "  function whyKeep(", "\n  }\n") + "\n  }";
  const ctx = vm.createContext({ isWorkspaceAnchor: () => false, workspaceKeepsAnother: () => false, urlExcluded: () => false,
    formExempt: () => true, hasFormData: () => false });
  vm.runInContext(body + "\nthis.whyKeep = whyKeep;", ctx);
  const { a } = splitEssentialGroup();
  const cfg = over => ({ idleSec: 5, anchor: false, audio: false, attention: false, sharing: false, pip: false,
    essentials: true, pinned: true, glance: false, split: true, forms: false, ...over });
  const now = 1e7;
  assert.equal(ctx.whyKeep(a, now, cfg()), "essential");
  assert.equal(ctx.whyKeep(a, now, cfg({ essentials: false })), "pinned");
  assert.equal(ctx.whyKeep(a, now, cfg({ essentials: false, pinned: false })), "split view");
  assert.equal(ctx.whyKeep(a, now, cfg({ essentials: false, pinned: false, split: false })), null,
    "only when the user turns off all three exclusions may it unload");
});

test("Tab Router never routes or groups a split view in Essentials", async () => {
  const source = await read("tab-router");
  const body = slice(source, "  function skip(tab, precomputedParts) {", "\n  }\n");
  const ctx = vm.createContext({ nativeManaged: () => false, placementLocked: () => false, heldElsewhere: () => false,
    bool: () => true, deferredContainers: new Set() });
  vm.runInContext(body + "\n  }\nthis.skip = skip;", ctx);
  const { a, b } = splitEssentialGroup();
  assert.equal(ctx.skip(a), "split view");
  assert.equal(ctx.skip(b), "split view");
});

test("Groupflow treats a split view in Essentials as neither a plain group nor a folder", async () => {
  const source = await read("groupflow");
  const plainShape = slice(source, "  const plainShape = ", "\n");
  const ctx = vm.createContext({});
  vm.runInContext(plainShape + "\nthis.plainShape = plainShape;", ctx);
  const { group } = splitEssentialGroup();
  assert.equal(!!ctx.plainShape(group), false);
  // Every query that gathers groups or folders must exclude split-view-group wrappers.
  const queries = [...source.matchAll(/querySelectorAll\("(tab-group[^"]*)"\)/g)].map(m => m[1]);
  for (const q of queries) {
    if (q.includes("split-view-group")) continue;
    const at = source.indexOf(`querySelectorAll("${q}")`);
    const line = source.slice(source.lastIndexOf("\n", at) + 1, source.indexOf("\n", at));
    assert.match(line, /plainGroup|plainShape|isCopy|live\(|retained|filter/, `unfiltered group query: ${line.trim()}`);
  }
  // Batch moves and marking skip both Essentials and split members.
  assert.match(source, /!t\.hasAttribute\("zen-essential"\)[^\n]*\n[^\n]*!t\.splitview \|\| ?!t\.group\?\.hasAttribute\("split-view-group"\)|!t\.splitview && !t\.group\?\.hasAttribute\("split-view-group"\)/);
});
