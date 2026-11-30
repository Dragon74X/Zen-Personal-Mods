// Groupflow's capped folders count rows: a split view is one row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

// Rows as Zen lays them out: 40px tabs, and a split view whose hidden header
// sits 2px above its two halves.
function fixture() {
  const el = (name, top, height, extra = {}) => ({ name, top, height, previousElementSibling: null, parentElement: null,
    getBoundingClientRect() { return { top: this.top, bottom: this.top + this.height, height: this.height }; },
    matches: () => false, closest: () => null, ...extra });
  const split = el("split", 40, 36, { matches: s => s.includes("tab-group[split-view-group]") });
  const header = el("split header", 42, 36, { closest: () => split });
  const halves = [el("a", 42, 32, { closest: () => split }), el("b", 42, 32, { closest: () => split })];
  const tabs = [0, 80, 120, 160, 200, 240, 280].map((top, i) => el("tab" + i, top, 40));
  const rows = [tabs[0], header, ...halves, ...tabs.slice(1)];
  const box = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }), querySelectorAll: () => rows };
  return { box, split };
}

test("A split view counts as one row in a capped folder, its halves and hidden header included", async () => {
  const { rowStops, boxRows } = await load("groupflow", "rowStops, boxRows", {
    window: {}, getComputedStyle: () => ({ marginTop: "0px", position: "relative" }),
  });
  const { box, split } = fixture();
  assert.deepEqual([...boxRows(box, "*")].filter(r => r === split).length, 1);
  assert.equal(JSON.stringify(rowStops(box)), JSON.stringify([0, 40, 80, 120, 160, 200, 240, 280]),
    "one stop per row: five rows end at 200, not 160");
});
