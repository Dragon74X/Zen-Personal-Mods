import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

const source = await readFile(new URL("../groupflow/groupflow.uc.js", import.meta.url), "utf8");

test("A forgotten folder takes its saved page with it; open and reopenable ones keep theirs", () => {
  const start = source.indexOf("    function pruneClosedState() {");
  const fn = source.slice(start, source.indexOf("    function sync() {", start));
  const savedPages = { open: "https://a.example/", closed: "https://b.example/", gone: "https://c.example/" };
  const written = {};
  const ctx = vm.createContext({
    window: {}, parents: {}, icons: {}, colors: {}, details: {}, colorCache: new Map(), savedPages,
    PAGE_KEY: "groupflowPages", isCopy: () => false,
    writeGroupData: (key, data) => { written[key] = Object.keys(data); },
    document: { querySelectorAll: () => [{ id: "open" }] },
    SessionStore: { getClosedTabGroups: () => [{ id: "closed", tabs: [] }], getSavedTabGroups: () => [], getClosedTabData: () => [] },
  });
  vm.runInContext(fn + "\npruneClosedState();", ctx);
  assert.deepEqual(Object.keys(savedPages), ["open", "closed"]);
  assert.deepEqual(written, { groupflowPages: ["open", "closed"] });
});
