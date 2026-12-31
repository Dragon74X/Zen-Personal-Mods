// ==UserScript==
// @name           Zen Turbo
// @description    Preference packs and session-scoped startup connection warmup.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Zen Turbo] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzturboInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch {}
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzturbo.";
  const bool = (k, d) => { try { return Services.prefs.getBoolPref(P + k, d); } catch { return d; } };
  function prefNum(full, d) {
    const S = Services.prefs;
    let t;
    try { t = S.getPrefType(full); } catch { return d; }
    try {
      if (t === S.PREF_INT) {
        const v = S.getIntPref(full);
        return Number.isFinite(v) ? v : d;
      }
      if (t === S.PREF_STRING) {
        const v = parseFloat(S.getStringPref(full));
        return Number.isFinite(v) ? v : d;
      }
    } catch {}
    return d;
  }

  function num(k, d) { return prefNum(P + k, d); }

  let log = [];
  const note = (m) => {
    if (!bool("debug", false)) return;
    log.push([Date.now(), m]);
    if (log.length > 200) log.shift();
    console.log("[ZenTurbo]", m);
  };

  const isMainAppWindow = () =>
    Services.wm.getMostRecentWindow("navigator:browser") === window;

  const PACKS = {
    network: [
      ["network.http.max-persistent-connections-per-server", 10],
      ["network.http.pacing.requests.enabled", false],
      ["network.dnsCacheExpiration", 3600],
      ["network.ssl_tokens_cache_capacity", 32768],
    ],
    predictor: [
      ["network.predictor.enable-hover-on-ssl", true],
    ],
    media: [
      ["media.memory_cache_max_size", 65536],
    ],
  };

  const SAVED = P + "saved-prefs";

  function readSaved() {
    try {
      const saved = JSON.parse(Services.prefs.getStringPref(SAVED, "{}"));
      return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  }
  function writeSaved(obj) {
    try { Services.prefs.setStringPref(SAVED, JSON.stringify(obj)); } catch {}
  }

  function getAny(name) {
    const b = Services.prefs;
    try {
      switch (b.getPrefType(name)) {
        case b.PREF_BOOL:   return b.getBoolPref(name);
        case b.PREF_INT:    return b.getIntPref(name);
        case b.PREF_STRING: return b.getStringPref(name);
      }
    } catch {}
    return undefined;
  }
  function setAny(name, v) {
    const b = Services.prefs;
    if (typeof v === "boolean") b.setBoolPref(name, v);
    else if (typeof v === "number") b.setIntPref(name, v);
    else b.setStringPref(name, String(v));
  }

  const prefExists = (name) => {
    try { return Services.prefs.getPrefType(name) !== Services.prefs.PREF_INVALID; }
    catch { return false; }
  };

  const unknown = new Set();

  function applyPack(packName, saved) {
    let changed = false;
    for (const [name, v] of PACKS[packName]) {
      if (!prefExists(name)) {
        if (!unknown.has(name)) {
          unknown.add(name);
          note(`skipped ${name}: not a pref on this build (Firefox ${Services.appinfo?.platformVersion})`);
        }
        continue;
      }
      const current = getAny(name);
      if (current === v || name in saved) continue;
      const before = Services.prefs.prefHasUserValue(name)
        ? { had: true, v: current } : { had: false };
      try { setAny(name, v); saved[name] = { ...before, applied: v }; changed = true; }
      catch (e) { note(`set ${name} failed: ${e}`); }
    }
    note(`pack on: ${packName}`);
    return changed;
  }

  function revertPack(packName, saved) {
    let changed = false;
    for (const [name, v] of PACKS[packName]) {
      const s = saved[name];
      if (s === undefined) continue;
      if (getAny(name) !== (s.applied ?? v)) { delete saved[name]; changed = true; continue; }
      try {
        if (s.had) setAny(name, s.v);
        else Services.prefs.clearUserPref(name);
        delete saved[name];
        changed = true;
      } catch (e) { note(`revert ${name} failed: ${e}`); }
    }
    note(`pack off: ${packName} (restored)`);
    return changed;
  }

  function reclaimOrphans(saved) {
    const owned = new Set();
    for (const list of Object.values(PACKS)) for (const [name] of list) owned.add(name);
    let changed = false;
    for (const name of Object.keys(saved)) {
      if (owned.has(name)) continue;
      const s = saved[name], applied = s?.applied;
      if (applied === undefined) continue;
      if (getAny(name) !== applied) { delete saved[name]; changed = true; continue; }
      try {
        if (s?.had) setAny(name, s.v);
        else Services.prefs.clearUserPref(name);
        note(`reclaimed ${name}: no pack owns it any more, profile value restored`);
      } catch (e) { note(`reclaim ${name} failed: ${e}`); continue; }
      delete saved[name];
      changed = true;
    }
    return changed;
  }

  function syncPacks(release = false) {
    if (!release && !isMainAppWindow()) return;
    const saved = readSaved();
    let changed = reclaimOrphans(saved);
    for (const packName of Object.keys(PACKS)) {
      const wanted = bool("pack-" + packName, true) && (packName !== "predictor" || num("hover-scope", 0) === 2);
      const updated = !release && wanted
        ? applyPack(packName, saved) : revertPack(packName, saved);
      changed ||= updated;
    }
    if (changed) writeSaved(saved);
  }

  const recentWarm = new Map();

  const warmTtlMs = () => prefNum("network.http.keep-alive.timeout", 115) * 1000;
  const stats = { warmed: 0, hits: 0, cold: 0, byOrigin: new Map() };
  const ORIGIN_MAX = 200;
  function bumpOrigin(prePath, field) {
    const e = stats.byOrigin.get(prePath) || { warmed: 0, hits: 0 };
    e[field]++;
    stats.byOrigin.set(prePath, e);
    if (stats.byOrigin.size > ORIGIN_MAX) stats.byOrigin.delete(stats.byOrigin.keys().next().value);
  }

  function recordHit(uri, userContextId) {
    if (!bool("measure", false)) return;
    try {
      if (!uri || !/^https?$/.test(uri.scheme)) return;
      const key = uri.prePath + "|" + userContextId;
      const at = recentWarm.get(key);
      const hit = at !== undefined && Date.now() - at < warmTtlMs();
      if (hit) stats.hits++; else stats.cold++;
      if (hit) bumpOrigin(uri.prePath, "hits");
      note(`${hit ? "HIT" : "cold"} ${uri.prePath}`);
    } catch {}
  }
  const isPrivate = () => {
    try {
      return ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs")
        .PrivateBrowsingUtils.isWindowPrivate(window);
    } catch { return false; }
  };
  const connectCallbacks = () => {
    try { return window.docShell?.QueryInterface(Ci.nsIInterfaceRequestor) || null; } catch { return null; }
  };
  function warm(uriLike, userContextId = 0) {
    try {
      const uri = typeof uriLike === "string" ? Services.io.newURI(uriLike) : uriLike;
      if (!uri || uri.scheme !== "https") return;
      const key = uri.prePath + "|" + userContextId;
      const now = Date.now();
      const last = recentWarm.get(key) || 0;
      if (recentWarm.has(key) && now - last < warmTtlMs() / 2) return;
      const oa = { userContextId, privateBrowsingId: isPrivate() ? 1 : 0 };
      const principal = Services.scriptSecurityManager.createContentPrincipal(uri, oa);
      Services.io.speculativeConnect(uri, principal, connectCallbacks(), false);
      recentWarm.set(key, now);
      if (recentWarm.size > 200) recentWarm.delete(recentWarm.keys().next().value);
      if (bool("measure", false)) { stats.warmed++; bumpOrigin(uri.prePath, "warmed"); }
      note(`requested ${uri.prePath}${userContextId ? ` [container ${userContextId}]` : ""}`);
    } catch (e) { note(`warm failed: ${e}`); }
  }

  const HOVER_REST_MS = 250;
  let hoverTimer = null, hoverURL = "";
  function onOverLink(event) {
    const url = event?.detail?.url || "";
    clearTimeout(hoverTimer); hoverTimer = null; hoverURL = url;
    const scope = num("hover-scope", 0);
    if (!url || retired || scope === 2 || !bool("pack-predictor", true)) return;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (retired || hoverURL !== url) return;
      let uri = null;
      try { uri = Services.io.newURI(url); } catch { return; }
      if (uri.scheme !== "https") return;
      const tab = gBrowser.selectedTab, page = tab?.linkedBrowser?.currentURI;
      if (scope === 1) {
        let same = false;
        try { same = !!page && Services.eTLD.getBaseDomain(page) === Services.eTLD.getBaseDomain(uri); } catch (error) { if (!["NS_ERROR_FAILURE", "NS_ERROR_HOST_IS_IP_ADDRESS", "NS_ERROR_INSUFFICIENT_DOMAIN_LEVELS"].includes(error.name)) warnOnce("comparing site addresses", error); }
        if (!same) return;
      }
      warm(uri, parseInt(tab?.getAttribute?.("usercontextid") || "0", 10) || 0);
    }, HOVER_REST_MS);
  }

  let warmupTimer = null, warmIdle = null, startupDue = false;
  const startupWarmTimers = new Set();
  let warmupEpoch = 0;
  function setStartupDue(due) {
    if (due === startupDue) return;
    startupDue = due;
    for (const type of ["TabAttrModified", "TabSelect"])
      gBrowser.tabContainer[due ? "addEventListener" : "removeEventListener"](type, onReadyEvent);
  }
  function cancelStartupWarmup() {
    warmupEpoch++;
    clearTimeout(warmupTimer); warmupTimer = null;
    if (warmIdle !== null) window.cancelIdleCallback(warmIdle);
    warmIdle = null; setStartupDue(false);
    for (const id of startupWarmTimers) clearTimeout(id);
    startupWarmTimers.clear();
  }
  let retired = false;
  function warmWhenReady() {
    if (!startupDue || retired || gBrowser.selectedTab?.hasAttribute("busy") || warmIdle !== null) return;
    warmIdle = window.requestIdleCallback(() => {
      warmIdle = null;
      if (gBrowser.selectedTab?.hasAttribute("busy")) return;
      setStartupDue(false);
      startupWarmup();
    });
  }
  function onReadyEvent(event) {
    if (event.type === "TabSelect" || event.target === gBrowser.selectedTab && event.detail?.changed?.includes("busy")) warmWhenReady();
  }

  function openTabSites(n) {
    const seen = new Set(), out = [], tabs = [];
    let PBU = null;
    try { PBU = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils; } catch {}
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      try {
        if (w.closed || PBU?.isWindowPrivate(w)) continue;
        for (const t of w.gBrowser.tabs) if (!t.selected && !t.closing && !t.hasAttribute("zen-glance-tab") && !t.hasAttribute("zen-empty-tab")) tabs.push(t);
      } catch {}
    }
    tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    for (const t of tabs) {
      if (out.length >= n) break;
      let url = "";
      try { url = t.linkedBrowser?.currentURI?.spec || ""; } catch {}
      if ((!url || url === "about:blank") && t.hasAttribute("pending")) {
        try { const state = JSON.parse(SessionStore.getTabState(t)); url = state.entries?.[(state.index || state.entries.length) - 1]?.url || ""; } catch (error) { warnOnce("reading the state of an unloaded tab", error); }
      }
      let uri = null;
      try { if (url) uri = Services.io.newURI(url); } catch (error) { warnOnce("reading a tab address", error); }
      if (uri?.scheme !== "https") continue;
      const ctx = parseInt(t.getAttribute("usercontextid") || "0", 10) || 0, key = uri.prePath + "|" + ctx;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([uri.prePath, ctx]);
    }
    return out;
  }
  async function startupWarmup() {
    if (retired || isPrivate() || !bool("startup-warmup", true)) return;
    const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
    if (NetUtil.__zzturboStartupV1) return;
    NetUtil.__zzturboStartupV1 = true;
    const epoch = warmupEpoch;
    const n = Math.max(0, Math.min(20, num("startup-warm-count", 6)));
    if (!n) return;
    try {
      let sites;
      if (num("startup-warm-source", 0) === 1) {
        const { PlacesUtils } = ChromeUtils.importESModule(
          "resource://gre/modules/PlacesUtils.sys.mjs");
        const db = await PlacesUtils.promiseDBConnection();
        const rows = await db.executeCached(
          `SELECT prefix, host FROM moz_origins
           WHERE prefix = 'https://'
           ORDER BY frecency DESC LIMIT :n`, { n });
        sites = rows.map(row => [row.getResultByName("prefix") + row.getResultByName("host"), 0]);
      } else sites = openTabSites(n);
      if (retired || epoch !== warmupEpoch || !bool("startup-warmup", true)) return;
      let delay = 0;
      for (const [origin, ctx] of sites) {
        const id = setTimeout(() => {
          startupWarmTimers.delete(id);
          if (!retired && epoch === warmupEpoch && bool("startup-warmup", true)) warm(origin, ctx);
        }, delay);
        startupWarmTimers.add(id);
        delay += 250;
      }
      note(`startup warmup queued for ${sites.length} sites`);
    } catch (e) { note(`startup warmup failed: ${e}`); }
  }

  function forgetWarmups() {
    cancelStartupWarmup();
    recentWarm.clear();
    stats.warmed = stats.hits = stats.cold = 0;
    stats.byOrigin.clear();
    log = [];
  }

  const navListener = {
    onLocationChange(browser, wp, _req, uri, flags) {
      if (!wp?.isTopLevel) return;
      if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) return;
      let ctx = 0;
      try { ctx = browser?.getAttribute?.("usercontextid") | 0; } catch {}
      recordHit(uri, ctx);
    },
  };

  let measuring = false;
  function syncMeasurement() {
    const enabled = !retired && bool("measure", false);
    if (enabled === measuring) return;
    measuring = enabled;
    if (enabled) gBrowser.addTabsProgressListener(navListener);
    else {
      gBrowser.removeTabsProgressListener(navListener);
      stats.warmed = stats.hits = stats.cold = 0;
      stats.byOrigin.clear();
    }
  }

  let smoothingObserver = null, smoothingTimer = null, smoothingMarked = false;
  const smoothed = new Set();
  const leaving = new Set();
  function stopSmoothing() {
    clearTimeout(smoothingTimer); smoothingTimer = null;
    for (const strip of smoothed) strip.removeAttribute("zzturbo-smoothing");
    smoothed.clear();
  }
  function movingStrips() {
    const all = swiping(), out = [...leaving];
    for (const space of document.querySelectorAll("zen-workspace")) if (all || space.hasAttribute("active")) out.push(space);
    for (const box of document.querySelectorAll(".zen-essentials-container")) if (all || !box.hasAttribute("hidden")) out.push(box);
    leaving.clear();
    return out.filter(strip => strip.isConnected);
  }
  const swiping = () => !!document.getElementById?.("tabbrowser-arrowscrollbox")?.hasAttribute("swipe-gesture");
  const sliding = () => !!document.getElementById?.("navigator-toolbox")?.hasAttribute("animating-background") || swiping();
  function syncSmoothing(records) {
    for (const record of records || [])
      if (record.attributeName === "active" && record.target?.localName === "zen-workspace") leaving.add(record.target);
    const marked = sliding();
    if (!marked || !bool("smooth-workspace-switch", true)) {
      stopSmoothing(); smoothingMarked = false; return;
    }
    if (smoothingMarked && !smoothingTimer) return;
    for (const strip of movingStrips()) {
      if (smoothed.has(strip)) continue;
      smoothed.add(strip); strip.setAttribute("zzturbo-smoothing", "");
    }
    if (smoothingMarked) return;
    smoothingMarked = true;
    smoothingTimer = setTimeout(stopSmoothing, 1500);
  }
  const prefObserver = {
    observe(_s, _t, data) {
      if (data === P + "measure") syncMeasurement();
      if (data === P + "debug" && !bool("debug", false)) log = [];
      if (data.startsWith(P + "pack-") || data === P + "hover-scope") syncPacks();
      if (data === P + "smooth-workspace-switch") syncSmoothing();
      if (data === P + "startup-warmup" && !bool("startup-warmup", true)) cancelStartupWarmup();
    },
  };

  function start() {
    smoothingObserver = new MutationObserver(syncSmoothing);
    const toolbox = document.getElementById("navigator-toolbox");
    if (toolbox) smoothingObserver.observe(toolbox, { attributes: true, attributeFilter: ["animating-background"] });
    const scroller = document.getElementById("tabbrowser-arrowscrollbox");
    if (scroller) smoothingObserver.observe(scroller, { attributes: true, attributeFilter: ["swipe-gesture"] });
    const strips = document.getElementById("tabbrowser-tabs");
    if (strips) smoothingObserver.observe(strips, { attributes: true, subtree: true, attributeFilter: ["active"] });
    syncSmoothing();
    Services.prefs.addObserver(P, prefObserver);
    window.addEventListener("OverLink", onOverLink);
    syncPacks();
    Services.obs.addObserver(forgetWarmups, "browser:purge-session-history");

    syncMeasurement();

    if (bool("startup-warmup", true) && !isPrivate() && isMainAppWindow()) {
      window.gZenStartup.promiseInitialized.then(() => {
        if (!retired) warmupTimer = setTimeout(() => { setStartupDue(true); warmWhenReady(); }, Math.max(0, num("startup-warm-delay-ms", 4000)));
      });
    }

    window.ZenTurbo = {
      status() {
        const saved = readSaved();
        return {
          packs: Object.fromEntries(Object.keys(PACKS).map(
            k => [k, bool("pack-" + k, true)])),
          managedPrefs: Object.keys(saved),
          unknownPrefs: [...unknown],
          hoverWarmup: "native tab hover (including Favorites/Essentials)",
          startupWarmup: bool("startup-warmup", true),
          warmupRequests: stats.warmed,
          recentOriginContexts: recentWarm.size,
        };
      },
      stats: () => ({
        measurement: "origin/container matches after warmup requests; not socket reuse or time saved",
        windowMs: warmTtlMs(),
        warmed: stats.warmed,
        hits: stats.hits,
        cold: stats.cold,
        hitRate: stats.hits + stats.cold
          ? `${Math.round((100 * stats.hits) / (stats.hits + stats.cold))}%`
          : "no navigations yet",
        byOrigin: Object.fromEntries(
          [...stats.byOrigin].sort((a, b) => b[1].warmed - a[1].warmed).slice(0, 20)),
      }),
      warm,
      log: () => log.map(([t, m]) => `${new Date(t).toLocaleTimeString()}  ${m}`),
    };
    note("loaded");

    const cleanup = () => {
      if (retired) return;
      retired = true;
      window.removeEventListener("unload", cleanup);
      smoothingObserver?.disconnect(); smoothingObserver = null;
      stopSmoothing(); leaving.clear();
      try { Services.prefs.removeObserver(P, prefObserver); } catch {}
      window.removeEventListener("OverLink", onOverLink);
      clearTimeout(hoverTimer); hoverTimer = null;
      try { delete window.ZenTurbo; } catch {}
      try { Services.obs.removeObserver(forgetWarmups, "browser:purge-session-history"); } catch {}
      cancelStartupWarmup();
      syncMeasurement();
      log = []; recentWarm.clear();
    };
    window.addEventListener("unload", cleanup, { once: true });
    try { window.addUnloadListener?.(() => {
      cleanup();
      if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-zen-turbo") === "release") syncPacks(true);
    }); } catch {}
    instance.retire = cleanup;
  }


  const MOD_ID = "zz-zen-turbo";
  async function seedDefaults() {
    let declared;
    try {
      const res = await fetch(`chrome://sine/content/${MOD_ID}/preferences.json`);
      const json = await res.json();
      declared = Array.isArray(json) ? json : (json.preferences ?? []);
    } catch { return false; }

    const S = Services.prefs.getDefaultBranch("");
    for (const pref of declared) {
      const name = pref?.property;
      const value = pref?.defaultValue;
      if (!name || !name.startsWith(P) || value === undefined || value === null) continue;
      try {
        if (typeof value === "boolean") S.setBoolPref(name, value);
        else if (typeof value === "number") S.setIntPref(name, value);
        else if (typeof value === "string") S.setStringPref(name, value);
      } catch (error) { warnOnce("writing a default setting", error); }
    }
  }

  let started = false;
  let waitTimer = null;
  let obs = null;

  const stopWaiting = () => {
    if (obs) {
      try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
      obs = null;
    }
    if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
  };

  const defaultsReady = seedDefaults();

  const startOnce = async () => {
    if (started || window[INSTANCE_KEY] !== instance) return;
    started = true;
    stopWaiting();
    await defaultsReady;
    if (retired || window[INSTANCE_KEY] !== instance) return;
    try { start(); } catch (e) {
      console.error("[ZenTurbo] failed to start:", e);
    }
  };

  const windowReady = () => {
    try { return !!(window.gBrowserInit ?? gBrowserInit)?.delayedStartupFinished; }
    catch { return false; }
  };

  instance.retire = () => { retired = true; stopWaiting(); };

  if (windowReady()) {
    startOnce();
  } else {
    obs = (subject, topic) => {
      if (topic === "browser-delayed-startup-finished" && subject === window) startOnce();
    };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
    window.addEventListener("unload", stopWaiting, { once: true });

    const deadline = Date.now() + 60000;
    waitTimer = setInterval(() => {
      if (windowReady()) startOnce();
      else if (Date.now() > deadline) stopWaiting();
    }, 500);
  }
})();
