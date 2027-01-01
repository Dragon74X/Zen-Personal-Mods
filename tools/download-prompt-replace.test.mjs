import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

const file = path => ({ path, leafName: path.split("/").pop(), parent: { path: "/dl" } });

async function finish({ cut }) {
  const moves = [], notices = [];
  const globals = {
    window: {}, Ci: {}, PathUtils: { filename: path => path.split("/").pop(), toFileURI: path => `file://${path}` },
    IOUtils: { move: async (from, to) => moves.push([from, to]) },
    ChromeUtils: { importESModule: () => ({ PlacesUtils: { history: { update: async () => {} } } }) },
  };
  const { opened, replacing, incomplete } = await load("download-prompt", "opened, replacing, incomplete", globals);
  const box = { PRIORITY_WARNING_HIGH: 8, appendNotification: async (id, options) => notices.push(options.label) };
  replacing.set("https://example.test/a", { original: file("/dl/a"), win: { gNotificationBox: box } });
  let finished = 0;
  const download = {
    source: { url: "https://example.test/a" }, target: { path: "/dl/a(1)" }, refresh: async () => {}, _notifyChange() {},
    _succeed: async () => { finished++; },
  };
  const transfer = { _promiseDownload: Promise.resolve(download) };
  opened(transfer, [{ spec: "https://example.test/a" }, , { QueryInterface: () => ({ file: file("/dl/a(1)") }) }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(moves, []);
  if (cut) incomplete.add("https://example.test/a");
  await download._succeed();
  return { moves, notices, finished, path: download.target.path };
}

test("the old file is replaced only when the download has finished", async () => {
  assert.deepEqual(await finish({ cut: false }), { moves: [["/dl/a(1)", "/dl/a"]], notices: [], finished: 1, path: "/dl/a" });
});

test("a cut-off download leaves the old file and says so", async () => {
  const result = await finish({ cut: true });
  assert.deepEqual([result.moves, result.finished, result.path, result.notices.length], [[], 1, "/dl/a(1)", 1]);
});
