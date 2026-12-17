// Execute production functions with browser API fakes; no browser/profile IO.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test as nodeTest } from "node:test";
import { load, mods } from "./harness.mjs";
const test = (name, fn) => nodeTest(name, { timeout: 1000 }, fn);

const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
function clock() {
  const timers = new Map();
  let serial = 0;
  return { timers, setTimeout: fn => { timers.set(++serial, fn); return serial; },
    clearTimeout: id => timers.delete(id) };
}
function element() {
  const attrs = new Map(), events = new Map();
  return {
    children: [], style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" }, isConnected: true,
    setAttribute: (k, v) => attrs.set(k, v), getAttribute: k => attrs.get(k),
    hasAttribute: k => attrs.has(k), removeAttribute: k => attrs.delete(k),
    toggleAttribute(k, force = !attrs.has(k)) { if (force) attrs.set(k, ""); else attrs.delete(k); return force; },
    addEventListener: (k, fn) => events.set(k, fn), removeEventListener: k => events.delete(k),
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    insertBefore(child) { return this.appendChild(child); },
    remove() { this.isConnected = false; }, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
    fire: (k, event = {}) => { event.type ??= k; return events.get(k)?.(event); },
  };
}
function browser() {
  const root = element(), body = element();
  const w = { ...element(), ...clock(), matchMedia: () => ({matches: false}), dispatchEvent() {}, gZenStartup: {promiseInitialized: new Promise(() => {})}, getComputedStyle: () => ({ position: "fixed" }) };
  w.document = { body, documentElement: root, createElementNS: element };
  return w;
}
async function downloadEnv() {
  const windows = [], proto = { promptForSaveToFileAsync() {} };
  const Services = { prefs: { getPrefType: () => 0, getBoolPref: (_k, d) => d },
    wm: { getEnumerator: () => {
      const it = windows[Symbol.iterator](); let next = it.next();
      return { hasMoreElements: () => !next.done, getNext: () => { const w = next.value; next = it.next(); return w; } };
    } } };
  async function add() {
    const w = browser(); windows.push(w);
    const h = await load("download-prompt", "start, ask", {
      window: w, Services, Ci: {},
      ChromeUtils: { importESModule: () => ({ nsUnknownContentTypeDialog: { prototype: proto } }) },
    });
    h.start();
    return { w, h };
  }
  return { add, proto };
}

test("closing a non-owner leaves the shared download hook unchanged", async () => {
  const e = await downloadEnv(), a = await e.add(), b = await e.add();
  const installed = e.proto.promptForSaveToFileAsync;
  b.w.__zzdlInstance.retire();
  assert.equal(e.proto.promptForSaveToFileAsync, installed);
  assert.equal(a.w.DownloadPrompt.status().hooked, true);
});

test("owner retirement preserves another window's question and hands off hook", async () => {
  const e = await downloadEnv(), a = await e.add(), b = await e.add();
  const choice = a.h.ask(b.w, { leafName: "file.txt" }, "/downloads");
  const installed = e.proto.promptForSaveToFileAsync;
  const host = b.w.document.body.children[0];
  assert.ok(host);
  a.w.__zzdlInstance.retire();
  assert.equal(host.isConnected, true);
  assert.equal(typeof b.w.__zzdlQuestion, "function");
  assert.notEqual(e.proto.promptForSaveToFileAsync, installed);
  b.w.fire("unload");
  assert.equal(await choice, 2);
  assert.equal(host.isConnected, false);
  assert.equal(b.w.timers.size, 0);
});

test("repeated preview resolves the old question before showing another", async () => {
  const e = await downloadEnv(), a = await e.add();
  const one = a.w.DownloadPrompt.preview();
  const two = a.w.DownloadPrompt.preview();
  assert.equal(await one, "keep both");
  a.w.__zzdlInstance.retire();
  assert.equal(await two, "keep both");
});

async function routerEnv(extra = {}) {
  const c = clock(), callbacks = [], prefs = new Map();
  let cancelled = 0;
  const NetUtil = { newChannel: () => ({ loadFlags: 0, cancel() { cancelled++; },
      asyncOpen(listener) { NetUtil.open(this, listener); } }),
    open: (channel, listener) => callbacks.push([channel, listener]),
    readInputStreamToString: (s, count) => s.body.slice(0, count) };
  const h = await load("tab-router", "fetchAnon, fetchCreator, fetchSectionIcon, refreshPictures, creatorMap, iconMap, live, majorityContext, learnedMap, saveLearned, saveCreators, forgetAll, cancelLookups, route, queueRoute, onAttrModified, skip, targetPath, reopenInContainer, prefObserver, progress, placeInPath, initialRequest, retire: () => retired = true", {
    ...c, window: {}, gBrowser: { tabGroups: [], tabs: [] }, document: { querySelectorAll: () => [] },
    ChromeUtils: { generateQI: () => () => {}, importESModule: name => name.includes("NetUtil") ? { NetUtil } : name.includes("Timer") ? c
      : { PrivateBrowsingUtils: { isWindowPrivate: () => false } } },
    Services: { prefs: { PREF_INT: 64, PREF_STRING: 32, getPrefType: k => typeof prefs.get(k) === "number" ? 64 : 32,
      getIntPref: k => prefs.get(k), getBoolPref: (k, d) => prefs.get(k) ?? d, getStringPref: (k, d) => prefs.get(k) ?? d,
      setStringPref: (k, v) => prefs.set(k, v) },
      io: { newURI: url => { const u = new URL(url); return { scheme: u.protocol.slice(0, -1), host: u.hostname, userPass: u.username + u.password }; } },
      scriptSecurityManager: { createContentPrincipal() {} } },
    Ci: { nsILoadInfo: {}, nsIContentPolicy: { TYPE_DOCUMENT: 6 }, nsIRequest: {}, nsIWebProgressListener: { STATE_STOP: 16, STATE_IS_NETWORK: 0x40000 } },
    Components: { isSuccessCode: s => s === 0, results: { NS_BINDING_ABORTED: 0x804b0002 } },
    URLSearchParams, TextDecoder, Blob, Uint8Array, OffscreenCanvas: class {}, ...extra,
  });
  const answer = body => {
    const [channel, listener] = callbacks.shift();
    listener.onStartRequest(channel);
    listener.onDataAvailable(channel, { body }, 0, body.length);
    listener.onStopRequest(channel, 0);
  };
  return { h, NetUtil, c, answer, prefs, get cancelled() { return cancelled; } };
}

test("synchronous fetch failure leaves no timeout or second completion", async () => {
  const e = await routerEnv(); let completions = 0;
  e.NetUtil.open = () => { throw new Error("setup failed"); };
  e.h.fetchAnon("https://example.com", 0, body => { assert.equal(body, null); completions++; });
  assert.equal(e.c.timers.size, 0);
  assert.equal(completions, 1); // Shared transport owns one failure completion.
});

test("timeout and later network completion invoke callback once", async () => {
  const e = await routerEnv(); const results = [];
  e.h.fetchAnon("https://example.com", 0, body => results.push(body));
  [...e.c.timers.values()][0]();
  e.answer("late response");
  assert.deepEqual(results, [null]);
  assert.equal(e.c.timers.size, 0);
});

test("history purge and retirement discard pending creator/icon results", async () => {
  for (const action of ["forgetAll", "cancelLookups"]) {
    const e = await routerEnv();
    e.h.fetchCreator({ getAttribute: () => "0", isConnected: false }, "video");
    e.h.fetchSectionIcon("channel", "https://example.com/channel", 0, "round");
    e.h[action]();
    e.answer(JSON.stringify({ author_name: "Late creator" }));
    e.answer("no image");
    assert.equal(e.h.creatorMap().size, 0);
    assert.equal(e.h.iconMap().size, 0);
    assert.equal(e.c.timers.size, 0);
  }
});

test("purge ignores an icon whose image decode completes afterward", async () => {
  const decode = deferred();
  const e = await routerEnv({ createImageBitmap: () => decode.promise,
    OffscreenCanvas: class {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return { arrayBuffer: async () => new Uint8Array([1]).buffer }; }
    }, btoa: s => Buffer.from(s).toString("base64") });
  e.h.fetchSectionIcon("channel", "https://example.com/channel", 0, "round");
  e.answer('<meta property="og:image" content="https://example.com/avatar.png">');
  e.answer("image bytes");
  e.h.forgetAll();
  decode.resolve({ width: 64, height: 64, close() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(e.h.iconMap().size, 0);
  assert.equal(e.prefs.get("zzrouter.avatars") ?? "{}", "{}");
});

test("question ownership remains visible after shared hook handoff", async () => {
  const e = await downloadEnv(), a = await e.add(), b = await e.add();
  const oldQuestion = a.h.ask(b.w, { leafName: "old.txt" }, "/downloads");
  a.w.__zzdlInstance.retire();
  const replacement = b.w.DownloadPrompt.preview();
  assert.equal(await oldQuestion, 2);
  b.w.__zzdlInstance.retire();
  assert.equal(await replacement, "keep both");
  assert.equal(b.w.timers.size, 0);
});

async function turboEnv({ privateWindow = false, rows = Promise.resolve([]), failConnect = false, openTabs = [] } = {}) {
  const c = clock(), w = browser(), values = new Map(), connects = [];
  const value = k => values.get(k);
  let queries = 0, savedWrites = 0;
  const pref = {
    PREF_INVALID: 0, PREF_STRING: 32, PREF_INT: 64, PREF_BOOL: 128,
    getPrefType: k => value(k)===undefined ? 0 : ({ string: 32, number: 64, boolean: 128 })[typeof value(k)],
    getStringPref: (k, d) => value(k) ?? d, getIntPref: (k, d) => value(k) ?? d,
    getBoolPref: (k, d) => value(k) ?? d,
    setStringPref: (k, v) => { if (k === "zzturbo.saved-prefs") savedWrites++; values.set(k, v); }, setIntPref: (k, v) => values.set(k, v),
    setBoolPref: (k, v) => values.set(k, v), clearUserPref: k => values.delete(k),
    prefHasUserValue: k => values.has(k), addObserver() {}, removeObserver() {},
  };
  const tabContainer = element(), root = element(), scroller = element(), toolbox = element(), NetUtil = {};
  // Four workspace strips (the first active) and one essentials strip.
  const spaces = [0, 1, 2, 3].map(i => Object.assign(element(), { localName: "zen-workspace", id: "space" + i }));
  spaces[0].setAttribute("active", "true");
  const essentials = [Object.assign(element(), { localName: "hbox" })], observed = [];
  w.XULBrowserWindow = { setOverLink: (...args) => args };
  w.docShell = { requestor: true, QueryInterface(iid) { if (iid !== "nsIInterfaceRequestor") throw new Error("no interface"); return this; } };
  const h = await load("zen-turbo", "start, syncPacks, startupWarmup, forgetWarmups, syncSmoothing, syncMeasurement, note, warm, prefObserver, stats, onOverLink", {
    ...c, window: w, Ci: { nsIInterfaceRequestor: "nsIInterfaceRequestor" }, gBrowser: { tabContainer, addTabsProgressListener() {}, removeTabsProgressListener() {} },
    document: { documentElement: root, getElementById: id => ({ "tabbrowser-arrowscrollbox": scroller, "navigator-toolbox": toolbox, "tabbrowser-tabs": tabContainer })[id] ?? null,
      querySelectorAll: selector => ({ "zen-workspace": spaces, ".zen-essentials-container": essentials })[selector] ?? [] },
    MutationObserver: class { observe(node, options) { observed.push([node, options]); } disconnect() {} },
    Services: { prefs: pref, wm: { getMostRecentWindow: () => w, getEnumerator: () => [{ closed: false, gBrowser: { tabs: openTabs } }] },
      obs: { addObserver() {}, removeObserver() {} },
      scriptSecurityManager: { createContentPrincipal: (uri, attrs) => ({ uri, originAttributes: attrs }) },
      io: { newURI: url => ({ scheme: new URL(url).protocol.slice(0, -1), prePath: new URL(url).origin }),
        speculativeConnect(uri, principal, callbacks) {
          if (failConnect) throw new Error("connection unavailable");
          connects.push({ origin: uri.prePath, attrs: principal.originAttributes, callbacks });
        } },
    },
    ChromeUtils: { importESModule: uri => uri.includes("PrivateBrowsing")
      ? { PrivateBrowsingUtils: { isWindowPrivate: () => privateWindow } }
      : uri.includes("NetUtil") ? { NetUtil } : { PlacesUtils: { promiseDBConnection: async () => ({ executeCached() { queries++; return rows; } }) } } },
  });
  return { h, w, c, root, scroller, toolbox, spaces, essentials, observed, values, connects, tabContainer, get queries() { return queries; }, get savedWrites() { return savedWrites; } };
}

test("Turbo re-sync and disable preserve a managed preference edited by the user", async () => {
  const e = await turboEnv();
  const pref = "network.http.max-persistent-connections-per-server";
  e.values.set(pref, 6);
  e.h.syncPacks(); assert.equal(e.values.get(pref), 10);
  e.values.set(pref, 7);
  e.h.syncPacks(); assert.equal(e.values.get(pref), 7);
  e.values.set("zzturbo.pack-network", false);
  e.h.syncPacks(); assert.equal(e.values.get(pref), 7);
});

test("Turbo writes one restoration snapshot per changed sync and none for unchanged packs", async () => {
  const e = await turboEnv(), pref = "network.http.max-persistent-connections-per-server";
  e.values.set(pref, 6);
  e.h.syncPacks(); assert.equal(e.savedWrites, 1);
  e.h.syncPacks(); assert.equal(e.savedWrites, 1);
  e.values.set("zzturbo.pack-network", false);
  e.h.syncPacks(); assert.equal(e.values.get(pref), 6);
  assert.equal(e.savedWrites, 2);
  assert.deepEqual(JSON.parse(e.values.get("zzturbo.saved-prefs")), {});
});

test("Turbo private startup never queries normal browsing history", async () => {
  const e = await turboEnv({ privateWindow: true });
  await e.h.startupWarmup();
  assert.equal(e.queries, 0);
  assert.equal(e.connects.length, 0);
});

test("Turbo purge invalidates a pending history query", async () => {
  const rows = deferred(), e = await turboEnv({ rows: rows.promise });
  const running = e.h.startupWarmup();
  await Promise.resolve();
  e.h.forgetWarmups();
  rows.resolve([{ getResultByName: k => k === "prefix" ? "https://" : "example.com" }]);
  await running;
  assert.equal(e.c.timers.size, 0);
  assert.equal(e.connects.length, 0);
});

// Firefox already preconnects hovered tabs and page links; Turbo adds no hover warmup.
test("Turbo leaves tab and page-link hover warmup to Firefox", async () => {
  const e = await turboEnv(), original = e.w.XULBrowserWindow.setOverLink;
  e.h.start();
  e.tabContainer.fire("mouseover", { target: { closest: () => ({ hasAttribute: () => true }) } });
  assert.equal(e.connects.length, 0);
  assert.equal(e.w.XULBrowserWindow.setOverLink, original);
  e.w.__zzturboInstance.retire();
  assert.equal(e.w.XULBrowserWindow.setOverLink, original);
  assert.equal(e.c.timers.size, 0);
});

test("Turbo connects to a link you rest on (not one you sweep past), in its container, and leaves Firefox's own hover off", async () => {
  const e = await turboEnv(); e.h.start();
  const fire = url => { for (const fn of e.w.listeners?.("OverLink") ?? []) fn({ detail: { url } }); };
  e.h.onOverLink({ detail: { url: "https://swept.example/" } });
  e.h.onOverLink({ detail: { url: "" } });                       // pointer moved on
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); }
  assert.equal(e.connects.length, 0, "a link swept past is not contacted");
  e.h.onOverLink({ detail: { url: "http://plain.example/" } });
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); }
  assert.equal(e.connects.length, 0, "encrypted links only");
  e.h.onOverLink({ detail: { url: "https://rested.example/page" } });
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); }
  assert.deepEqual(e.connects.map(c => c.origin), ["https://rested.example"]);
  assert.equal(e.connects[0].callbacks?.requestor, true, "the window's docShell goes with it, as the address bar's does (none: refused under any proxy filter)");
  assert.equal(e.values.get("network.predictor.enable-hover-on-ssl"), undefined, "Firefox's immediate hover preconnection stays off");
  void fire;
});

test("failed Turbo requests are not counted or throttled as successful warmups", async () => {
  const e = await turboEnv({ failConnect: true }); e.h.start();
  e.w.ZenTurbo.warm("https://example.com");
  assert.equal(e.w.ZenTurbo.stats().warmed, 0);
  assert.equal(e.w.ZenTurbo.status().recentOriginContexts, 0);
});

test("router cancels the stream at 512 KiB and completes once", async () => {
  const e = await routerEnv(); const results = [];
  e.h.fetchAnon("https://example.com", 0, body => results.push(body));
  e.answer("x".repeat(600 * 1024));
  assert.equal(results.length, 1);
  assert.equal(results[0].length, 512 * 1024);
  assert.equal(e.cancelled, 1);
  assert.equal(e.c.timers.size, 0);
});

test("download question uses a labelled native modal", async () => {
  const e = await downloadEnv(), a = await e.add();
  const question = a.w.DownloadPrompt.preview();
  const host = a.w.document.body.children[0];
  assert.equal(host.open, true);
  assert.equal(host.getAttribute("aria-labelledby"), "zzdl-title");
  assert.equal(host.getAttribute("aria-describedby"), "zzdl-name zzdl-where zzdl-details");
  a.w.__zzdlQuestion(2);
  assert.equal(await question, "keep both");
  assert.equal(host.open, false);
  const escaped = a.w.DownloadPrompt.preview();
  a.w.document.body.children.at(-1).fire("cancel", { preventDefault() {} });
  assert.equal(await escaped, "cancel", "Escape cancels");
});

test("Glassflow restores only the animation setting it changed", async () => {
  const cfg = {}, values = new Map();
  const h = await load("glassflow", "syncInstantUI, restoreInstantUI", {
    window: { Motion: { MotionGlobalConfig: cfg } },
    Services: { prefs: { getBoolPref: (k, d) => values.get(k) ?? d } },
  });
  h.syncInstantUI(); assert.equal(Object.hasOwn(cfg, "instantAnimations"), false);
  values.set("zzglass.instant-ui", true); h.syncInstantUI(); assert.equal(cfg.instantAnimations, true);
  h.restoreInstantUI(); assert.equal(Object.hasOwn(cfg, "instantAnimations"), false);
  cfg.instantAnimations = false; h.syncInstantUI(); cfg.instantAnimations = false;
  h.restoreInstantUI(); assert.equal(cfg.instantAnimations, false);
});

test("Turbo passes a content principal with container/private attributes", async () => {
  const e = await turboEnv({ privateWindow: true }); e.h.start();
  e.w.ZenTurbo.warm("https://example.com", 7);
  assert.equal(e.connects.length, 1);
  assert.deepEqual({ ...e.connects[0].attrs }, { userContextId: 7, privateBrowsingId: 1 });
});

test("Turbo gives back prefs a retired pack still holds, unless they were changed since", async () => {
  const e = await turboEnv(), key = "layout.css.corner-shape.enabled";
  e.values.set(key, true);
  e.values.set("zzturbo.saved-prefs", JSON.stringify({ [key]: { had: true, v: false, applied: false } }));
  e.h.syncPacks();
  assert.equal(e.values.get(key), true, "changed since the pack set it: kept");
  assert.deepEqual(JSON.parse(e.values.get("zzturbo.saved-prefs")), {});
  e.values.set("network.predictor.enable-prefetch", true);
  e.values.set("zzturbo.saved-prefs", JSON.stringify({ "network.predictor.enable-prefetch": { had: false, applied: true } }));
  e.h.syncPacks();
  assert.equal(e.values.has("network.predictor.enable-prefetch"), false, "still as the pack left it: restored");
});

test("Router rejects image targets and redirects to local or non-HTTPS URLs", async () => {
  const e = await routerEnv();
  for (const url of ["https://127.0.0.1/icon", "https://localhost/icon", "http://example.com/icon", "https://user:pass@example.com/icon"]) {
    assert.throws(() => e.h.fetchAnon(url, 0, () => {}), /public HTTPS/);
  }
  let channel;
  e.NetUtil.open = c => { channel = c; };
  e.h.fetchAnon("https://example.com/icon", 0, () => {});
  for (const [scheme, host, code] of [["https", "localhost", 0x804b0002], ["http", "example.com", 0x804b0002], ["https", "cdn.example.com", 0]]) {
    let actual;
    channel.notificationCallbacks.asyncOnChannelRedirect(null, { URI: { scheme, host } }, 0, { onRedirectVerifyCallback: v => { actual = v; } });
    assert.equal(actual, code);
  }
  e.h.cancelLookups();
});

function tab(url = "https://example.com/crimsondesert") {
  const u = new URL(url);
  return { ...element(), label: url, lastAccessed: Date.now() - 3600000,
    linkedBrowser: { contentPrincipal: {}, currentURI: { spec: url, host: u.hostname, filePath: u.pathname, scheme: u.protocol.slice(0, -1), query: u.search.slice(1) } } };
}

test("Router recomputes a naming path when the title arrives at the same URL", async () => {
  const e = await routerEnv(), t = tab();
  for (const [k, v] of Object.entries({ "auto-unmatched": true, "auto-path-depth": 1, "auto-path-domains": "example.com", "section-icons": false })) e.prefs.set("zzrouter." + k, v);
  assert.equal(e.h.targetPath(t).at(-1).label, "Crimsondesert");
  t.label = "Crimson Desert - Example";
  assert.equal(e.h.targetPath(t).at(-1).label, "Crimson Desert");
});

test("Router skips split/pinned movement while sharing their permitted picture lookup", async () => {
  const e = await routerEnv(); e.prefs.set("zzrouter.enabled", true);
  e.prefs.set("zzrouter.media-subgroups", true); e.prefs.set("zzrouter.auto-unmatched", true);
  for (const type of ["split-view", "pinned"]) {
    const t = tab("https://www.youtube.com/watch?v=video");
    if (type === "pinned") t.pinned = true; else t.setAttribute(type, "true");
    await e.h.route(t, "test");
  }
  assert.equal(e.c.timers.size, 1, "one shared metadata request, no movement");
});

test("Router keeps its live learned/creator caches within their persisted limits", async () => {
  const e = await routerEnv();
  for (let i = 0; i < 350; i++) { e.h.learnedMap().set(String(i), "Name"); e.h.creatorMap().set(String(i), "Creator"); }
  e.h.saveLearned(); e.h.saveCreators();
  assert.equal(e.h.learnedMap().size, 200); assert.equal(e.h.creatorMap().size, 300);
});

async function unloaderEnv() {
  const tabs = [tab("https://example.com/old"), tab("https://example.com/new")];
  const values = new Map([["zzunload.enabled", true], ["zzunload.max-per-sweep", 1], ["zzunload.exclude-workspace-anchor", false]]);
  const states = new Map(), calls = [];
  const gBrowser = { tabs, async prepareDiscardBrowser(t) { calls.push(["prepare", t]); },
    discardBrowser(t) { calls.push(["discard", t]); t.setAttribute("pending", ""); return true; } };
  const h = await load("tab-unloader", "sweep, hasFields, whyKeep, onTabSelect, retire: () => retired = true, canUnloadFolder", {
    window: {}, ...clock(), document: { documentElement: element(), querySelectorAll: () => tabs }, gBrowser,
    SessionStore: { getTabState: t => JSON.stringify(states.get(t) ?? {}) },
    Services: { prefs: { PREF_INT: 64, getPrefType: () => 64, getIntPref: k => values.get(k),
      getBoolPref: (k, d) => values.get(k) ?? d, getStringPref: (_k, d) => d } },
  });
  return { h, tabs, values, states, calls, gBrowser };
}

test("Unloader flushes state and counts only successful native discards", async () => {
  const e = await unloaderEnv();
  e.gBrowser.discardBrowser = t => { e.calls.push(["discard", t]); return t === e.tabs[1]; };
  await e.h.sweep();
  assert.deepEqual(e.calls.map(c => c[0]), ["prepare", "discard", "prepare", "discard"]);
});

test("Unloader protects newly flushed forms and Firefox designMode data", async () => {
  const e = await unloaderEnv();
  e.gBrowser.prepareDiscardBrowser = async t => { e.states.set(t, { formdata: { innerHTML: "<p>Draft</p>" } }); };
  assert.equal(e.h.hasFields({ children: [{ innerHTML: "Draft" }] }), true);
  assert.equal(e.h.hasFields({ id: { empty: "", choice: { selectedIndex: 1, value: "Option" } } }), false);
  await e.h.sweep(); assert.equal(e.calls.length, 0);
});

test("Unloader serialises sweeps and rechecks selection/retirement after flushing", async () => {
  for (const retire of [false, true]) {
    const e = await unloaderEnv(), flush = deferred();
    e.gBrowser.prepareDiscardBrowser = async t => { e.calls.push(["prepare", t]); await flush.promise; };
    const first = e.h.sweep(); await e.h.sweep();
    assert.equal(e.calls.length, 1);
    if (retire) e.h.retire(); else e.tabs.forEach(t => { t.selected = true; });
    flush.resolve(); await first;
    assert.equal(e.calls.some(c => c[0] === "discard"), false);
  }
});

test("Unloader observes a keep-loaded floor raised during session flush", async () => {
  const e = await unloaderEnv(), flush = deferred();
  e.gBrowser.prepareDiscardBrowser = async () => { await flush.promise; };
  Object.defineProperty(e.gBrowser, "tabs", { get() { throw new Error("Use all-workspace DOM tabs"); } });
  const pending = e.h.sweep();
  e.values.set("zzunload.keep-loaded", 2);
  flush.resolve(); await pending;
  assert.equal(e.calls.some(c => c[0] === "discard"), false);
});

test("Router rejects empty or disconnected groups without collecting descendant tab arrays", async () => {
  const e = await routerEnv(), t = tab();
  const g = { isConnected: true, querySelector: () => t,
    get tabs() { throw new Error("Descendant arrays must not be rebuilt for existence checks"); } };
  assert.equal(e.h.live(g), true);
  g.querySelector = () => null; assert.equal(e.h.live(g), false);
  g.querySelector = () => t; g.isConnected = false; assert.equal(e.h.live(g), false);
  const members = [], group = { querySelectorAll: () => members };
  assert.equal(e.h.majorityContext(group), null);
  for (const id of [0, 2, 2, 0]) { const t = tab(); t.setAttribute("usercontextid", String(id)); members.push(t); }
  assert.equal(e.h.majorityContext(group), 0, "first container wins a tie, including container 0");
  members.push(members[1]); assert.equal(e.h.majorityContext(group), 2);
});

test("Unloader lets a playing tab stand in for its workspace's last-used tab", async () => {
  const e = await unloaderEnv(), [last, video] = e.tabs;
  e.values.set("zzunload.exclude-workspace-anchor", true);
  for (const t of e.tabs) { t.setAttribute("zen-workspace-id", "w1"); t.lastAccessed = 1; }
  e.h.onTabSelect({ target: last });
  assert.equal(e.h.whyKeep(last, Date.now()), "last tab in its workspace");
  video.setAttribute("soundplaying", "true");
  assert.equal(e.h.whyKeep(last, Date.now()), null);
  video.setAttribute("zen-workspace-id", "w2");
  assert.equal(e.h.whyKeep(last, Date.now()), "last tab in its workspace", "another workspace's video does not count");
});

test("Unloader protects actual Zen split and native protected tabs", async () => {
  const e = await unloaderEnv(), t = e.tabs[0];
  t.setAttribute("split-view", "true"); assert.equal(e.h.whyKeep(t, Date.now()), "split view");
  t.removeAttribute("split-view"); t.zenModeActive = true;
  assert.notEqual(e.h.whyKeep(t, Date.now()), "browser-protected tab", "Zen never sets it on the tab");
  t.zenModeActive = false; t.linkedBrowser.zenModeActive = true;
  assert.equal(e.h.whyKeep(t, Date.now()), "browser-protected tab");
});

test("Router container changes preserve forms, history, POSTs and vetoed closes", async () => {
  for (const state of [{ entries: [{}, {}] }, { entries: [{}], formdata: { id: { draft: "text" } } }, { entries: [{ postdata: "encoded" }] }, { entries: [{ children: [null, { children: [{ postdata: "encoded" }] }] }] }, { entries: [{}], storage: {} }]) {
    let added = 0, flushed = 0;
    const e = await routerEnv({ window: { SessionStore: { getTabState: () => JSON.stringify(state) } },
      gBrowser: { async prepareDiscardBrowser() { flushed++; }, addTab() { added++; } } });
    e.prefs.set("zzrouter.enabled", true);
    const t = tab(); assert.equal(await e.h.reopenInContainer(t, 2, null), t);
    assert.equal(flushed, 1); assert.equal(added, 0);
  }
  const t = tab(), fresh = tab(), removed = [];
  const e = await routerEnv({ window: { SessionStore: { getTabState: () => JSON.stringify({ entries: [{}] }) } },
    gBrowser: { async prepareDiscardBrowser() {}, addTab: () => fresh, removeTab: t => removed.push(t) } });
  e.prefs.set("zzrouter.enabled", true);
  assert.equal(await e.h.reopenInContainer(t, 2, null), t);
  assert.deepEqual(removed, [t, fresh], "a veto must remove the unused replacement");
});

test("Router never reopens a folder's page tab in another container", async () => {
  // Groupflow turns the page tab's close into an unload: the old tab stayed,
  // the replacement was dropped, and the page reloaded and was replaced again.
  const calls = [], fresh = tab("https://www.youtube.com/");
  const e = await routerEnv({ window: { SessionStore: { getTabState: () => JSON.stringify({ entries: [{}] }) } },
    gBrowser: { async prepareDiscardBrowser() { calls.push("flush"); }, addTab() { calls.push("add"); return fresh; },
      removeTab(t) { calls.push("close"); t.isConnected = false; } } });
  e.prefs.set("zzrouter.enabled", true);
  const page = tab("https://www.youtube.com/");
  page.setAttribute("zzgf-page-of", "folder");
  page.setAttribute("zzgf-page-tab", "");
  assert.equal(await e.h.reopenInContainer(page, 6, null), page);
  assert.deepEqual(calls, [], "it keeps its container; Groupflow opens it in the folder's");
  // With Folder pages off, Groupflow keeps the mark but not the page tab, and
  // closing the tab closes it: its container is repaired like any tab's.
  page.removeAttribute("zzgf-page-tab");
  assert.equal(await e.h.reopenInContainer(page, 6, null), fresh);
  assert.deepEqual(calls, ["flush", "add", "close"]);
});

test("Router aborts a container reopen when disabled during state flush", async () => {
  const flush = deferred(); let added = false;
  const e = await routerEnv({ gBrowser: { prepareDiscardBrowser: () => flush.promise, addTab() { added = true; } } });
  e.prefs.set("zzrouter.enabled", true);
  const pending = e.h.reopenInContainer(tab(), 2, null);
  e.prefs.set("zzrouter.enabled", false); flush.resolve();
  assert.equal(await pending, null); assert.equal(added, false);
});

test("Router replaces a simple page only after flush and keeps its selection", async () => {
  const t = tab(), fresh = tab(), calls = [];
  t.selected = true;
  const gBrowser = { async prepareDiscardBrowser() { calls.push("flush"); },
    addTab(_url, options) { calls.push("add"); assert.equal(options.userContextId, 2); return fresh; },
    removeTab(old) { calls.push("close"); old.closing = true; } };
  const e = await routerEnv({ window: { SessionStore: { getTabState() {
    calls.push("state"); return JSON.stringify({ entries: [{ children: [null, { url: "https://example.com/frame" }] }] });
  } } }, gBrowser });
  e.prefs.set("zzrouter.enabled", true);
  assert.equal(await e.h.reopenInContainer(t, 2, null), fresh);
  assert.deepEqual(calls, ["flush", "state", "add", "close"]);
  assert.equal(gBrowser.selectedTab, fresh);
});

test("Router defers loading tabs and retries on top-level network completion", async () => {
  const t = tab(); t.setAttribute("busy", "true");
  let flushed = false;
  const e = await routerEnv({ gBrowser: {
    getTabForBrowser: () => t, prepareDiscardBrowser() { flushed = true; },
  } });
  e.prefs.set("zzrouter.enabled", true);
  assert.equal(await e.h.reopenInContainer(t, 2, null), null);
  assert.equal(flushed, false);
  e.h.progress.onStateChange({}, { isTopLevel: false }, null, 0x40010);
  e.h.progress.onStateChange({}, { isTopLevel: true }, null, 16);
  assert.equal(e.c.timers.size, 0);
  t.removeAttribute("busy");
  e.h.progress.onStateChange({}, { isTopLevel: true }, null, 0x40010);
  assert.equal(e.c.timers.size, 1);
});

async function immediateRouterEnv({ flush = async () => {}, state = { entries: [{}] } } = {}) {
  const c = clock(), delays = new Map(), groups = [], added = [], t = tab();
  t.setAttribute("usercontextid", "1"); t.setAttribute("zen-workspace-id", "source");
  const detach = t => {
    if (t.group) t.group.tabs = t.group.tabs.filter(member => member !== t);
    t.group = null;
  };
  const gBrowser = { tabGroups: groups, tabs: [t], getTabForBrowser: () => t,
    prepareDiscardBrowser: flush, ungroupTab: detach,
    addTabGroup(tabs, { label }) {
      const g = { ...element(), tagName: "tab-group", label, tabs: [], parentElement: { closest: () => null },
        querySelector: () => g.tabs[0] || null, querySelectorAll: () => g.tabs,
        addTabs(tabs) { for (const t of tabs) { detach(t); g.tabs.push(t); t.group = g; } } };
      g.addTabs(tabs); groups.push(g); return g;
    },
    addTab(url, options) {
      const fresh = tab(url); fresh.setAttribute("usercontextid", String(options.userContextId));
      added.push(fresh); return fresh;
    },
    removeTab(t) { detach(t); t.closing = true; },
  };
  const e = await routerEnv({ ...c,
    setTimeout(fn, ms) { const id = c.setTimeout(fn); delays.set(id, ms); return id; },
    clearTimeout(id) { c.clearTimeout(id); delays.delete(id); },
    gBrowser, document: { querySelectorAll: () => groups },
    window: { SessionStore: { getTabState: () => JSON.stringify(state) },
      gZenSpaceRoutingManager: { getAllRoutes: () => [{ openIn: "destination" }], isRouteMatching: () => true },
      gZenWorkspaces: { activeWorkspace: "source", getWorkspaceFromId: uuid => ({ uuid, containerTabId: 2 }),
        moveTabToWorkspace(t, id) { t.setAttribute("zen-workspace-id", id); } } },
  });
  e.prefs.set("zzrouter.enabled", true); e.prefs.set("zzrouter.rules", "example.com > Target");
  const pending = () => [...c.timers.keys()].filter(id => delays.get(id) === 0);
  const tick = async () => {
    for (const id of pending()) { const fn = c.timers.get(id); c.clearTimeout(id); delays.delete(id); fn(); }
    await new Promise(resolve => setImmediate(resolve));
  };
  return { ...e, c, t, groups, added, pending, tick };
}

test("Router leaves a tab in place when its rule names a missing group and creation is off", async () => {
  const e = await immediateRouterEnv();
  e.prefs.set("zzrouter.follow-containers", false);
  await e.h.route(e.t, "navigation");
  const target = e.t.group;
  assert.equal(target.label, "Target");
  e.t.setAttribute("zen-workspace-id", "source");
  e.prefs.set("zzrouter.follow-containers", true);
  e.prefs.set("zzrouter.create-groups", false);
  e.prefs.set("zzrouter.rules", "example.com > Missing");
  e.h.prefObserver.observe(null, "nsPref:changed", "zzrouter.rules");
  assert.equal(e.h.skip(e.t), null, "a drifted tab is routed");
  await e.h.route(e.t, "navigation");
  assert.equal(e.t.group, target, "existing membership kept");
  assert.equal(e.t.getAttribute("zen-workspace-id"), "source", "no workspace move");
  assert.equal(e.added.length, 0, "no container reopen");
  assert.equal(e.groups.length, 1, "nothing created");
});

for(const skipGrouped of [false,true])for(const create of [false,true])
test(`Router explicit workspace route respects grouped=${skipGrouped}, create=${create}`,async()=>{
  const e=await immediateRouterEnv();
  e.prefs.set('zzrouter.follow-containers',false);
  await e.h.route(e.t,'initial');
  const original=e.t.group;
  original.setAttribute('zen-workspace-id','source');
  e.t.setAttribute('zen-workspace-id','source');
  e.prefs.set('zzrouter.skip-grouped',skipGrouped);
  e.prefs.set('zzrouter.create-groups',create);
  await e.h.route(e.t,'explicit route');
  const moves=!skipGrouped && create;
  assert.equal(e.t.getAttribute('zen-workspace-id'),moves?'destination':'source');
  assert.equal(e.t.group===original,!moves);
  assert.equal(e.t.group.label,'Target');
  assert.equal(e.added.length,0,'workspace routing does not reopen the page');
});

test("Router coalesces navigation bursts at 0 ms without resetting or routing an older URL", async () => {
  const e = await immediateRouterEnv();
  e.prefs.set("zzrouter.follow-containers", false);
  e.prefs.set("zzrouter.rules", "example.com > Old\nfinal.example > Final");
  e.h.progress.onLocationChange({}, { isTopLevel: true });
  const first = e.pending(); assert.equal(first.length, 1, "a navigation is routed on the next turn");
  e.t.linkedBrowser.currentURI = tab("https://final.example/page").linkedBrowser.currentURI;
  e.t.label = "Final page";
  e.h.onAttrModified({ target: e.t, detail: { changed: ["label"] } });
  e.h.progress.onStateChange({}, { isTopLevel: true }, null, 0x40010);
  assert.deepEqual(e.pending(), first, "later events retain the original timer");
  await e.tick();
  assert.equal(e.t.group.label, "Final"); assert.equal(e.groups.length, 1);
});

test("Router files busy tabs immediately, excludes their old container vote and finishes despite skip-grouped", async () => {
  let flushes = 0;
  const e = await immediateRouterEnv({ flush: async () => { flushes++; } });
  e.prefs.set("zzrouter.refile-mismatched", false); e.t.setAttribute("busy", "true");
  await e.h.route(e.t, "navigation");
  assert.equal(e.t.group.label, "Target");
  assert.equal(e.t.getAttribute("zen-workspace-id"), "destination");
  assert.equal(e.t.getAttribute("usercontextid"), "1");
  assert.equal(flushes, 0); assert.equal(e.added.length, 0);
  assert.equal(e.h.majorityContext(e.t.group), null, "pending tab cannot establish the destination container");
  const resident = tab(); resident.setAttribute("usercontextid", "0"); e.t.group.tabs.push(resident);
  assert.equal(e.h.majorityContext(e.t.group), 0, "settled container 0 still votes");
  e.t.removeAttribute("busy");
  e.h.progress.onStateChange({}, { isTopLevel: true }, null, 0x40010);
  await e.tick();
  assert.equal(flushes, 1); assert.equal(e.added.length, 1); assert.equal(e.t.closing, true);
  assert.equal(e.added[0].getAttribute("usercontextid"), "2");
  assert.equal(e.added[0].group.label, "Target");
  assert.equal(e.h.skip(e.added[0]), "already in a group");
});

test("Router retains one reroute during session flush without polling or bypassing form protection", async () => {
  const flush = deferred(); let flushes = 0;
  const e = await immediateRouterEnv({ flush: () => { flushes++; return flush.promise; },
    state: { entries: [{}], formdata: { id: { draft: "unsaved" } } } });
  const routing = e.h.route(e.t, "navigation");
  e.h.onAttrModified({ target: e.t, detail: { changed: ["label"] } });
  await e.tick();
  e.h.queueRoute(e.t, "creator"); await e.tick();
  assert.equal(e.pending().length, 0, "in-flight routing must not poll");
  assert.equal(flushes, 1); assert.equal(e.added.length, 0);
  flush.resolve(); await routing;
  assert.equal(e.pending().length, 1, "flush completion retains exactly one reroute");
  await e.tick();
  assert.equal(e.pending().length, 0); assert.equal(e.added.length, 0);
  assert.equal(e.t.closing, undefined); assert.equal(e.t.group.label, "Target");
});

test("Router retries a redirect during session flush without reopening or filing the old URL", async () => {
  const flush = deferred(), e = await immediateRouterEnv({ flush: () => flush.promise });
  e.prefs.set("zzrouter.rules", "example.com > Old\nfinal.example > Final");
  const routing = e.h.route(e.t, "navigation");
  e.t.linkedBrowser.currentURI = tab("https://final.example/page").linkedBrowser.currentURI;
  e.h.progress.onLocationChange({}, { isTopLevel: true }); await e.tick();
  flush.resolve(); await routing;
  assert.equal(e.added.length, 0); assert.equal(e.groups.length, 0); assert.equal(e.pending().length, 1);
  await e.tick();
  assert.equal(e.added.length, 1); assert.equal(e.added[0].linkedBrowser.currentURI.spec, "https://final.example/page");
  assert.equal(e.added[0].group.label, "Final"); assert.equal(e.groups.length, 1);
});

test("Router repairs an already-filed container mismatch without flattening the path", async () => {
  const t = tab(), fresh = tab(); t.setAttribute("usercontextid", "1");
  const root = { ...element(), tagName: "tab-group", label: "Target", parentElement: { closest: () => null },
    querySelector: () => t,
    querySelectorAll: () => [{ getAttribute: () => "2" }] };
  const child = { ...element(), tagName: "tab-group", label: "Manual subgroup", parentElement: { closest: () => root },
    querySelector: () => t,
    addTabs(tabs) { tabs.forEach(t => { t.group = child; }); } };
  t.group = child;
  const e = await routerEnv({ document: { querySelectorAll: () => [root, child] },
    window: { SessionStore: { getTabState: () => JSON.stringify({ entries: [{}] }) } },
    gBrowser: { tabGroups: [root, child], async prepareDiscardBrowser() {}, addTab: () => fresh,
      removeTab(t) { t.closing = true; } },
  });
  e.prefs.set("zzrouter.enabled", true);
  e.prefs.set("zzrouter.rules", "example.com > Target");
  assert.equal(e.h.skip(t), null);
  await e.h.placeInPath(t, ["Target"]);
  assert.equal(fresh.group, child);
  e.prefs.set("zzrouter.follow-containers", false);
  t.closing = false;
  assert.equal(e.h.skip(t), "already in a group");
});

async function initialRouteEnv() {
  const t = tab("about:blank"), fresh = tab(), calls = [], removed = [];
  t.setAttribute("usercontextid", "1"); t.selected = true;
  const dest = { isRouteFound: true, userContextId: 2, targetRoute: "destination" };
  const context = { currentWindowGlobal: { isInitialDocument: true }, embedderElement: t.linkedBrowser };
  const channel = { URI: { spec: "https://example.com/target" }, requestMethod: "GET",
    loadInfo: { externalContentPolicyType: 6, browsingContext: context, triggeringPrincipal: { web: true } },
    referrerInfo: { referrer: "https://source.example/" },
    QueryInterface() { return this; }, cancel() { calls.push("cancel"); },
  };
  const w = { SessionStore: { isTabRestoring: () => false },
    gZenSpaceRoutingManager: { onBeforeAddTab: () => dest },
    gZenWorkspaces: { moveTabToWorkspace(t, ws) { t.setAttribute("zen-workspace-id", ws); } },
  };
  const gBrowser = { getTabForBrowser: b => b === t.linkedBrowser ? t : null,
    addTab(url, options) { calls.push({ url, options }); return fresh; },
    removeTab(t) { removed.push(t); t.closing = true; },
  };
  const e = await routerEnv({ window: w, gBrowser });
  e.prefs.set("zzrouter.enabled", true);
  return { ...e, w, gBrowser, t, fresh, calls, removed, dest, context, channel,
    observe: () => e.h.initialRequest.observe(channel) };
}

test("Router applies native rules to first requests before a page can create session state", async () => {
  for (const [url, ctx] of [["https://github.com/project", 2], ["https://nexusmods.com/mod", 3], ["https://example.org/", 0]]) {
    const e = await initialRouteEnv();
    e.channel.URI.spec = url; e.dest.userContextId = ctx;
    e.observe();
    assert.equal(e.calls[0].url, url);
    assert.equal(e.calls[0].options.userContextId, ctx);
    assert.equal(e.calls[0].options.triggeringPrincipal, e.channel.loadInfo.triggeringPrincipal);
    assert.equal(e.calls[0].options.referrerInfo, e.channel.referrerInfo);
    assert.equal(e.calls[1], "cancel");
    assert.equal(e.fresh.getAttribute("zen-workspace-id"), "destination");
    assert.equal(e.gBrowser.selectedTab, e.fresh);
    assert.deepEqual(e.removed, [e.t]);
  }
});

test("Router first-request routing excludes existing/restoring/foreign tabs and opt-outs", async () => {
  const exclusions = [
    e => e.context.currentWindowGlobal.isInitialDocument = false,
    e => e.w.SessionStore.isTabRestoring = () => true,
    e => e.context.embedderElement = {},
    e => e.channel.loadInfo.externalContentPolicyType = 7,
    e => e.t.pinned = true,
    e => e.t.setAttribute("zen-glance-tab", "true"),
    e => e.t.setAttribute("split-view", "true"),
    e => e.prefs.set("zzrouter.enabled", false),
    e => e.prefs.set("zzrouter.follow-containers", false),
    e => { e.t.group = {}; e.prefs.set("zzrouter.refile-mismatched", false); },
    e => e.dest.isRouteFound = false,
    e => e.dest.userContextId = 1,
    e => e.dest.userContextId = -1,
    e => e.h.retire(),
  ];
  for (const exclude of exclusions) {
    const e = await initialRouteEnv(); exclude(e); e.observe();
    assert.deepEqual(e.calls, [], String(exclude));
    assert.deepEqual(e.removed, []);
  }
});

test("Router follows an initial unmatched GET into a matched redirect before document commit", async () => {
  const e = await initialRouteEnv();
  e.channel.URI.spec = "https://source.example/start";
  e.channel.originalURI = { spec: e.channel.URI.spec };
  e.dest.isRouteFound = false; e.t.setAttribute("busy", "true"); e.observe();
  assert.deepEqual(e.calls, []);
  e.context.currentWindowGlobal.isInitialDocument = false;
  e.h.progress.onLocationChange(e.t.linkedBrowser, { isTopLevel: true });
  e.h.progress.onStateChange(e.t.linkedBrowser, { isTopLevel: true }, null, 0x40010);
  e.channel.URI.spec = "https://github.com/project"; e.dest.isRouteFound = true; e.observe();
  assert.equal(e.calls[0].url, "https://github.com/project");
  assert.equal(e.calls[0].options.userContextId, 2);
  assert.equal(e.calls[1], "cancel"); assert.deepEqual(e.removed, [e.t]);
});

test("Router rejects redirect-chain reuse by another original URL or a loaded document", async () => {
  const exclusions = [
    e => e.channel.originalURI.spec = "https://unrelated.example/start",
    e => e.t.linkedBrowser.currentURI = tab("https://already-loaded.example/").linkedBrowser.currentURI,
  ];
  for (const exclude of exclusions) {
    const e = await initialRouteEnv();
    e.channel.originalURI = { spec: e.channel.URI.spec }; e.dest.isRouteFound = false; e.observe();
    e.context.currentWindowGlobal.isInitialDocument = false;
    e.channel.URI.spec = "https://github.com/project"; e.dest.isRouteFound = true; exclude(e); e.observe();
    assert.deepEqual(e.calls, [], String(exclude)); assert.deepEqual(e.removed, []);
  }
});

test("Router forgets initial redirect chains after document commit or completed network load", async () => {
  for (const event of ["location", "stop"]) {
    const e = await initialRouteEnv();
    e.channel.originalURI = { spec: e.channel.URI.spec }; e.dest.isRouteFound = false; e.observe();
    e.context.currentWindowGlobal.isInitialDocument = false;
    if (event === "location") {
      e.t.linkedBrowser.currentURI = tab("https://committed.example/").linkedBrowser.currentURI;
      e.h.progress.onLocationChange(e.t.linkedBrowser, { isTopLevel: true });
    } else e.h.progress.onStateChange(e.t.linkedBrowser, { isTopLevel: true }, null, 0x40010);
    e.t.linkedBrowser.currentURI = tab("about:blank").linkedBrowser.currentURI;
    e.channel.URI.spec = "https://github.com/project"; e.dest.isRouteFound = true; e.observe();
    assert.deepEqual(e.calls, [], event); assert.deepEqual(e.removed, []);
  }
});

test("Router leaves POSTs, form submissions and their GET redirects untouched", async () => {
  for (const method of ["POST", "GET"]) {
    const e = await initialRouteEnv();
    e.channel.originalURI = { spec: e.channel.URI.spec };
    e.channel.requestMethod = method;
    e.channel.loadInfo.isFormSubmission = method === "GET";
    e.observe();
    e.channel.requestMethod = "GET"; e.channel.loadInfo.isFormSubmission = false;
    e.channel.URI.spec = "https://github.com/project";
    e.context.currentWindowGlobal.isInitialDocument = false;
    e.observe();
    assert.deepEqual(e.calls, []);
  }
});

test("Router keeps the first request when replacement fails or closing is vetoed", async () => {
  for (const fail of ["creation", "veto"]) {
    const e = await initialRouteEnv();
    if (fail === "creation") e.gBrowser.addTab = () => null;
    else e.gBrowser.removeTab = t => e.removed.push(t);
    e.observe();
    assert.ok(!e.calls.includes("cancel"));
    assert.deepEqual(e.removed, fail === "veto" ? [e.t, e.fresh] : []);
  }
});

test("Groupflow ignores split groups in dirty refreshes and refreshes on enabling favicons", async () => {
  const c = clock(); let writes = 0;
  const g = { ...element(), tagName: "tab-group", style: { removeProperty() { writes++; } } };
  g.setAttribute("split-view-group", "true");
  const h = await load("groupflow", "schedule, prefVarObserver", { ...c, window: {},
    Services: { prefs: { getBoolPref: (_k, d) => d, getPrefType: () => 0 } },
    document: { documentElement: element() }, gBrowser: {},
  });
  h.schedule({ target: { tagName: "tab", group: g } });
  [...c.timers.values()][0](); c.timers.clear(); assert.equal(writes, 0);
  h.prefVarObserver.observe(null, null, "zzgroup.favicons"); assert.equal(c.timers.size, 1);
});

test("Groupflow uses the restored tab favicon and gives iconless groups a folder fallback", async () => {
  const t = tab("http://example.com/specific-page");
  t.matches = name => name === "tab";
  t.setAttribute("image", "data:image/png;base64,YQ==");
  const styles = new Map();
  const g = { ...element(), tagName: "tab-group", groupContainer: { children: [t] },
    style: { setProperty: (k, v) => styles.set(k, v), getPropertyValue: k => styles.get(k) || "",
      removeProperty: k => styles.delete(k) } };
  const h = await load("groupflow", "refreshGroup", { window: {}, gBrowser: { getIcon: () => null },
    Services: { prefs: { getBoolPref: (_k, d) => d, getStringPref: (_k, d) => d } },
    getComputedStyle: () => ({ getPropertyValue: () => "" }), CSS: { supports: () => false },
  });
  h.refreshGroup(g);
  assert.equal(styles.get("--zzgf-icon"), 'url("data:image/png;base64,YQ==")');
  g.groupContainer.children = [];
  h.refreshGroup(g);
  assert.equal(styles.get("--zzgf-icon"), 'url("chrome://browser/skin/zen-icons/folder.svg")');
});

test("Groupflow container accent counts descendants, resolves ties and clears missing colours", async () => {
  const a = tab(), b = tab(), c = tab();
  a.setAttribute("usercontextid", "1");
  b.setAttribute("usercontextid", "2"); c.setAttribute("usercontextid", "2");
  const styles = new Map();
  const colours = { 1: "#00f", 2: "#f00" };
  const g = { ...element(), tabs: [a, b, c], style: {
    setProperty: (k, v) => styles.set(k, v), getPropertyValue: k => styles.get(k) || "",
    removeProperty: k => styles.delete(k) } };
  const h = await load("groupflow", "refreshGroup", { window: {}, gBrowser: {},
    Services: { prefs: { getIntPref: k => k === "zzgroup.color-source" ? 3 : 0,
      getBoolPref: () => false, getStringPref: (_k, d) => d } },
    getComputedStyle: t => ({ color: "#123456", getPropertyValue: () => colours[t.getAttribute("usercontextid")] || "" }),
    CSS: { supports: (_p, v) => /^#[0-9a-f]+$/i.test(v) },
  });
  h.refreshGroup(g); assert.equal(styles.get("--zzgf-container-color"), "#f00");
  g.tabs = [a, b]; h.refreshGroup(g); assert.equal(styles.get("--zzgf-container-color"), "#00f");
  colours[1] = "currentColor";
  h.refreshGroup(g); assert.equal(styles.get("--zzgf-container-color"), "#123456", "gray uses the tab foreground, not the folder label");
  g.tagName = "zen-folder"; g.isZenFolder = true;
  styles.delete("--zzgf-icon");
  h.refreshGroup(g); assert.equal(styles.get("--zzgf-container-color"), "#123456");
  assert.ok(!styles.has("--zzgf-icon"), "native folders retain their own icons");
  a.setAttribute("usercontextid", "0"); h.refreshGroup(g); assert.ok(!styles.has("--zzgf-container-color"));
  g.tabs = []; h.refreshGroup(g); assert.ok(!styles.has("--zzgf-container-color"));
});

test("Groupflow derives a solid gradient accent, prefers native colours and clears invalid values", async () => {
  for (const atg of [true, false]) {
    const saved = { group: { gradientColors: [null, { c: "invalid" }, { c: [0, NaN, 0] },
      { c: [0, 0] }, { c: [51, 102, 153] }, { c: "#0000ff" }] } };
    const styles = new Map();
    const group = { ...element(), id: "group", tagName: "tab-group", style: {
      getPropertyValue: key => styles.get(key) || "", setProperty: (key, value) => styles.set(key, value),
      removeProperty: key => styles.delete(key) } };
    let native = "linear-gradient(red, blue)";
    const h = await load("groupflow", "refreshAll, setColors(value) { savedGroupColors = value; }", {
      window: atg ? { advancedTabGroups: { savedColors: saved } } : {}, gBrowser: {},
      document: { querySelectorAll: () => [group] },
      Services: { prefs: { getBoolPref: () => false, getStringPref: (_k, d) => d } },
      getComputedStyle: () => ({ getPropertyValue: () => native }),
      CSS: { supports: (property, value) => property === "background-image"
        ? /^(?:linear|radial|conic)-gradient\(.+\)$/.test(value)
        : /^(?:#[0-9a-f]{6}|rgb\(\d+ \d+ \d+\))$/i.test(value) },
    });
    if (!atg) h.setColors(saved);
    h.refreshAll(); assert.equal(styles.get("--zzgf-group-color"), "rgb(51 102 153)");
    if (atg) {
      assert.equal(styles.get("--zzgf-saved-background"), native, "ATG's complete gradient remains available");
      assert.equal(group.hasAttribute("zzgf-saved-gradient"), true);
    }
    saved.group.gradientColors = [{ c: "#ff0000" }];
    h.refreshAll(); assert.equal(styles.get("--zzgf-group-color"), "#ff0000");
    native = "#00ff00";
    h.refreshAll(); assert.equal(styles.get("--zzgf-group-color"), "#00ff00", "native colour beats old saved gradient");
    assert.equal(styles.has("--zzgf-saved-background"), false);
    assert.equal(group.hasAttribute("zzgf-saved-gradient"), false);
    native = "linear-gradient(red, blue)";
    saved.group.gradientColors = [{ c: "invalid" }];
    h.refreshAll(); assert.ok(!styles.has("--zzgf-group-color"), "invalid colours leave the CSS fallback available");
  }
});

test("Router restores a missing avatar for a cached creator without rerouting or clearing history", async () => {
  const t = tab("https://www.youtube.com/watch?v=video");
  const parent = { ...element(), tagName: "tab-group", label: "Youtube", tabs: [t], querySelector: () => t };
  const child = { ...element(), tagName: "tab-group", label: "Channel", tabs: [t], querySelector: () => t, parentElement: { closest: () => parent } };
  const refreshes = []; let opened = 0;
  const e = await routerEnv({ gBrowser: { tabGroups: [parent, child], tabs: [t] },
    document: { querySelectorAll: selector => selector.startsWith("tab-group") ? [parent, child] : [t] },
    window: { Groupflow: { refresh(defer) { refreshes.push(defer); } } },
    createImageBitmap: async () => ({ width: 64, height: 64, close() {} }),
    OffscreenCanvas: class {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return { arrayBuffer: async () => new Uint8Array([1]).buffer }; }
    }, btoa: s => Buffer.from(s).toString("base64") });
  const open = e.NetUtil.open;
  e.NetUtil.open = (...args) => { opened++; open(...args); };
  e.prefs.set("zzrouter.enabled", true);
  const key = "https://www.youtube.com/@channel";
  child.setAttribute("data-zzrouter-subject", key);
  child.setAttribute("data-zzrouter-picture", key);
  child.setAttribute("data-zzrouter-context", "0");
  e.prefs.set("zzrouter.creators", JSON.stringify({ "0:video": { key, label: "Channel" }, ["0:" + key]: { key, label: "Channel" } }));
  e.prefs.set("zzrouter.avatars", JSON.stringify({ ["0:" + key]: { d: null, s: "round" } }));
  e.h.refreshPictures(); assert.equal(opened, 1);
  e.answer("<meta content='https://yt3.googleusercontent.com/avatar.png?a=1&amp;b=2' property='og:image'>");
  e.answer("image bytes"); await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened, 2); assert.deepEqual(refreshes, [true]);
  assert.equal(child.getAttribute("data-zzrouter-icon"), "data:image/webp;base64,AQ==");
  assert.equal(e.h.creatorMap().get("0:video").label, "Channel");
  assert.equal(e.c.timers.size, 1, "one coalesced picture persistence; no route timer");
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); }
  assert.equal(e.c.timers.size, 0);
  e.h.refreshPictures(); assert.equal(opened, 2, "reuse successful avatar");
  e.h.forgetAll(); assert.equal(opened, 2, "history purge must not start recovery");
  assert.deepEqual(refreshes, [true, false], "history purge must remove rendered icons immediately");
});

test("Router retries missing metadata after six hours, not every ten minutes, without persisting a permanent null avatar", async () => {
  let now = 1000000, opened = 0;
  const e = await routerEnv({ Date: { now: () => now } });
  const open = e.NetUtil.open;
  e.NetUtil.open = (...args) => { opened++; open(...args); };
  e.h.fetchSectionIcon("Channel", "https://www.youtube.com/@channel", 2, "round");
  e.answer("<title>Consent</title>");
  assert.equal(e.h.iconMap().size, 0);
  e.h.fetchSectionIcon("Channel", "https://www.youtube.com/@channel", 2, "round");
  assert.equal(opened, 1);
  now += 600000;
  e.h.fetchSectionIcon("Channel", "https://www.youtube.com/@channel", 2, "round");
  assert.equal(opened, 1, "a failing site gets no repeat request every ten minutes");
  now += 6 * 60 * 60 * 1000;
  e.h.fetchSectionIcon("Channel", "https://www.youtube.com/@channel", 2, "round");
  assert.equal(opened, 2); e.h.cancelLookups();
});

test("Groupflow parent click alternates the subfolders directly under it without collapsing the parent", async () => {
  let menuClosed = 0;
  const h = await load("groupflow", "toggleSubgroups", {
    window: {}, gBrowser: { tabGroupMenu: { close() { menuClosed++; } } },
  });
  const writes = [];
  function group(name, collapsed = false, split = false, parent = null) {
    return { hasAttribute: () => split, matches: () => true, contains: () => false,
      parentElement: { closest: () => parent },
      get collapsed() { return collapsed; },
      set collapsed(value) { writes.push([name, value]); collapsed = value; } };
  }
  const root = group("root"), child = group("child", false, false, root), grandchild = group("grandchild", true, false, child);
  const split = group("split", false, true, root);
  root.querySelectorAll = () => [child, grandchild, split];
  let prevented = 0, stopped = 0;
  const event = { button: 0, target: { closest: selector =>
    selector === ".tab-group-label-container" ? { parentElement: root } : null },
    preventDefault() { prevented++; }, stopPropagation() { stopped++; } };
  h.toggleSubgroups(event);
  assert.deepEqual(writes, [["child", true], ["root", false]], "a subfolder's own subfolders keep their state");
  assert.equal(split.collapsed, false);
  writes.length = 0;
  h.toggleSubgroups(event);
  assert.deepEqual(writes, [["child", false], ["root", false]]);
  assert.equal(grandchild.collapsed, true, "and stay folded until clicked themselves");
  assert.equal(prevented, 2); assert.equal(stopped, 2);
  assert.equal(menuClosed, 2);
});

test("Groupflow bulk collapse folds the selected path too and still alternates without changing selection", async () => {
  const firstTab = {}, secondTab = {};
  const gBrowser = { selectedTab: firstTab, tabGroupMenu: { close() {} } };
  const h = await load("groupflow", "toggleSubgroups", { window: {}, gBrowser });
  const root = { collapsed: false, matches: () => true, hasAttribute: () => false,
    parentElement: { closest: () => null }, querySelectorAll: () => [child, grandchild, sibling] };
  const child = { collapsed: false, hasAttribute: () => false, contains: tab => tab === firstTab, parentElement: { closest: () => root } };
  const grandchild = { ...child, parentElement: { closest: () => child } };
  const sibling = { collapsed: false, hasAttribute: () => false, contains: tab => tab === secondTab, parentElement: { closest: () => root } };
  const event = { button: 0, target: { closest: selector =>
    selector === ".tab-group-label-container" ? { parentElement: root } : null },
    preventDefault() {}, stopPropagation() {} };
  const state = () => [root, child, grandchild, sibling].map(group => group.collapsed);

  h.toggleSubgroups(event);
  assert.deepEqual(state(), [false, true, false, true]);
  h.toggleSubgroups(event);
  assert.deepEqual(state(), [false, false, false, false]);

  gBrowser.selectedTab = secondTab;
  h.toggleSubgroups(event);
  assert.deepEqual(state(), [false, true, false, true]);
  h.toggleSubgroups(event);
  assert.deepEqual(state(), [false, false, false, false]);
  assert.equal(gBrowser.selectedTab, secondTab);
});

test("Groupflow leaves nested and leaf headers, controls and other mouse buttons to Zen", async () => {
  const h = await load("groupflow", "toggleSubgroups", { window: {} });
  for (const kind of ["nested", "leaf", "split", "control", "right", "prevented", "outside"]) {
    const group = { matches: () => true, hasAttribute: () => kind === "split",
      parentElement: { closest: () => kind === "nested" ? {} : null }, querySelectorAll: () => [] };
    h.toggleSubgroups({ button: kind === "right" ? 2 : 0, defaultPrevented: kind === "prevented",
      target: { closest: selector => selector === ".tab-group-label-container"
        ? kind === "outside" ? null : { parentElement: group } : kind === "control" ? {} : null },
      preventDefault() { assert.fail(kind + " was intercepted"); },
      stopPropagation() { assert.fail(kind + " was intercepted"); } });
  }
});

async function collapsedVisibilityEnv() {
  const prefs = new Map([["zzgroup.collapse-keep-last-used", true]]), prefObservers = new Map();
  const tabs = [], groups = [], microtasks = [], w = element();
  let observer, invalidations = 0;
  const workspace = { hasCollapsedPinnedTabs: false, collapsiblePins: { activeTabs: [] } };
  const groupMatches = (group, selector) => selector.split(", ").some(part =>
    part.startsWith(group.tagName) && (!part.includes("[collapsed]") || group.collapsed) &&
    (!part.includes(":not([split-view-group])") || !group.hasAttribute("split-view-group")));
  class Group {
    constructor(parent = null, folder = false) {
      Object.assign(this, element(), { group: parent, tagName: folder ? "zen-folder" : "tab-group" });
      this.parentElement = { closest: selector => this.group?.closest(selector) ?? null };
      groups.push(this);
    }
    get tabs() { return tabs.filter(tab => { for (let g = tab.group; g; g = g.group) if (g === this) return true; return false; }); }
    get collapsed() { return this.hasAttribute("collapsed"); }
    set collapsed(value) { this.toggleAttribute("collapsed", value); }
    closest(selector) { for (let g = this; g; g = g.group) if (groupMatches(g, selector)) return g; return null; }
    querySelector(selector) { return this.tabs.find(tab => tab.matches(selector)) ?? null; }
    get visible() { for (let g = this.group; g; g = g.group) if (g.collapsed) return false; return !(this.pinned && workspace.hasCollapsedPinnedTabs); }
  }
  class Tab {
    constructor(group, lastSeenActive = 0, pending = false) {
      Object.assign(this, element(), { group, lastSeenActive, tagName: "tab" });
      this.toggleAttribute("pending", pending); tabs.push(this);
    }
    get selected() { return this.hasAttribute("selected"); }
    get multiselected() { return this.hasAttribute("multiselected"); }
    get hidden() { return this.hasAttribute("hidden"); }
    get pinned() { return this.hasAttribute("pinned"); }
    get isOpen() { return this.isConnected && !this.closing; }
    closest(selector) { return this.group?.closest(selector) ?? null; }
    matches(selector) { return selector.startsWith(".tabbrowser-tab") && (!selector.includes("[zzgf-visible]") || this.hasAttribute("zzgf-visible")); }
    get visible() {
      if (!this.isOpen || this.hidden || this.hasAttribute("zen-empty-tab")) return false;
      if (this.selected || this.multiselected) return true;
      for (let g = this.group; g; g = g.group) if (g.collapsed && !g.activeTabs?.includes(this)) return false;
      return !(this.pinned && !this.hasAttribute("zen-essential") && workspace.hasCollapsedPinnedTabs &&
        !workspace.collapsiblePins.activeTabs.includes(this));
    }
  }
  const originals = [Tab, Group].map(type => Object.getOwnPropertyDescriptor(type.prototype, "visible").get);
  const h = await load("groupflow", "startCollapsedVisibility", {
    window: w, customElements: { get: name => name === "tabbrowser-tab" ? Tab : Group },
    document: { querySelectorAll: selector => selector.startsWith(".tabbrowser-tab")
      ? tabs.filter(tab => tab.matches(selector)) : groups.filter(group => groupMatches(group, selector)) },
    gBrowser: { tabContainer: { _invalidateCachedVisibleTabs() { invalidations++; } } },
    gZenWorkspaces: { activeWorkspaceElement: workspace }, queueMicrotask: fn => microtasks.push(fn),
    MutationObserver: class {
      constructor(callback) { observer = this; this.callback = callback; }
      observe() {} disconnect() { this.disconnected = true; }
    },
    // These cases cover the optional last-used retention; the default is tested separately.
    Services: { prefs: { getBoolPref: (k, d) => prefs.has(k) ? prefs.get(k) : d, getIntPref: (k, d) => prefs.has(k) ? prefs.get(k) : d,
      addObserver: (k, fn) => prefObservers.set(k, fn), removeObserver: k => prefObservers.delete(k) } },
  });
  return { h, w, tabs, groups, Tab, Group, originals, workspace, microtasks, prefs,
    notify(k) { const fn = prefObservers.get(k); (typeof fn === "function" ? fn : fn?.observe?.bind(fn))?.(null, "nsPref:changed", k); },
    get observer() { return observer; }, get invalidations() { return invalidations; },
    flush() { while (microtasks.length) microtasks.shift()(); },
    changed(tab) { observer.callback([{ target: tab }]); },
  };
}

test("Groupflow collapsed folders retain loaded tabs and one last-used tab per subtree", async () => {
  const e = await collapsedVisibilityEnv(), root = new e.Group(), child = new e.Group(root), sibling = new e.Group(root, true);
  root.collapsed = child.collapsed = sibling.collapsed = true;
  const older = new e.Tab(child, 10, true), loaded = new e.Tab(child, 20), last = new e.Tab(child, 30, true);
  const otherLast = new e.Tab(sibling, 40, true), otherOld = new e.Tab(sibling, 5, true);
  const direct = new e.Tab(root, 50, true);
  const cleanup = e.h.startCollapsedVisibility();
  assert.deepEqual(e.tabs.map(tab => tab.visible), [false, true, true, true, false, true]);
  assert.deepEqual(e.tabs.map(tab => tab.getAttribute("aria-hidden")), ["true", undefined, undefined, undefined, "true", undefined]);
  assert.equal(child.visible, true); assert.equal(sibling.visible, true);
  const refold = g => { e.w.fire("TabGroupCollapse", { type: "TabGroupCollapse", target: g }); e.flush(); };
  loaded.setAttribute("pending", "true"); e.changed(loaded); e.flush();
  assert.equal(loaded.visible, true, "a tab showing keeps showing when it unloads");
  refold(child);
  assert.equal(loaded.visible, false, "folding the folder again decides afresh");
  loaded.removeAttribute("pending"); e.changed(loaded); e.flush();
  assert.equal(loaded.visible, true, "restoring a background tab reveals it");
  loaded.setAttribute("discarded", "true"); e.changed(loaded); e.flush();
  refold(child);
  assert.equal(loaded.visible, false, "explicit discard remains unloaded without pending");
  loaded.removeAttribute("discarded"); e.changed(loaded); e.flush();
  older.setAttribute("selected", "true"); older.lastSeenActive = last.lastSeenActive = 60;
  e.w.fire("TabSelect", { type: "TabSelect", target: older }); older.removeAttribute("selected");
  e.w.fire("TabSelect", { type: "TabSelect", target: new e.Tab(null) }); e.flush();
  refold(child);
  assert.equal(older.visible, true); assert.equal(last.visible, false, "same-tick select-away retains the selected winner despite equal timestamps");
  older.group = sibling; e.w.fire("TabGrouped"); e.flush(); refold(sibling);
  assert.equal(last.visible, true, "moving the last-used tab recomputes its former group");
  assert.equal(otherLast.visible, false); assert.equal(older.visible, true);
  older.closing = true; e.w.fire("TabClose"); e.flush(); refold(sibling);
  assert.equal(older.visible, false); assert.equal(otherLast.visible, true, "closing recomputes the destination group");
  cleanup();
});

test("Groupflow keeps last-used tabs by default and preserves explicit false", async () => {
  const e = await collapsedVisibilityEnv(), root = new e.Group(), child = new e.Group(root);
  e.prefs.delete("zzgroup.collapse-keep-last-used");
  root.collapsed = child.collapsed = true;
  const loaded = new e.Tab(child, 10), last = new e.Tab(child, 30, true);
  last.setAttribute("visuallyselected", "true"); // native restored pin may retain its old paint state
  const cleanup = e.h.startCollapsedVisibility();
  assert.deepEqual([loaded.visible, last.visible], [true, true]);
  e.prefs.set("zzgroup.collapse-keep-last-used", false); e.notify("zzgroup.collapse-keep-last-used"); e.flush();
  assert.equal(last.visible, false, "explicit false stays off, decided afresh when the setting changes");
  assert.equal(last.hasAttribute("visuallyselected"), true, "native paint state remains native-owned");
  last.setAttribute("selected", "true"); e.w.fire("TabSelect", {target:last}); e.flush();
  assert.equal(last.visible, true, "actual selection still keeps a pending row");
  cleanup();
});

test("Groupflow keeps hidden, closing and placeholder rows excluded while preserving split and pin rules", async () => {
  const e = await collapsedVisibilityEnv(), root = new e.Group(), child = new e.Group(root), split = new e.Group(root);
  root.collapsed = true; split.setAttribute("split-view-group", "true");
  const hidden = new e.Tab(child, 1), closing = new e.Tab(child, 2), empty = new e.Tab(child, 3);
  const last = new e.Tab(child, 4, true), multi = new e.Tab(child, 0, true);
  hidden.setAttribute("hidden", "true"); closing.closing = true; empty.setAttribute("zen-empty-tab", "true");
  multi.setAttribute("multiselected", "true");
  const member = new e.Tab(split, 5), peer = new e.Tab(split, 0, true);
  const wrapper = { ...element(), tabs: [member, peer] }; member.splitview = peer.splitview = wrapper;
  wrapper.setAttribute("aria-hidden", "true");
  const cleanup = e.h.startCollapsedVisibility();
  assert.deepEqual([hidden, closing, empty].map(tab => tab.visible), [false, false, false]);
  assert.equal(last.visible, true); assert.equal(multi.visible, true);
  assert.equal(member.visible, true); assert.equal(peer.visible, true); assert.equal(wrapper.hasAttribute("aria-hidden"), false);
  peer.setAttribute("hidden", "true"); e.changed(peer); e.flush();
  assert.equal(peer.visible, false); assert.equal(member.visible, true);
  assert.equal(wrapper.hasAttribute("aria-hidden"), false, "hidden split peer cannot hide the visible member from accessibility");
  last.setAttribute("pinned", "true"); e.workspace.hasCollapsedPinnedTabs = true;
  assert.equal(last.visible, false, "folder visibility cannot bypass collapsed pinned sections");
  last.setAttribute("zen-essential", "true"); assert.equal(last.visible, true);
  last.group = null; assert.equal(last.visible, true, "ungrouped tabs retain native visibility");
  cleanup();
});

test("Groupflow coalesces visibility updates and retires queued work, attributes and owned getters", async () => {
  const e = await collapsedVisibilityEnv(), root = new e.Group(); root.collapsed = true;
  const tab = new e.Tab(root, 1), cleanup = e.h.startCollapsedVisibility();
  assert.equal(e.invalidations, 1);
  e.w.fire("TabSelect"); e.w.fire("TabGroupCollapse"); e.changed(tab);
  assert.equal(e.microtasks.length, 1); e.flush(); assert.equal(e.invalidations, 2);
  e.changed(tab); cleanup(); const invalidations = e.invalidations; e.flush();
  assert.equal(e.invalidations, invalidations); assert.equal(e.observer.disconnected, true);
  assert.equal(tab.hasAttribute("zzgf-visible"), false); assert.equal(tab.getAttribute("aria-hidden"), "true");
  assert.deepEqual([e.Tab, e.Group].map(type => Object.getOwnPropertyDescriptor(type.prototype, "visible").get), e.originals);
  e.w.fire("TabSelect"); assert.equal(e.microtasks.length, 0);
  const laterGetter = () => true, cleanupAgain = e.h.startCollapsedVisibility();
  Object.defineProperty(e.Tab.prototype, "visible", { configurable: true, get: laterGetter });
  cleanupAgain();
  assert.equal(Object.getOwnPropertyDescriptor(e.Tab.prototype, "visible").get, laterGetter, "retirement preserves a later mod's getter");
});

async function groupflowStartupEnv() {
  const c = clock(), w = browser(), ready = deferred(), groups = [], writes = [];
  w.gZenStartup = { promiseInitialized: ready.promise };
  // These cases exercise the existing ATG coexistence path; the native smoke
  // check covers Groupflow's standalone controller and its persisted state.
  w.advancedTabGroups = {};
  // elementFromPoint answers with whatever the test last put under the pointer.
  const document = { documentElement: element(), hit: null, elementFromPoint() { return this.hit; }, getElementById: () => null,
    querySelector: () => null, querySelectorAll: selector => groups.filter(g => selector.split(", ").includes(g.tagName)) };
  const gNavToolbox = { ...element(), contains: () => true };
  const gBrowser = { tabGroups: groups, selectedTab: { label: "selected tab", getBoundingClientRect: () => ({ top: 0, height: 0 }) },
    tabContainer: { ...element(), _invalidateCachedVisibleTabs() {} } };
  class StartupTab { get visible() { return true; } }
  class StartupGroup { get visible() { return true; } }
  const customElements = { get: name => name === "tabbrowser-tab" ? StartupTab : StartupGroup };
  const stored = new Map();
  const SessionStore = { getCustomWindowValue: (_w, k) => stored.get(k) || "",
    setCustomWindowValue: (_w, k, v) => stored.set(k, v) };
  const Services = { prefs: {
    getBoolPref: () => false, getPrefType: () => 0,
    addObserver() {}, removeObserver() {},
  } };
  function group(name, { parent = null, folder = false, collapsed = false, split = false } = {}) {
    const g = { ...element(), tagName: folder ? "zen-folder" : "tab-group",
      id: name, label: name, tabs: [], closest: selector => selector.startsWith("zen-library") ? null : { id: "workspace" },
      isZenFolder: folder, parentElement: { closest: () => parent },
      get collapsed() { return collapsed; },
      set collapsed(value) { writes.push(name); collapsed = value; },
    };
    if (split) g.setAttribute("split-view-group", "true");
    groups.push(g);
    return g;
  }
  async function inject() {
    const h = await load("groupflow", "start, schedule, prefVarObserver", {
      ...c, window: w, document, gBrowser, gNavToolbox, Services, SessionStore, customElements, queueMicrotask,
      gZenWorkspaces: {}, MutationObserver: class { observe() {} disconnect() {} },
      ResizeObserver: class { observe() {} disconnect() {} },
      getComputedStyle: el => el?.computed ?? { getPropertyValue: () => "" }, CSS: { supports: () => false },
      requestAnimationFrame: fn => w.requestAnimationFrame?.(fn) ?? 0, cancelAnimationFrame() {},
      performance: { now: () => 0 },
    });
    h.start();
    return h;
  }
  function tick() {
    for (const [id, fn] of [...c.timers]) { c.clearTimeout(id); fn(); }
  }
  return { c, w, ready, group, groups, writes, inject, tick, gBrowser, gNavToolbox, document, Services };
}

test("Groupflow keeps tab-switch scrolling off group connector gutters only", async () => {
  const e = await groupflowStartupEnv();
  let enabled = true;
  e.Services.prefs.getBoolPref = (k, d) => k === "zzgroup.connector-scroll" ? enabled : d;
  await e.inject();
  const container = groupMatches => ({ classList: { contains: c => c === "tab-group-container" },
    parentElement: { matches: () => groupMatches } });
  const wheel = target => { let stopped = false; e.document.hit = target;
    e.gBrowser.tabContainer.fire("DOMMouseScroll", { target, stopPropagation() { stopped = true; } });
    return stopped; };
  assert.equal(wheel(container(true)), true, "gutter beside a group's rows scrolls the list");
  assert.equal(wheel(container(false)), false, "split-view wrappers keep native handling");
  assert.equal(wheel({ classList: { contains: () => false } }), false, "tabs still switch");
  enabled = false;
  assert.equal(wheel(container(true)), false, "the setting turns it off");
  enabled = true;
  e.w.__zzgroupInstance.retire();
  assert.equal(wheel(container(true)), false, "retirement removes the listener");
});

test("Groupflow pointer gutters measure only their workspace and wheel bursts follow the current hit", async () => {
  const e = await groupflowStartupEnv();
  e.Services.prefs.getBoolPref = (_k, fallback) => fallback;
  await e.inject();
  const reads = { first: 0, second: 0, copy: 0, document: 0 }, frames = [];
  const box = (name, library = false) => ({
    parentElement: { parentElement: { closest: () => null } },
    closest: selector => selector.startsWith("zen-library") && library ? {} : null,
    getBoundingClientRect() { reads[name]++; return { top: 100, bottom: 300, left: 30 }; },
    computed: { paddingLeft: "8px" },
  });
  // Inactive spaces can keep the same on-screen geometry in Zen, so reading
  // their boxes first can also select a folder from the wrong workspace.
  const firstBox = box("first"), secondBox = box("second"), copyBox = box("copy", true);
  const first = { querySelectorAll: () => [firstBox] }, second = { querySelectorAll: () => [secondBox] };
  const library = { querySelectorAll: () => [copyBox] };
  const hit = (workspace, row = false) => ({
    closest: selector => selector === "zen-workspace" ? workspace
      : row && selector.includes("toolbarbutton") ? {} : null,
  });
  const firstHit = hit(first), secondHit = hit(second), outside = hit(null);
  e.document.querySelectorAll = () => { reads.document++; return [secondBox, copyBox, firstBox]; };
  e.gBrowser.tabContainer.contains = () => true;
  e.w.requestAnimationFrame = fn => frames.push(fn);
  let screen = 0;
  const move = (target, clientY = 150) => {
    e.gNavToolbox.fire("mousemove", { target, clientX: 20, clientY, screenX: ++screen, screenY: clientY });
    frames.shift()();                 // Run hit testing; the glow's later frame is separate.
    frames.length = 0;
  };
  move(firstHit);
  assert.deepEqual(reads, { first: 1, second: 0, copy: 0, document: 0 });
  move(secondHit);
  assert.deepEqual(reads, { first: 1, second: 1, copy: 0, document: 0 }, "a workspace change follows its actual pointer target");
  move(outside);
  move(hit(library));
  move(hit(first, true));
  assert.deepEqual(reads, { first: 1, second: 1, copy: 0, document: 0 }, "outside space, Library copies and controls measure no folder boxes");
  const wheel = (target, current, clientY = 150) => {
    e.document.hit = current;
    let stopped = false;
    e.gBrowser.tabContainer.fire("DOMMouseScroll", { target, clientX: 20, clientY,
      stopPropagation() { stopped = true; } });
    return stopped;
  };
  assert.equal(wheel(firstHit, secondHit), true, "a burst begun elsewhere uses elementFromPoint, not its stale target");
  assert.deepEqual(reads, { first: 1, second: 2, copy: 0, document: 0 });
  assert.equal(wheel(secondHit, firstHit, 350), false, "empty space below folders leaves native list scrolling available");
  assert.equal(wheel(firstHit, outside), false, "leaving the workspace cannot select an overlapping hidden folder");
  assert.equal(wheel(firstHit, hit(library)), false, "Library copies cannot intercept the folder gutter wheel");
  assert.deepEqual(reads, { first: 2, second: 2, copy: 0, document: 0 });
});

test("Groupflow scrolls a top-level group's box from anywhere in its body and keeps headers on screen", async () => {
  const e = await groupflowStartupEnv();
  let enabled = true;
  e.Services.prefs.getBoolPref = (k, d) => k === "zzgroup.connector-scroll" ? enabled : d;
  const intPref = e.Services.prefs.getIntPref;
  let tabRows = 0, parentRows = 0, hasSubfolder = true;
  e.Services.prefs.getIntPref = (k, d) => {
    if (k === "zzgroup.folder-rows") return tabRows;
    if (k === "zzgroup.parent-folder-rows") return parentRows;
    return intPref(k, d);
  };
  await e.inject();
  // 25 rows of 40px in a 480px box under a 24px header, in a 400px list.
  const port = { clientHeight: 400, scrollHeight: 400, scrollTop: 0, computed: { paddingTop: "0px" }, getBoundingClientRect: () => ({ top: 76 }),
    addEventListener() {}, removeEventListener() {} };
  const header = { getBoundingClientRect: () => ({ top: 76, bottom: 100, height: 24 }) };
  const list = { localName: "arrowscrollbox", scrollbox: port,
    querySelectorAll: selector => selector.includes("> * >") ? [header, box] : [box] };
  const box = { scrollHeight: 1000, clientHeight: 480, top: 0, closest: () => null, contains: () => false,
    classList: { contains: c => c === "tab-group-container" }, marks: new Set(),
    toggleAttribute(name, on) { if (on) this.marks.add(name); else this.marks.delete(name); },
    hasAttribute(name) { return this.marks.has(name); },
    style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }, getPropertyValue(k) { return this[k] ?? ""; } },
    computed: { getPropertyValue: k => k === "--zzgf-box-cap" ? "480px" : "" },
    get scrollTop() { return this.top; },
    set scrollTop(v) { this.top = Math.max(0, Math.min(1000 - (parseFloat(this.style["--zzgf-box-fit"]) || 480), v)); },
    getBoundingClientRect() { const height = parseFloat(this.style["--zzgf-box-fit"]) || 480; return { top: 100, height, bottom: 100 + height }; },
    querySelector: selector => selector.startsWith(":scope > :is(tab-group, zen-folder)") ? (hasSubfolder ? sub : null) : rows[0],
    querySelectorAll: selector => selector.includes("tab-group-container") ? [] : rows };
  let rowReads = 0;
  const rows = Array.from({ length: 25 }, (_, i) => ({ getBoundingClientRect: () => (rowReads++, { top: 100 + i * 40 - box.top, height: 40 }) }));
  const top = { tagName: "tab-group", hasAttribute: () => false, parentElement: { closest: () => null }, querySelector: () => box, querySelectorAll: () => [], contains: () => false };
  box.parentElement = top;
  const sub = { tagName: "tab-group", hasAttribute: () => false, matches: () => true, parentElement: { closest: () => top } };
  const gutter = { classList: { contains: c => c === "tab-group-container" }, parentElement: sub };
  const frames = [];
  e.w.requestAnimationFrame = fn => frames.push(fn);
  const run = () => { let now = 0; while (frames.length) { now += 16; frames.shift()(now); } };
  // A second space's list, laid out but not on screen: it is never measured.
  let idleReads = 0;
  const idle = { localName: "arrowscrollbox", querySelectorAll: () => [box],
    scrollbox: { ...port, getBoundingClientRect: () => (idleReads++, { top: 76 }) } };
  // The active space holds the list and the box; refits search inside it.
  const space = { querySelectorAll: selector => selector === "arrowscrollbox" ? [list] : [box] };
  e.document.querySelectorAll = selector => selector === "zen-workspace[active]" ? [space]
    : selector === "zen-workspace[active] arrowscrollbox" ? [list]
    : selector === "zen-workspace arrowscrollbox" ? [list, idle] : [box];
  const wheel = (target, deltaY = 3, deltaMode = 1) => { const ev = { target, deltaY, deltaMode, DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1,
    DOM_DELTA_PAGE: 2, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    e.document.hit = target; e.gNavToolbox.fire("wheel", ev); run(); return ev.prevented; };
  assert.equal(wheel(gutter), true, "a nested gutter scrolls the outermost group's box");
  assert.equal(box.scrollTop, 40, "three lines snap to the nearest row");
  assert.equal(box.style["--zzgf-box-scroll"], "40px", "the rail moved in the same frame");
  assert.equal(box.style["--zzgf-box-fit"], "480px", "the box ends on a row");
  assert.deepEqual([...box.marks].filter(m => m !== "zzgf-glide").sort(), ["zzgf-glow", "zzgf-list-glow", "zzgf-more-above", "zzgf-more-below"], "rows hidden on both sides are marked, and the line is lit");
  assert.equal(box.style["--zzgf-glow"], 40 / 520 * 480 + "px", "the light sits as far down the line as the body is scrolled");
  assert.equal(idleReads, 0, "only the active space's lists are lit");
  const readsAfterFirst = rowReads;
  assert.equal(wheel(gutter, 1), true); assert.equal(box.scrollTop, 80, "a small notch still moves one row");
  assert.equal(rowReads, readsAfterFirst, "one gesture measures its rows once, however many notches it has");
  assert.equal(wheel(gutter, -100), true); assert.equal(box.scrollTop, 0, "clamped at the top");
  assert.equal(wheel(gutter, -3), false, "and at its top an upward wheel scrolls the list");
  assert.ok(!box.marks.has("zzgf-more-above") && box.marks.has("zzgf-more-below"), "at the top only the bottom is marked");
  assert.equal(box.style["--zzgf-glow"], "0px", "and the light is at the top");
  assert.equal(wheel(gutter, 30, 0), true); assert.equal(box.scrollTop, 30, "pixel deltas follow the touchpad");
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); } run();
  assert.equal(box.scrollTop, 40, "then settle on a row");
  assert.equal(wheel({ classList: { contains: () => false } }), false, "the wheel over a loose tab scrolls the list");
  const tab = { classList: { contains: () => false }, closest: selector => selector.includes("tab-group-container") ? gutter : null };
  assert.equal(wheel(tab, -1), true, "the wheel over a tab inside the body scrolls the body, up as well");
  assert.equal(box.scrollTop, 0);
  const prefs = e.Services.prefs.getBoolPref, realTab = { ...tab, closest: selector => selector === ".tabbrowser-tab" ? realTab : tab.closest(selector) };
  e.Services.prefs.getBoolPref = (k, d) => k === "toolkit.tabbox.switchByScrolling" || prefs(k, d);
  const selected = e.gBrowser.selectedTab;
  e.gBrowser.tabContainer.contains = () => false;   // this check is about where scrolling starts, not the light
  e.gNavToolbox.fire("mousemove", { target: realTab, screenX: 5, screenY: 5 });
  assert.equal(wheel(realTab, 3), true, "with switch-tabs-by-scrolling on, a scroll over a tab the pointer moved onto starts at that tab");
  assert.equal(e.gBrowser.selectedTab, realTab);
  assert.equal(box.scrollTop, 0, "and does not scroll the folder");
  e.gBrowser.selectedTab = selected;
  assert.equal(wheel(realTab, 3), false, "then carries on tab to tab (Firefox switches), not back to the pointer");
  e.gNavToolbox.fire("mousemove", { target: realTab, screenX: 5, screenY: 5 });
  assert.equal(wheel(realTab, 3), false, "rows moving under a still pointer do not restart it");
  const subHeader = { classList: { contains: () => false },
    closest: selector => selector.includes("tab-group-container") ? gutter : selector === "tab-group, zen-folder" ? sub : null };
  assert.equal(wheel(subHeader, 3), false, "a subfolder counts as tabs: Firefox switches, the folder does not scroll");
  let stopped = false;
  e.gBrowser.tabContainer.fire("DOMMouseScroll", { target: subHeader, stopPropagation() { stopped = true; } });
  assert.equal(stopped, false, "and Firefox's tab switch is let through there");
  e.Services.prefs.getBoolPref = prefs;
  // The body takes what the header leaves of the list: 375px, trimmed to rows.
  e.document.querySelectorAll = selector => selector === "zen-workspace[active]" ? [space]
    : /^zen-workspace(\[active\])? arrowscrollbox$/.test(selector) ? [list] : [box];
  e.w.fire("TabOpen", { type: "TabOpen" });
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); }
  assert.equal(box.style["--zzgf-box-fit"], "360px", "the body ends on a row inside the list, so the header stays on screen");
  assert.equal(wheel(gutter, 100), true); assert.equal(box.scrollTop, 640, "the body scrolls to its last rows");
  assert.equal(wheel(gutter, 3), false, "at its end the body passes the wheel on, so the list keeps scrolling");
  assert.equal(box.scrollTop, 640);
  for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); } run();   // the light's glide ending
  e.gBrowser.tabContainer.fire("scroll", { target: box });
  assert.equal(e.c.timers.size, 0, "its own scroll is not refitted back to the selected tab");
  box.top = 600;
  e.gBrowser.tabContainer.fire("scroll", { target: box });
  assert.equal(e.c.timers.size, 1, "a scroll it did not make is settled on a row");
  box.scrollHeight = 480;
  assert.equal(wheel(gutter), false, "a group that fits leaves the list to scroll");
  const refit = () => { e.w.fire("TabOpen", { type: "TabOpen" }); for (const [id, fn] of [...e.c.timers]) { e.c.clearTimeout(id); fn(); } run(); };
  refit();
  const rest = box.style["--zzgf-glow"];
  box.getBoundingClientRect = () => ({ top: 300, height: 480, bottom: 780 });   // a folder above it grew
  refit();
  assert.equal(box.style["--zzgf-glow"], rest, "a folder that fits goes by its own tabs, so other folders moving it leave its light alone");
  box.scrollHeight = 1000;
  box.getBoundingClientRect = () => ({ top: 100, bottom: 580, height: 480 });
  tabRows = 5;
  parentRows = 3;
  refit();
  assert.equal(box.style["--zzgf-box-fit"], "120px", "a parent uses its own three-row cap");
  hasSubfolder = false;
  refit();
  assert.equal(box.style["--zzgf-box-fit"], "200px", "removing the last subfolder restores the five-tab cap");
  hasSubfolder = true;
  parentRows = 0;
  refit();
  assert.equal(box.style["--zzgf-box-fit"], "360px", "an unlimited parent uses the available sidebar height");
  enabled = false;
  assert.equal(wheel(gutter), false, "the setting turns it off");
});

test("Groupflow scrolls the sidebar section under the pointer, not where the wheel burst began", async () => {
  const e = await groupflowStartupEnv();
  e.Services.prefs.getBoolPref = (k, d) => d;
  await e.inject();
  const calls = [];
  const list = { nodeType: 1, scrollHeight: 2000, clientHeight: 500, computed: { overflowY: "auto", fontSize: "14px" },
    getBoundingClientRect: () => ({ bottom: 600 }), scrollBy(o) { calls.push(o); } };
  const host = { nodeType: 1, localName: "arrowscrollbox", scrollbox: list };
  const plain = parentElement => ({ nodeType: 1, parentElement, classList: { contains: () => false }, closest: () => null });
  const tab = plain(host), favourite = plain(null), bottom = plain(null);
  e.document.querySelector = () => host;
  const wheel = (target, hit, clientY) => { const ev = { target, deltaY: 3, deltaMode: 1, clientY, DOM_DELTA_PIXEL: 0,
    DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    e.document.hit = hit; e.gNavToolbox.fire("wheel", ev); return ev.prevented; };
  assert.equal(wheel(tab, tab, 300), false, "native scrolling already reaches the hovered list");
  assert.equal(calls.length, 0);
  assert.equal(wheel(favourite, tab, 300), true, "a burst begun on favourites scrolls the tabs once over them");
  assert.deepEqual({ ...calls.pop() }, { top: 51, behavior: "smooth" }, "three lines, smoothly");
  assert.equal(wheel(bottom, bottom, 650), true, "below the list scrolls the list");
  assert.equal(calls.length, 1);
  calls.length = 0;
  assert.equal(wheel(tab, favourite, 50), true, "over favourites the list no longer scrolls");
  assert.equal(calls.length, 0);
});

test("Groupflow coalesces requested refreshes and immediate refresh cancels queued work", async () => {
  const e = await groupflowStartupEnv();
  await e.inject(); e.ready.resolve(); await Promise.resolve(); e.tick();
  e.c.timers.clear();
  e.w.Groupflow.refresh(true); e.w.Groupflow.refresh(true);
  assert.equal(e.c.timers.size, 1);
  e.w.Groupflow.refresh();
  assert.equal(e.c.timers.size, 0, "immediate purge must cancel queued avatar rendering");
});

test("Groupflow skips metadata work on collapse and reuses one scan for existing-group updates", async () => {
  const c = clock(), w = browser(), stored = new Map();
  let scans = 0, serializations = 0, reads = 0, unavailable = false;
  const h = await load("groupflow", "startStandaloneGroups", { ...c, window: w,
    document: { documentElement: element(), querySelectorAll() { scans++; return []; } },
    gBrowser: { createTabsForSessionRestore() {} },
    Services: { prefs: { prefHasUserValue: () => true }, obs: {addObserver() {}, removeObserver() {}} },
    JSON: { parse: JSON.parse, stringify(value) { serializations++; return JSON.stringify(value); } },
    SessionStore: {
      getCustomWindowValue: (_w, k) => stored.get(k) || "{}",
      setCustomWindowValue: (_w, k, v) => stored.set(k, v),
      getClosedTabGroups() { reads++; if (unavailable) throw new Error("Store unavailable"); return []; },
      getSavedTabGroups() { reads++; return []; }, getClosedTabData(options) {
        assert.equal(options.sourceWindow, w);
        assert.equal(options.closedTabsFromAllWindows, false);
        assert.equal(options.closedTabsFromClosedWindows, false);
        reads++; return [];
      },
    }, console: { error() {} },
  });
  const cleanup = h.startStandaloneGroups({});
  scans = serializations = reads = 0;
  w.fire("TabGroupCollapse"); w.fire("TabGroupExpand");
  assert.equal(c.timers.size, 0);
  assert.deepEqual([scans, serializations, reads], [0, 0, 0]);
  w.fire("TabGroupUpdate");
  for (const [id, fn] of [...c.timers]) { c.clearTimeout(id); fn(); }
  assert.deepEqual([scans, serializations, reads], [1, 0, 0]);
  unavailable = true; stored.set("tabGroupParents", "previous");
  w.fire("FolderGrouped");
  for (const [id, fn] of [...c.timers]) { c.clearTimeout(id); fn(); }
  assert.equal(stored.get("tabGroupParents"), "previous", "unchanged metadata is not serialized, and ordinary membership events do not prune history");
  cleanup();
});

test("Groupflow scopes closed history explicitly and retains metadata when the store is unavailable", async () => {
  const c = clock(), w = browser(), stored = new Map([["tabGroupIcons", '{"undo":"saved","stale":"old"}']]);
  let unavailable = false;
  const errors = [], scopes = [];
  const h = await load("groupflow", "startStandaloneGroups", { ...c, window: w,
    document: { documentElement: element(), querySelectorAll: () => [] },
    gBrowser: { createTabsForSessionRestore() {} },
    Services: { prefs: { prefHasUserValue: () => true }, obs: { addObserver() {}, removeObserver() {} } },
    SessionStore: {
      getCustomWindowValue: (_w, k) => stored.get(k) || "{}",
      setCustomWindowValue: (_w, k, v) => stored.set(k, v),
      getClosedTabGroups(options) { scopes.push(options); return []; }, getSavedTabGroups: () => [],
      getClosedTabData(options) {
        assert.equal(options.sourceWindow, w, "passing Window to Object.assign reads throwing DOM getters");
        scopes.push(options);
        if (unavailable) throw new Error("Store unavailable");
        return [{ state: { groupId: "undo" } }];
      },
    }, console: { error: (...args) => errors.push(args) },
  });
  const cleanup = h.startStandaloneGroups({});
  assert.equal(errors.length, 0);
  assert.deepEqual(JSON.parse(stored.get("tabGroupIcons")), { undo: "saved" });
  assert.ok(scopes.length >= 2);
  for (const options of scopes) {
    assert.equal(options.sourceWindow, w);
    assert.equal(options.closedTabsFromAllWindows, false);
    assert.equal(options.closedTabsFromClosedWindows, false);
  }
  unavailable = true;
  const before = new Map(stored);
  w.fire("TabGroupRemoved");
  for (const [id, fn] of [...c.timers]) { c.clearTimeout(id); fn(); }
  assert.deepEqual(stored, before);
  assert.equal(errors.length, 1);
  cleanup();
});

test("Groupflow waits for restore, opens roots and folds every nested depth with favicons disabled", async () => {
  const e = await groupflowStartupEnv();
  const selected = e.gBrowser.selectedTab;
  await e.inject();
  e.tick();
  assert.equal(e.w.__zzgroupInstance.startupFolded, false);
  const root = e.group("root", { folder: true, collapsed: true });
  const child = e.group("child", { parent: root, folder: true });
  const grandchild = e.group("grandchild", { parent: child });
  const otherRoot = e.group("other-workspace", { collapsed: true });
  const otherChild = e.group("other-child", { parent: otherRoot, folder: true });
  const split = e.group("split", { parent: child, split: true });
  const rootSplit = e.group("root-split", { split: true });
  assert.deepEqual(e.writes, []);
  // Zen queues saved collapse states while constructing restored folders.
  e.c.setTimeout(() => { child.collapsed = false; });
  e.ready.resolve();
  await Promise.resolve();
  assert.equal(root.collapsed, true);
  e.tick();
  assert.deepEqual([root, child, grandchild, otherRoot, otherChild, split, rootSplit].map(g => g.collapsed),
    [false, true, true, false, true, false, false]);
  assert.ok(e.writes.indexOf("grandchild") < e.writes.lastIndexOf("child"));
  assert.ok(e.writes.lastIndexOf("child") < e.writes.indexOf("root"));
  assert.ok(!e.writes.includes("split") && !e.writes.includes("root-split"));
  assert.equal(e.gBrowser.selectedTab, selected);
  assert.equal(e.c.timers.size, 1, "the first folder-box fit is queued");
  e.tick(); assert.equal(e.c.timers.size, 0);
});

test("Groupflow leaves manual toggles and later groups unchanged across events and reinjection", async () => {
  const e = await groupflowStartupEnv();
  const root = e.group("root"), child = e.group("child", { parent: root });
  e.ready.resolve();
  const h = await e.inject();
  await Promise.resolve(); e.tick();
  assert.equal(child.collapsed, true);
  child.collapsed = false;
  root.collapsed = true;
  const later = e.group("later", { parent: root });
  e.writes.length = 0;
  h.schedule({ target: child });
  h.prefVarObserver.observe(null, null, "zzgroup.favicons");
  e.tick();
  await e.inject();
  await Promise.resolve(); e.tick();
  assert.deepEqual(e.writes, []);
  assert.deepEqual([root, child, later].map(g => g.collapsed), [true, false, false]);
});

test("Groupflow reinjection during restoration leaves one startup pass", async () => {
  const e = await groupflowStartupEnv();
  const root = e.group("root"); e.group("child", { parent: root });
  await e.inject();
  await e.inject();
  e.ready.resolve();
  await Promise.resolve(); e.tick();
  assert.deepEqual(e.writes, ["child", "root"]);
});

test("Groupflow retirement cancels pending restore callbacks and queued folding", async () => {
  for (const afterRestore of [false, true]) {
    const e = await groupflowStartupEnv();
    const root = e.group("root"); e.group("child", { parent: root });
    await e.inject();
    if (afterRestore) { e.ready.resolve(); await Promise.resolve(); }
    e.w.__zzgroupInstance.retire();
    e.ready.resolve();
    await Promise.resolve(); e.tick();
    assert.deepEqual(e.writes, []);
    assert.equal(e.c.timers.size, 0);
  }
});

test("Groupflow updating a pre-feature instance defers folding until next window", async () => {
  const e = await groupflowStartupEnv();
  const root = e.group("root"); e.group("child", { parent: root });
  let retired = 0;
  e.w.__zzgroupInstance = { generation: 1, retire() { retired++; } };
  e.ready.resolve();
  await e.inject();
  await Promise.resolve(); e.tick();
  assert.equal(retired, 1);
  assert.deepEqual(e.writes, []);
});

test("Groupflow restores ATG nesting before folding and releases its Arc override", async () => {
  const e = await groupflowStartupEnv();
  const root = e.group("root", { collapsed: true }), child = e.group("child");
  root.id = "root"; child.id = "child";
  const saved = new Map(), arcMode = () => true;
  e.w.advancedTabGroups = {
    isArcMode: arcMode,
    applySavedParents() { child.parentElement.closest = () => root; },
    saveGroupCollapsedState(id, value) { saved.set(id, value); },
  };
  e.ready.resolve(); await e.inject(); await Promise.resolve(); e.tick();
  assert.equal(root.collapsed, false); assert.equal(child.collapsed, true);
  assert.equal(e.w.advancedTabGroups.isArcMode(), false);
  assert.deepEqual([...saved], [["child", true], ["root", false]]);
  child.collapsed = false;
  await e.inject(); await Promise.resolve(); e.tick();
  assert.equal(child.collapsed, false, "reinjection must keep a manual expansion");
  assert.equal(e.w.advancedTabGroups.isArcMode(), false);
  e.w.__zzgroupInstance.retire();
  assert.equal(e.w.advancedTabGroups.isArcMode, arcMode);
});

test("Groupflow restores saved parents without cycles, cross-workspace moves or split changes", async () => {
  const groups = new Map();
  function group(id, workspace = "one", split = false) {
    const g = { ...element(), id, tagName: "tab-group", group: null,
      closest: selector => selector.startsWith("zen-library") ? null : { id: workspace },
      contains(other) { for (let p = other; p; p = p.group) if (p === this) return true; return false; },
      groupContainer: { appendChild(child) { child.group = g; } },
    };
    if (split) g.setAttribute("split-view-group", "true");
    groups.set(id, g); return g;
  }
  const root = group("root"), child = group("child"), grandchild = group("grandchild");
  const foreign = group("foreign", "two"), split = group("split", "one", true);
  const h = await load("groupflow", "restoreParents, readGroupData, writeGroupData", {
    window: {}, document: { getElementById: id => groups.get(id), querySelectorAll: () => [...groups.values()] },
    SessionStore: { getCustomWindowValue: () => "[1,2]", setCustomWindowValue() { throw new Error("Invalid data overwritten"); } },
    console: { error() {} },
  });
  h.restoreParents({ grandchild: "child", child: "root", foreign: "root", split: "root" });
  assert.equal(child.group, root); assert.equal(grandchild.group, child);
  assert.equal(foreign.group, null); assert.equal(split.group, null);
  h.restoreParents({ root: "grandchild", child: "root", grandchild: "child" });
  assert.equal(root.group, null);
  child.group = null; grandchild.group = null;
  h.restoreParents({ child: "grandchild", grandchild: "child", root: "root" });
  assert.equal(child.group, null); assert.equal(grandchild.group, null);
  assert.equal(h.readGroupData("tabGroupParents"), null);
  h.writeGroupData("tabGroupParents", null);
});

test("Groupflow imports emoji as escaped images and rejects executable or CSS-breaking icon URIs", async () => {
  const h = await load("groupflow", "customIcon, setIcons(value) { savedGroupIcons = value; }", { window: {} });
  h.setIcons({ emoji: "🦊<&>", native: "chrome://browser/skin/zen-icons/folder.svg",
    bad: 'https://example.com/"icon', script: "javascript:alert(1)" });
  const svg = decodeURIComponent(h.customIcon({ id: "emoji" }).split(",")[1]);
  assert.ok(svg.includes("🦊&lt;&amp;&gt;"));
  assert.equal(h.customIcon({ id: "native" }), "chrome://browser/skin/zen-icons/folder.svg");
  assert.equal(h.customIcon({ id: "bad" }), null);
  assert.equal(h.customIcon({ id: "script" }), null);
});

test("Groupflow saves and restores display-only pictures without acquiring routing ownership", async () => {
  const saved = new Map(), w = { ...element(), ...clock() };
  const groups = ["https://www.youtube.com/@channel", "https://www.nexusmods.com/games/baldursgate3"].map((picture,i) => {
    const g = { ...element(), id: "legacy-"+i, tagName: "tab-group", label: "Original "+i, color: "blue",
      closest: selector => selector.startsWith("zen-library") ? null : {id:"workspace"} };
    g.setAttribute("data-zzrouter-picture",picture);g.setAttribute("data-zzrouter-context","2");return g;
  });
  saved.set("tabGroupIcons",JSON.stringify({"legacy-0":"🦊"}));
  const h = await load("groupflow", "trackGroupDetails, restoreParents, customIcon, loadIcons() { savedGroupIcons = readGroupData('tabGroupIcons'); }", {
    window:w,document:{querySelectorAll:()=>groups},setTimeout:w.setTimeout,clearTimeout:w.clearTimeout,
    SessionStore:{getCustomWindowValue:(_w,key)=>saved.get(key)||"",setCustomWindowValue:(_w,key,value)=>saved.set(key,value)},
  });
  const tracker=h.trackGroupDetails();tracker.save();
  const details=JSON.parse(saved.get("groupflowGroups"));
  for(const g of groups) {
    assert.equal(details[g.id].router.subject,undefined);
    g.removeAttribute("data-zzrouter-picture");g.removeAttribute("data-zzrouter-context");
  }
  h.restoreParents(null,groups,details);
  for(const [i,g] of groups.entries()) {
    assert.equal(g.getAttribute("data-zzrouter-picture"),details[g.id].router.picture);
    assert.equal(g.getAttribute("data-zzrouter-context"),"2");
    assert.equal(g.hasAttribute("data-zzrouter-subject"),false);assert.equal(g.label,"Original "+i);
  }
  h.loadIcons();assert.match(decodeURIComponent(h.customIcon(groups[0])),/🦊/);
  assert.equal(saved.get("tabGroupIcons"),JSON.stringify({"legacy-0":"🦊"}));tracker.retire();
});

test("Router diagnostic path calculation learns nothing and starts no lookups", async () => {
  const e = await routerEnv();
  for (const [k, v] of Object.entries({ "auto-unmatched": true, "auto-path-depth": 1, "auto-path-domains": "example.com", "media-subgroups": true })) e.prefs.set("zzrouter." + k, v);
  const t = tab(); t.label = "Crimson Desert - Example";
  assert.equal(e.h.targetPath(t, false).at(-1).label, "Crimson Desert");
  e.h.targetPath(tab("https://www.youtube.com/watch?v=video"), false);
  assert.equal(e.h.learnedMap().size, 0); assert.equal(e.h.creatorMap().size, 0);
  assert.equal(e.c.timers.size, 0);
});

test("Router starts no creator or icon requests in private windows", async () => {
  const e = await routerEnv({ ChromeUtils: { importESModule: () => ({ PrivateBrowsingUtils: { isWindowPrivate: () => true } }) } });
  e.h.fetchCreator(tab(), "video"); e.h.fetchSectionIcon("Icon", "https://example.com/icon", 0, "round");
  assert.equal(e.c.timers.size, 0); assert.equal(e.h.creatorMap().size, 0);
});

test("Turbo resumes tab effects after a stuck workspace marker and on retirement", async () => {
  const e = await turboEnv(); e.values.set("zzturbo.startup-warmup", false); e.h.start();
  const strips = [...e.spaces, ...e.essentials], marked = () => strips.filter(s => s.hasAttribute("zzturbo-smoothing")).length;
  e.toolbox.setAttribute("animating-background", "true"); e.h.syncSmoothing();
  assert.equal(marked(), 2, "the active strip and the visible essentials");
  [...e.c.timers.values()][0]();
  assert.equal(marked(), 0);
  e.h.syncSmoothing(); assert.equal(marked(), 0);
  e.h.syncSmoothing([{ attributeName: "active", target: e.spaces[1] }]);
  assert.equal(marked(), 0, "a stuck marker stays released for later switches too");
  e.toolbox.removeAttribute("animating-background"); e.h.syncSmoothing();
  e.root.setAttribute("swipe-gesture", "true"); e.h.syncSmoothing();
  assert.equal(marked(), 0, "Zen never marks swipes on :root");
  e.scroller.setAttribute("swipe-gesture", "true"); e.h.syncSmoothing();
  assert.equal(marked(), strips.length, "a swipe can drag either neighbour");
  e.scroller.removeAttribute("swipe-gesture"); e.root.removeAttribute("swipe-gesture"); e.h.syncSmoothing();
  assert.equal(marked(), 0);
  e.toolbox.setAttribute("animating-background", ""); e.h.syncSmoothing();
  assert.equal(marked(), 2);
  e.w.__zzturboInstance.retire(); assert.equal(marked(), 0);
  assert.equal(e.root.hasAttribute("zzturbo-smoothing"), false, "the document root is never restyled");
});

test("Turbo marks only the strips a workspace switch moves", async () => {
  // A mark on :root restyled every workspace's strip twice per switch
  // (+22 ms main thread, style thread x7 per switch on Zen 1.24.1b).
  const e = await turboEnv(); e.values.set("zzturbo.startup-warmup", false); e.h.start();
  const [a, b, c, d] = e.spaces, [ess] = e.essentials;
  const tabsWatch = e.observed.find(([node]) => node === e.tabContainer)?.[1];
  assert.deepEqual({ ...tabsWatch, attributeFilter: [...tabsWatch.attributeFilter] },
    { attributes: true, subtree: true, attributeFilter: ["active"] }, "workspace activation is observed");
  // Zen moves "active" first (records arrive while nothing slides) ...
  a.removeAttribute("active"); b.setAttribute("active", "true");
  e.h.syncSmoothing([{ attributeName: "active", target: a }, { attributeName: "active", target: b }]);
  assert.equal([a, b, c, d, ess].some(s => s.hasAttribute("zzturbo-smoothing")), false);
  // ... then marks the slide.
  e.toolbox.setAttribute("animating-background", ""); e.h.syncSmoothing([{ attributeName: "animating-background", target: e.toolbox }]);
  assert.deepEqual([a, b, c, d, ess].map(s => s.hasAttribute("zzturbo-smoothing")), [true, true, false, false, true]);
  // A second switch during the slide adds the next strip.
  b.removeAttribute("active"); c.setAttribute("active", "true");
  e.h.syncSmoothing([{ attributeName: "active", target: b }, { attributeName: "active", target: c }]);
  assert.deepEqual([a, b, c, d].map(s => s.hasAttribute("zzturbo-smoothing")), [true, true, true, false]);
  e.toolbox.removeAttribute("animating-background"); e.h.syncSmoothing([{ attributeName: "animating-background", target: e.toolbox }]);
  assert.equal([a, b, c, d, ess].some(s => s.hasAttribute("zzturbo-smoothing")), false);
  // Switches without the pref, or hidden essentials, mark nothing extra.
  ess.setAttribute("hidden", "true"); c.removeAttribute("active"); d.setAttribute("active", "true");
  e.h.syncSmoothing([{ attributeName: "active", target: c }, { attributeName: "active", target: d }]);
  e.toolbox.setAttribute("animating-background", ""); e.h.syncSmoothing();
  assert.deepEqual([a, b, c, d, ess].map(s => s.hasAttribute("zzturbo-smoothing")), [false, false, true, true, false]);
  e.values.set("zzturbo.smooth-workspace-switch", false); e.h.prefObserver.observe(null, "", "zzturbo.smooth-workspace-switch");
  assert.equal([a, b, c, d, ess].some(s => s.hasAttribute("zzturbo-smoothing")), false);
  assert.equal(e.root.hasAttribute("zzturbo-smoothing"), false);
});

test("Turbo smoothing CSS keys on the marked strips, not on the document root", async () => {
  const css = await readFile(new URL("../zen-turbo/userChrome.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /#main-window\[zzturbo-smoothing\]|:root\[zzturbo-smoothing\]/);
  assert.match(css, /:is\(#tabbrowser-tabs zen-workspace, \.zen-essentials-container\)\[zzturbo-smoothing\]/);
});

test("Every pref a mod's CSS queries is declared in its preferences.json", async () => {
  const { readdir } = await import("node:fs/promises");
  for (const mod of mods) {
    const dir = new URL(`../${mod}/`, import.meta.url);
    const declared = new Set(JSON.parse(await readFile(new URL("preferences.json", dir), "utf8")).map(p => p.property));
    const prefixes = new Set([...declared].filter(Boolean).map(p => p.split(".")[0]));
    for (const file of (await readdir(dir)).filter(f => f.endsWith(".css"))) {
      const css = await readFile(new URL(file, dir), "utf8");
      for (const [, pref] of css.matchAll(/-moz-pref\(\s*["']([^"']+)/g))
        if (prefixes.has(pref.split(".")[0])) assert.ok(declared.has(pref), `${mod}/${file} queries undeclared ${pref}`);
    }
  }
});

test("Library clones stay out of saved state and filing, and get only visual headers", async () => {
  const library = { localName: "zen-library" };
  const span = () => ({ setAttribute() {} });
  const header = (tint = "") => ({ children: [], style: { v: tint, getPropertyValue() { return this.v; }, setProperty(k, v) { if (k === "--zzgf-saved-tint-background") this.v = v; } },
    appendChild(c) { this.children.push(c); }, querySelector(sel) { return this.children.find(c => sel === "." + c.className) || null; } });
  const group = (id, inLibrary, label = header()) => ({ id, tagName: "tab-group", labelContainerElement: label,
    hasAttribute: () => false, closest: sel => sel.startsWith("zen-library") && inLibrary ? library : null });
  const real = group("g1", false, header("tinted")), copy = group("g1-copy", true);
  const h = await load("groupflow", "plainGroups, dressCopy", {
    window: {}, document: { querySelectorAll: () => [real, copy], getElementById: id => id === "g1" ? real : null,
      createElementNS: () => span() },
  });
  assert.deepEqual([...h.plainGroups().map(g => g.id)], ["g1"], "a clone is never saved, nested or filed");
  h.dressCopy(copy);
  assert.deepEqual(copy.labelContainerElement.children.map(c => c.className), ["zzgf-rim", "zzgf-control zzgf-icon"],
    "rim and icon only: no close control that would act on the clone");
  assert.equal(copy.labelContainerElement.style.v, "tinted", "the real header's tint is copied");
  h.dressCopy(copy);
  assert.equal(copy.labelContainerElement.children.length, 2, "dressing twice adds nothing");
  for (const mod of ["tab-router", "tab-unloader"]) {
    const source = await readFile(new URL(`../${mod}/${mod}.uc.js`, import.meta.url), "utf8");
    assert.match(source, /querySelectorAll\(".tabbrowser-tab:not\(zen-library \*\)"\)/, `${mod} never treats a clone as a tab`);
  }
});

test("Glassflow Library seeds unset defaults and writes its string prefs as variables", async () => {
  const prefs = new Map([["zzlib.card.width", "300px"]]);
  const set = (k, v) => prefs.set(k, v);
  const style = new Map(), observers = [];
  const Services = { prefs: { PREF_INVALID: 0, PREF_STRING: 32, PREF_INT: 64, PREF_BOOL: 128,
    getPrefType: k => !prefs.has(k) ? 0 : typeof prefs.get(k) === "boolean" ? 128 : typeof prefs.get(k) === "number" ? 64 : 32,
    getStringPref: k => prefs.get(k), getIntPref: k => prefs.get(k),
    setStringPref: set, setBoolPref: set, setIntPref: set,
    getBranch: prefix => ({ getChildList: () => [...prefs.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)) }),
    addObserver: (_p, o) => observers.push(o), removeObserver() {} } };
  const declared = JSON.parse(await readFile(new URL("../glassflow-library/preferences.json", import.meta.url), "utf8"));
  const window = { addEventListener() {}, gZenStartup: {promiseInitialized: new Promise(() => {})} };
  const document = { documentElement: { style: { setProperty: (k, v) => style.set(k, v), removeProperty: k => style.delete(k) } },
    getElementById: () => null, querySelector: () => null };
  const customElements = { get() {}, whenDefined: () => new Promise(() => {}) };
  class MutationObserver { observe() {} disconnect() {} }
  const source = await readFile(new URL("../glassflow-library/glassflow-library.uc.js", import.meta.url), "utf8");
  vm.runInContext(source, vm.createContext({ window, document, Services, customElements, MutationObserver, setTimeout: () => 0, clearTimeout() {}, fetch: async () => ({ json: async () => declared }) }));
  assert.equal(style.get("--zzlib-card-width"), "300px", "a chosen value is written at once");
  await new Promise(r => setImmediate(r));
  assert.equal(prefs.get("zzlib.card.width"), "300px", "a chosen value is never overwritten");
  assert.equal(prefs.get("zzlib.card.rim"), true, "default-on checkboxes are seeded");
  assert.equal(prefs.get("zzlib.card.fill"), "70%");
  observers[0].observe(null, null, "zzlib.card.fill");
  assert.equal(style.get("--zzlib-card-fill"), "70%", "changes are written live");
});

test("Library code-only warming loads every section, once, without constructing the Library", async () => {
  const source = await readFile(new URL("../glassflow-library/glassflow-library.uc.js", import.meta.url), "utf8");
  const warm = source.slice(source.indexOf('  const SECTIONS ='), source.indexOf('  const warmReady ='));
  const imports = [], links = [], removed = [], instance = {};
  const window = { instance, removeEventListener: type => removed.push(type) };
  const ctx = vm.createContext({ window, instance, INSTANCE_KEY: 'instance', warmReady: () => {},
    gBrowser: { selectedTab: { hasAttribute: () => false } },
    pref: (name, fallback) => name === 'zzlib.warm' ? 1 : fallback,
    libraryNode: () => null, Library: () => { throw Error('Library constructor touched'); },
    ChromeUtils: { importESModule: url => { imports.push(url); if (url.endsWith('/ZenLibrary.mjs')) throw Error('Native entry constructs observers'); } },
    document: { createElementNS: () => ({}), documentElement: { appendChild: link => links.push(link) } },
    console: { error: error => { throw error; } },
  });
  vm.runInContext(warm + 'warmLibrary();', ctx);
  assert.equal(imports.length, 7);
  assert.ok(imports.some(url => url.includes('SpaceRouting')) && imports.some(url => url.includes('Search')));
  assert.equal(links.length, 1);
  assert.deepEqual(removed, ['TabAttrModified'], "it stops listening once it has warmed");
  window.instance = {}; // retired while its idle callback was queued
  vm.runInContext('warmLibrary();', ctx);
  assert.equal(imports.length, 7);
});

// A preference store with Firefox's typed API, for the other-mods switches.
function prefStore(initial) {
  const user = new Map(Object.entries(initial)), BOOL = 128, INT = 64, STRING = 32;
  const type = v => typeof v === "boolean" ? BOOL : typeof v === "number" ? INT : STRING;
  const read = (k, d) => user.has(k) ? user.get(k) : d;
  return { user, PREF_BOOL: BOOL, PREF_INT: INT, PREF_STRING: STRING, PREF_INVALID: 0,
    getPrefType: k => user.has(k) ? type(user.get(k)) : 0, prefHasUserValue: k => user.has(k), clearUserPref: k => user.delete(k),
    getBoolPref: read, getIntPref: read, getStringPref: read, getCharPref: read,
    setBoolPref: (k, v) => user.set(k, v), setIntPref: (k, v) => user.set(k, v), setStringPref: (k, v) => user.set(k, v) };
}

test("Other mods: settings that double up are switched off, then restored; hand edits and unwritten settings are left alone", async () => {
  const prefs = prefStore({ "zzglass.buttons.enabled": true, "zzglass.pending.enabled": true, "zzgroup.enabled": false,
    "arc-macos-style-buttons": true, "arc-folder-bg": true, "uc.tabs.dim-type": "both", "arc-grayscale-unloaded-tabs": true });
  const w = browser();
  const Services = { prefs, wm: { getMostRecentWindow: () => w } };
  const h = await load("glassflow", "syncOtherMods", { window: w, document: w.document, Services });
  h.syncOtherMods();
  const now = k => prefs.user.get(k);
  assert.equal(now("arc-macos-style-buttons"), false);
  assert.equal(now("uc.tabs.dim-type"), "");
  assert.equal(now("arc-folder-bg"), true, "Groupflow is off, so Arc keeps its folder backgrounds");
  assert.ok(!prefs.user.has("arc-compact-sidebar-bg"), "a setting the other mod never wrote is not created");

  prefs.setBoolPref("arc-grayscale-unloaded-tabs", true);   // changed by hand while managed
  prefs.setBoolPref("zzglass.other.arc", false);
  prefs.setBoolPref("zzglass.pending.enabled", false);
  h.syncOtherMods();
  assert.equal(now("arc-macos-style-buttons"), true, "restored when its row goes off");
  assert.equal(now("uc.tabs.dim-type"), "both", "restored when our feature goes off");
  assert.equal(now("arc-grayscale-unloaded-tabs"), true, "the hand edit stays");
  assert.deepEqual({ ...JSON.parse(now("zzglass-saved.other-mods")) }, {});
});

test("Other mods: every row has its checkbox, and Arc's workspace style is switched to Disable and back", async () => {
  const src = await readFile(new URL("../glassflow/glassflow.uc.js", import.meta.url), "utf8");
  const block = src.slice(src.indexOf("const OTHER_MODS = {"), src.indexOf("const OTHER_SAVED"));
  const rows = [...block.matchAll(/^    "?([a-z-]+)"?: \[/gm)].map(m => m[1]);
  const props = new Set(JSON.parse(await readFile(new URL("../glassflow/preferences.json", import.meta.url), "utf8")).map(p => p.property));
  assert.ok(rows.includes("arc-workspaces"));
  for (const row of rows) assert.ok(props.has("zzglass.other." + row), `zzglass.other.${row} has no settings row`);

  const prefs = prefStore({ "zzglass.workspaces.enabled": true, "arc-workspace-style": 2 });
  const w = browser();
  const h = await load("glassflow", "syncOtherMods", { window: w, document: w.document, Services: { prefs, wm: { getMostRecentWindow: () => w } } });
  h.syncOtherMods();
  assert.equal(prefs.user.get("arc-workspace-style"), 3);
  prefs.setBoolPref("zzglass.workspaces.enabled", false);
  h.syncOtherMods();
  assert.equal(prefs.user.get("arc-workspace-style"), 2);
});

test("Other mods: a setting no longer on any row goes back to what it was", async () => {
  const saved = { "arc-compact-sidebar-blur": { had: true, v: "25px", applied: "0px" } };
  const prefs = prefStore({ "zzglass.sidebar.enabled": true, "arc-compact-sidebar-blur": "0px",
    "zzglass-saved.other-mods": JSON.stringify(saved) });
  const w = browser();
  const h = await load("glassflow", "syncOtherMods", { window: w, document: w.document, Services: { prefs, wm: { getMostRecentWindow: () => w } } });
  h.syncOtherMods();
  assert.equal(prefs.user.get("arc-compact-sidebar-blur"), "25px", "Arc gets its blur back: Glassflow's Zen blur outranks it now");
  assert.deepEqual({ ...JSON.parse(prefs.user.get("zzglass-saved.other-mods")) }, {});
});

test("Disabling Glassflow or Tab Unloader in Sine hands other mods their settings back", async () => {
  const prefs = prefStore({ "zzglass.buttons.enabled": true, "arc-macos-style-buttons": true,
    "zzunload.enabled": true, "arc-tab-auto-unload": "30m" });
  const w = browser();
  const Services = { prefs, wm: { getMostRecentWindow: () => w } };
  const glass = await load("glassflow", "syncOtherMods", { window: w, document: w.document, Services });
  const unload = await load("tab-unloader", "syncArc", { window: w, document: w.document, Services });
  glass.syncOtherMods(); unload.syncArc();
  assert.equal(prefs.user.get("arc-macos-style-buttons"), false);
  assert.equal(prefs.user.get("arc-tab-auto-unload"), "0");
  glass.syncOtherMods(true); unload.syncArc(true);    // Sine's unload: the mod is going away
  assert.equal(prefs.user.get("arc-macos-style-buttons"), true);
  assert.equal(prefs.user.get("arc-tab-auto-unload"), "30m");
  for (const mod of ["glassflow", "tab-unloader"]) {
    const src = await readFile(new URL(`../${mod}/${mod}.uc.js`, import.meta.url), "utf8");
    assert.match(src, /__zzSineUnloadReasons\?\.get\("zz-(glassflow|tab-unloader)"\) === "release"/, mod + " releases only on feature removal, not window close or update");
  }
});

test("Tab Unloader turns Arc's own unloading off only while it runs, and puts it back", async () => {
  const prefs = prefStore({ "zzunload.enabled": true, "arc-tab-auto-unload": "30m", "arc-tab-auto-clean-pinned": true });
  const w = browser();
  const Services = { prefs, wm: { getMostRecentWindow: () => w } };
  const h = await load("tab-unloader", "syncArc", { window: w, document: w.document, Services });
  h.syncArc();
  assert.equal(prefs.user.get("arc-tab-auto-unload"), "0");
  assert.equal(prefs.user.get("arc-tab-auto-clean-pinned"), false);
  assert.ok(!prefs.user.has("arc-tab-auto-clean"));
  prefs.setBoolPref("zzunload.enabled", false);
  h.syncArc();
  assert.equal(prefs.user.get("arc-tab-auto-unload"), "30m");
  assert.equal(prefs.user.get("arc-tab-auto-clean-pinned"), true);
});

test("Iconflow's frame counter spans each strip it uses", async () => {
  // The shown frame is an <integer> custom property, so every stop is a whole
  // frame; its last value and the position divisor must be the strip's last
  // frame, or the end of the strip is cut off or overshot.
  const css = await readFile(new URL("../iconflow/icons.css", import.meta.url), "utf8");
  assert.match(css, /@property --zzicon-frame \{ syntax: "<integer>";/);
  const ends = new Set([...css.matchAll(/--zzicon-frame: (\d+) !important/g), ...css.matchAll(/var\(--zzicon-frame\) \* 100% \/ (\d+)\)/g)].map(m => Number(m[1])));
  const strips = [...new Set([...css.matchAll(/url\("(icons\/circuit\/[^"]+)"\)/g)].map(m => m[1]))];
  assert.ok(strips.length);
  for (const strip of strips) {
    const svg = await readFile(new URL(`../iconflow/${strip}`, import.meta.url), "utf8");
    const [, width, height] = svg.match(/width='(\d+)' height='(\d+)'/);
    if (width === height) {   // one drawing, moved by CSS (no frame counter)
      assert.match(css, new RegExp(`url\\("${strip}"\\)[^}]*background-size: 100% 100%[^}]*(rotate|translate|scale): calc\\([^;]*var\\(--zzicon-t\\)`), strip);
      continue;
    }
    assert.deepEqual([...ends], [width / height - 1], `${strip} has ${width / height} frames`);
  }
  // Zen draws the Library sprite's ::before 36 frames wide; a strip stepped by
  // the counter must shrink it to one frame, or the button shows a blank sliver.
  for (const [rule] of css.matchAll(/#zen-library-button \.zen-library-sprite::before \{[^}]*--zzicon-frame[^}]*\}/g))
    assert.match(rule, /width: 100% !important/);
});

test("Mediaflow: the preview's controls act on the video, and pausing from them keeps the preview", async () => {
  const source = (await readFile(new URL("../mediaflow/content-actor.sys.mjs", import.meta.url), "utf8")).replace("export class", "class");
  const sent = [];
  class JSWindowActorChild { sendAsyncMessage(name, data) { sent.push([name, data]); } }
  const ctx = vm.createContext({ JSWindowActorChild });
  vm.runInContext(source + "\nthis.Child = ZzMediaflowChild;", ctx);
  const actor = new ctx.Child();
  const video = { tagName: "VIDEO", paused: false, ended: false, currentTime: 30, duration: 100, seeking: false,
    play() { this.paused = false; actor.handleEvent({ type: "play", target: this }); },
    pause() { this.paused = true; actor.handleEvent({ type: "pause", target: this }); } };
  actor._video = video;
  actor._teardown = () => { actor._video = null; };

  actor._control("seekBy", 10);
  assert.equal(video.currentTime, 40);
  actor._control("seekBy", -60);
  assert.equal(video.currentTime, 0, "never before the start");
  actor._control("seekTo", 0.25);
  assert.equal(video.currentTime, 25);

  actor._control("toggle");
  assert.ok(video.paused && actor._video === video, "a pause from the preview keeps it");
  assert.ok(!sent.some(([name]) => name === "ZenPiP:VideoStopped"));
  actor._control("toggle");
  assert.ok(!video.paused && !actor._holdPaused);
  video.pause();   // paused anywhere else: the preview goes, as before
  assert.equal(actor._video, null);
  assert.ok(sent.some(([name]) => name === "ZenPiP:VideoStopped"));
});

test('Router cross-window subscribers share transport; retiring one keeps the other request alive', async()=>{
  const a=await routerEnv(),b=await routerEnv({ChromeUtils:{generateQI:()=>()=>{},importESModule:name=>name.includes('NetUtil')?{NetUtil:a.NetUtil}:name.includes('Timer')?a.c:{PrivateBrowsingUtils:{isWindowPrivate:()=>false}}}});
  const received=[];a.h.fetchAnon('https://example.com/shared',2,body=>received.push(['a',body]));
  b.h.fetchAnon('https://example.com/shared',2,body=>received.push(['b',body]));
  assert.equal(a.c.timers.size,1);assert.equal(b.c.timers.size,0);
  a.h.cancelLookups();assert.equal(a.cancelled,0);a.answer('shared');assert.deepEqual(received,[['b','shared']]);assert.equal(a.c.timers.size,0);
});

test('Router coalesced cache writes merge concurrent window records',async()=>{
  const prefs=new Map(), values={getStringPref:(k,d)=>prefs.get(k)??d,setStringPref:(k,v)=>prefs.set(k,v)};
  const a=await routerEnv(),b=await routerEnv();
  // Fixtures use separate pref maps; simulate the shared pref becoming visible before flush.
  a.h.creatorMap();b.h.creatorMap();
  a.h.creatorMap().set('0:first',{key:'first'});a.h.saveCreators();
  b.h.creatorMap().set('0:second',{key:'second'});b.h.saveCreators();
  for(const [id,fn] of [...a.c.timers]){a.c.clearTimeout(id);fn();}
  b.prefs.set('zzrouter.creators',a.prefs.get('zzrouter.creators'));
  for(const [id,fn] of [...b.c.timers]){b.c.clearTimeout(id);fn();}
  assert.deepEqual(Object.keys(JSON.parse(b.prefs.get('zzrouter.creators'))),['0:first','0:second']);
});

test('Turbo diagnostics off retains no logs or aggregates; explicit measurement removes its listener on disable',async()=>{
  const e=await turboEnv();e.h.start();e.h.warm('https://example.com');
  assert.equal(e.w.ZenTurbo.log().length,0);assert.equal(e.h.stats.warmed,0);assert.equal(e.h.stats.byOrigin.size,0);
  assert.equal(e.w.ZenTurbo.status().recentOriginContexts,1,'functional dedup independent of measurement');
  e.values.set('zzturbo.measure',true);e.h.syncMeasurement();e.h.warm('https://other.example.com');assert.equal(e.h.stats.warmed,1);
  e.values.set('zzturbo.measure',false);e.h.syncMeasurement();assert.equal(e.h.stats.byOrigin.size,0);
  assert.equal(e.w.ZenTurbo.status().recentOriginContexts,2);
  e.values.set('zzturbo.debug',true);e.h.note('explicit');assert.equal(e.w.ZenTurbo.log().length,1);
  e.values.set('zzturbo.debug',false);e.h.prefObserver.observe(null,null,'zzturbo.debug');assert.equal(e.w.ZenTurbo.log().length,0);
  e.w.__zzturboInstance.retire();
});

test('Turbo startup budget claims once per session despite repeated starts',async()=>{
  const rows=[{getResultByName:k=>k==='prefix'?'https://':'example.com'}],e=await turboEnv({rows:Promise.resolve(rows)});
  e.values.set('zzturbo.startup-warm-source',1);   // most visited: the history path
  await e.h.startupWarmup();await e.h.startupWarmup();assert.equal(e.queries,1);
  for(const [id,fn] of [...e.c.timers]){e.c.clearTimeout(id);fn();}assert.equal(e.connects.length,1);
  e.h.forgetWarmups();await e.h.startupWarmup();assert.equal(e.queries,1,'purge does not grant a second startup budget');
});

test('Turbo warms the sites of open tabs by default: most recent first, in their containers, encrypted only, no history read',async()=>{
  const tab=(url,last,{ctx=0,selected=false}={})=>({selected,closing:false,lastAccessed:last,linkedBrowser:{currentURI:{spec:url}},
    hasAttribute:()=>false,getAttribute:k=>k==='usercontextid'?String(ctx):null});
  const openTabs=[tab('https://old.example/a',1),tab('https://news.example/x',9),tab('http://plain.example/',8),
    tab('https://news.example/y',7),tab('https://work.example/',6,{ctx:2}),tab('https://current.example/',10,{selected:true})];
  const e=await turboEnv({openTabs});e.values.set('zzturbo.startup-warm-count',3);
  await e.h.startupWarmup();
  for(const [id,fn] of [...e.c.timers]){e.c.clearTimeout(id);fn();}
  assert.equal(e.queries,0,'history is not read');
  assert.deepEqual(e.connects.map(c=>[c.origin,c.attrs.userContextId]),[['https://news.example',0],['https://work.example',2],['https://old.example',0]]);
});

test('Manual folder unloading works with automation off, protects forms and respects global floor',async()=>{
  const e=await unloaderEnv();e.values.set('zzunload.enabled',false);e.values.set('zzunload.keep-loaded',1);
  const group={isConnected:true,tabs:e.tabs,matches:()=>true,closest:()=>null,contains:t=>e.tabs.includes(t)};
  assert.equal(e.h.canUnloadFolder(group),true);assert.equal(await e.h.sweep(group),1);
  assert.equal(e.calls.filter(c=>c[0]==='prepare').length,1);assert.equal(e.calls.filter(c=>c[0]==='discard').length,1);
  assert.equal(e.h.canUnloadFolder(group),false);group.isConnected=false;assert.equal(e.h.canUnloadFolder(group),false);
});

test('Groupflow selection-only visibility updates read 0 membership arrays',async()=>{
  const e=await collapsedVisibilityEnv(),root=new e.Group(),child=new e.Group(root);root.collapsed=child.collapsed=true;
  const a=new e.Tab(child,1,true),b=new e.Tab(child,2,true),cleanup=e.h.startCollapsedVisibility();
  let reads=0;const descriptor=Object.getOwnPropertyDescriptor(e.Group.prototype,'tabs');
  Object.defineProperty(e.Group.prototype,'tabs',{...descriptor,get(){reads++;return descriptor.get.call(this);}});
  a.setAttribute('selected','true');e.w.fire('TabSelect',{target:a,detail:{previousTab:b}});e.flush();
  assert.equal(reads,0);assert.equal(a.visible,true);assert.equal(b.visible,false);cleanup();
});

test("Groupflow: a collapsed folder keeps at most a set number of loaded tabs, the most recently used", async () => {
  const e = await collapsedVisibilityEnv(), root = new e.Group(), child = new e.Group(root);
  root.collapsed = true;
  const loaded = [1, 2, 3, 4, 5, 6].map(seen => new e.Tab(root, seen));
  const sub = [new e.Tab(child, 7), new e.Tab(child, 8)];      // an open subfolder: its own rows
  const shown = () => [...loaded, ...sub].filter(t => t.hasAttribute("zzgf-visible")).map(t => t.lastSeenActive);
  const cleanup = e.h.startCollapsedVisibility();
  assert.deepEqual(shown(), [6, 7, 8], "3 by default: the most recently used of the folder's loaded tabs, the subfolder's included");
  e.prefs.set("zzgroup.collapse-loaded-limit", 5); e.notify("zzgroup.collapse-loaded-limit"); e.flush();
  assert.deepEqual(shown(), [4, 5, 6, 7, 8]);
  e.prefs.set("zzgroup.collapse-loaded-limit", 0); e.notify("zzgroup.collapse-loaded-limit"); e.flush();
  assert.deepEqual(shown(), [1, 2, 3, 4, 5, 6, 7, 8], "no limit: every loaded tab, as before");
  e.prefs.set("zzgroup.collapse-loaded-limit", 2); e.notify("zzgroup.collapse-loaded-limit"); e.flush();
  loaded[0].setAttribute("selected", "true"); e.w.fire("TabSelect", { type: "TabSelect", target: loaded[0] }); e.flush();
  assert.equal(loaded[0].visible, true, "the selected tab always shows");
  assert.deepEqual(shown().filter(s => s !== 1).length, 1, "and counts towards the limit");
  cleanup();
});

test("Collapsed folders count split rows once, exclude the home header and keep fresh background tabs", async () => {
  const e = await collapsedVisibilityEnv(), root = new e.Group(), split = new e.Group(root);
  root.collapsed = true;
  split.setAttribute("split-view-group", "true");
  const home = new e.Tab(root, 50), left = new e.Tab(split, 40), right = new e.Tab(split, 39);
  home.setAttribute("zzgf-page-tab", "");
  home.setAttribute("selected", "true");
  const stale = new e.Tab(root, 30);
  const cleanup = e.h.startCollapsedVisibility();
  const recent = Array.from({length: 2}, () => new e.Tab(root, 10));
  for (const target of recent) e.w.fire("TabOpen", { type: "TabOpen", target });
  e.flush();
  assert.deepEqual([left, right, stale, ...recent].map(t => t.visible), [true, true, false, true, true]);
  e.prefs.set("zzgroup.collapse-loaded-limit", 1);
  e.notify("zzgroup.collapse-loaded-limit");
  e.flush();
  assert.deepEqual(recent.map(t => t.visible), [false, true]);
  e.w.fire("SSTabRestoring", { type: "SSTabRestoring", target: recent[1] });
  e.flush();
  assert.deepEqual(recent.map(t => t.visible), [true, false]);
  cleanup();
});
