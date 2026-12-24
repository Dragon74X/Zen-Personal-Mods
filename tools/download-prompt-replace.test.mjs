import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

test("a replaced file survives until the new download has succeeded", async () => {
  const views = new Set();
  const list = { async addView(view) { views.add(view); view.onDownloadAdded(old); }, removeView: view => views.delete(view) };
  const make = path => {
    const calls = [];
    return { calls, succeeded: false, target: { path }, saver: { removeData(finalTarget) { calls.push(finalTarget); } } };
  };
  const old = make("/dl/a");
  const { keepOnFailure } = await load("download-prompt", "keepOnFailure", { window: {} });
  await keepOnFailure({ ALL: "all", getList: async () => list }, "/dl/a");
  const other = make("/dl/b"), mine = make("/dl/a");
  for (const download of [other, mine]) for (const view of views) view.onDownloadAdded(download);
  assert.equal(views.size, 0);
  for (const download of [old, other, mine]) download.saver.removeData(true);
  assert.deepEqual([old.calls, other.calls, mine.calls], [[true], [true], [false]]);
  mine.succeeded = true;
  mine.saver.removeData(true);
  assert.deepEqual(mine.calls, [false, true]);
});
