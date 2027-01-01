import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

test("a replaced file survives until the new download has succeeded", async () => {
  const views = new Set();
  const list = { async addView(view) { views.add(view); view.onDownloadAdded(old); }, removeView: view => views.delete(view) };
  const make = path => {
    const calls = [];
    return { calls, succeeded: false, target: { path }, whenSucceeded: () => new Promise(() => {}), saver: { removeData(finalTarget) { calls.push(finalTarget); } } };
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

test("a file that could not be replaced is reported", async () => {
  const notices = [];
  const download = { succeeded: true, target: { path: "/dl/a" }, saver: { removeData() {} } };
  let finish;
  download.whenSucceeded = () => new Promise(resolve => { finish = resolve; });
  const list = { async addView(view) { this.view = view; }, removeView() {} };
  const box = { PRIORITY_WARNING_HIGH: 8, appendNotification: async (id, options) => notices.push(options.label) };
  const { keepOnFailure } = await load("download-prompt", "keepOnFailure", { window: {}, PathUtils: { filename: path => path.split("/").pop() } });
  await keepOnFailure({ ALL: "all", getList: async () => list }, "/dl/a", { gNotificationBox: box });
  list.view.onDownloadAdded(download);
  download.target.path = "/dl/a(1)";
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notices.length, 1);
  assert.match(notices[0], /"a".*"a\(1\)"/);
});
