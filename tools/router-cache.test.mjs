import assert from "node:assert/strict";
import { test } from "node:test";

async function open({ history = true } = {}) {
  const url = new URL("../tab-router/router-cache.sys.mjs", import.meta.url);
  const { openRouterCache } = await import(url.href + "?" + Math.random());
  const observers = new Map(), notified = [];
  let saves = 0;
  const Services = {
    prefs: { getStringPref: () => "", getBoolPref: (k, d) => k === "places.history.enabled" ? history : d, clearUserPref() {} },
    obs: { addObserver: (o, topic) => observers.set(topic, o), notifyObservers: (_s, topic, data) => notified.push([topic, data]) },
  };
  class JSONFile { constructor() { this.data = {}; } async load() {} saveSoon() { saves++; } }
  const cache = await openRouterCache({ Services, IOUtils: { exists: async () => false }, PathUtils: { profileDir: "/p", join: (...a) => a.join("/") }, JSONFile });
  return { cache, observers, notified, get saves() { return saves; } };
}

test("Clearing history empties every cache, even with no window open to hear it", async () => {
  const e = await open();
  e.cache.write("creators", { "0:video": { key: "https://www.youtube.com/@a", label: "A" } });
  e.cache.write("learned-names", { slug: "Name" });
  e.observers.get("browser:purge-session-history").observe(null, "browser:purge-session-history", "");
  for (const key of ["creators", "avatars", "learned-names", "covers"]) assert.deepEqual(e.cache.read(key), {}, key);
});

test("Forgetting a site removes only that site's entries, including its page and video covers", async () => {
  const e = await open();
  e.cache.write("creators", { "0:video": { key: "https://www.youtube.com/@a", label: "A" }, "0:https://blog.example/@b": { key: "https://blog.example/@b", label: "B" } });
  e.cache.write("covers", { "0:youtube.com/watch?v=v1": { d: "data:x", kind: "video" }, "0:blog.example/p": { d: "data:y", kind: "page" },
    "2:shop.other.example:8443/item": { d: "data:z", kind: "page" }, "0:other.example": { d: "data:w", kind: "page" } });
  const forget = domain => e.observers.get("browser:purge-session-history-for-domain").observe(null, "browser:purge-session-history-for-domain", domain);
  forget("youtube.com");
  assert.deepEqual(Object.keys(e.cache.read("creators")), ["0:https://blog.example/@b"]);
  assert.deepEqual(Object.keys(e.cache.read("covers")), ["0:blog.example/p", "2:shop.other.example:8443/item", "0:other.example"]);
  forget("other.example");
  assert.deepEqual(Object.keys(e.cache.read("covers")), ["0:blog.example/p"]);
});

test("With history off nothing new is saved", async () => {
  const e = await open({ history: false });
  e.cache.write("creators", { "0:video": { key: "https://www.youtube.com/@a", label: "A" } });
  assert.deepEqual(e.cache.read("creators"), {});
  assert.equal(e.saves, 0);
});
