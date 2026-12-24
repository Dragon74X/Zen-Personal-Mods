import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./harness.mjs";

test("the tab underneath a Glance is kept with the Glance", async () => {
  const { whyKeep } = await load("tab-unloader", "whyKeep", { window: {}, Services: { prefs: {} } });
  const tab = name => ({ isConnected: true, linkedBrowser: {}, lastAccessed: 1, hasAttribute: a => a === name, getAttribute: () => null });
  assert.equal(whyKeep(tab("glance-id"), 7200000, { idleSec: 5, glance: true }), "glance");
  assert.equal(whyKeep(tab("zen-glance-tab"), 7200000, { idleSec: 5, glance: true }), "glance");
});
