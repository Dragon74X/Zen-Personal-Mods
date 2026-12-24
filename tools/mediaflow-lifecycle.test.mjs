import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const read = name => readFile(new URL(`../mediaflow/${name}`, import.meta.url), "utf8");

async function actor(file, name, base, globals = {}) {
  const context = vm.createContext({ console, [base]: class {}, ...globals });
  vm.runInContext((await read(file)).replace("export class", "class") + `\nthis.Actor = ${name};`, context);
  return new context.Actor();
}

test("a video already mirrored is announced again when its window asks", async () => {
  const child = await actor("content-actor.sys.mjs", "ZzMediaflowChild", "JSWindowActorChild");
  const sent = [];
  child.sendAsyncMessage = (name, data) => sent.push([name, data]);
  child.contentWindow = { location: { hostname: "example.org" }, document: { hidden: true } };
  child.actorCreated();
  child._video = { videoWidth: 640, videoHeight: 360, currentTime: 4, duration: 9, paused: true };
  await child.receiveMessage({ name: "ZenPiP:Scan" });
  assert.deepEqual(sent.map(([name]) => name), ["ZenPiP:MirrorStarted", "ZenPiP:PlaybackState", "ZenPiP:SourceVisibility"]);
  assert.equal(sent[0][1].width, 640);
  assert.equal(sent[0][1].captions, false);
});

test("the caption clock only runs for pages that can have captions", async () => {
  for (const captions of [false, true]) {
    const parent = await actor("parent-actor.sys.mjs", "ZzMediaflowParent", "JSWindowActorParent");
    let intervals = 0;
    const win = { setInterval() { intervals++; return 1; }, clearInterval() {} };
    win.ZzMediaflowController = { registerSource() {}, offerVideo() {} };
    parent.browsingContext = { id: 1, topChromeWindow: win };
    parent.sendAsyncMessage = () => {};
    await parent.receiveMessage({ name: "ZenPiP:MirrorStarted", data: { width: 2, height: 2, captions } });
    parent._setProcessingActive(true, "youtube", true);
    assert.equal(intervals, captions ? 1 : 0);
  }
});

test("a docshell swap drops videos that left the window and rescans the browser that arrived", async () => {
  const source = await read("mediaflow.uc.js");
  const start = source.indexOf('  on(window, "EndSwapDocShells"');
  const block = source.slice(start, source.indexOf("  }, true);", start) + "  }, true);".length);
  const window = {}, stopped = [], scanned = [];
  let swap;
  window.ZzMediaflowController = { notifySourceStopped: bc => stopped.push(bc.id) };
  const availableSources = new Map([[1, { bc: { id: 1, topChromeWindow: window } }], [2, { bc: { id: 2, topChromeWindow: {} } }]]);
  vm.runInContext(block, vm.createContext({ window, availableSources,
    on: (target, type, fn) => { swap = fn; }, scanOpenDocuments: browsers => scanned.push(...browsers) }));
  const browser = {};
  swap({ target: browser });
  assert.deepEqual(stopped, [2]);
  assert.deepEqual(scanned, [browser]);
});
