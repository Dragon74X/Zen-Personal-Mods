import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

const file = path => ({ path, leafName: path.split("/").pop(), parent: { path: "/dl" } });

class Channel {}

async function finish({ cut, saver = { deferExecuted: {} }, sizes = {} }) {
  const moves = [], notices = [];
  const globals = {
    window: {}, Ci: { nsIHttpChannel: Channel, nsIWebProgressListener: {} }, PathUtils: { filename: path => path.split("/").pop(), toFileURI: path => `file://${path}` },
    IOUtils: { move: async (from, to) => moves.push([from, to]) },
    ChromeUtils: { importESModule: () => ({ PlacesUtils: { history: { update: async () => {}, fetch: async () => ({ annotations: new Map([["downloads/destinationFileURI", "file:///dl/a(1)"]]) }) } } }) },
  };
  const { opened, replacing } = await load("download-prompt", "opened, replacing", globals);
  const box = { PRIORITY_WARNING_HIGH: 8, appendNotification: async (id, options) => notices.push(options.label) };
  const launcher = {};
  replacing.set(launcher, { original: file("/dl/a"), win: { gNotificationBox: box } });
  let finished = 0;
  const download = {
    saver, hasProgress: sizes.hasProgress, totalBytes: sizes.totalBytes, source: { url: "https://example.test/a" }, target: { path: "/dl/a(1)", size: sizes.size }, refresh: async () => {}, _notifyChange() {},
    _succeed: async () => { finished++; },
  };
  const transfer = { _promiseDownload: Promise.resolve(download), onStateChange() {} };
  opened(transfer, [{ spec: "https://example.test/a" }, , { QueryInterface: () => ({ file: file("/dl/a(1)") }) }, , , , , launcher]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(moves, []);
  transfer.onStateChange(null, Object.assign(new Channel(), { contentLength: 10, encodedBodySize: cut ? 5 : 10 }), 0, 0);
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

test("a replace answer stays with its own download", async () => {
  const { opened, replacing } = await load("download-prompt", "opened, replacing", { window: {}, Ci: { nsIMIMEInfo: Channel }, Services: { prefs: { getIntPref: () => 2 } } });
  replacing.set({}, { original: file("/dl/a") });
  const transfer = {};
  opened(transfer, [{ spec: "https://example.test/a" }, , {}, , {}, , , {}]);
  assert.equal(transfer.onStateChange, undefined);
});

test("a download that was fetched again is judged by its own size", async () => {
  const short = await finish({ cut: false, saver: { type: "copy" }, sizes: { hasProgress: true, totalBytes: 10, size: 5 } });
  assert.deepEqual([short.moves, short.notices.length], [[], 1]);
  const whole = await finish({ cut: true, saver: { type: "copy" }, sizes: { hasProgress: true, totalBytes: 10, size: 10 } });
  assert.equal(whole.moves.length, 1);
});
