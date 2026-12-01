// ==UserScript==
// @name           Zen Turbo
// @description    Preference packs and session-scoped startup connection warmup.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";

  // ---- single instance ---------------------------------------------------
  // Sine has two injection paths and only one of them checks whether this
  // script is already in the window, so a rebuild can install a second copy.
  // Retire whatever is here, then claim the window. instance.retire is the
  // pending startup observer until start() swaps in the real cleanup.
  const INSTANCE_KEY = "__zzturboInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch {}
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzturbo.";
  const bool = (k, d) => { try { return Services.prefs.getBoolPref(P + k, d); } catch { return d; } };
  // Types are CHECKED, never guessed by attempting reads. Calling
  // getIntPref on a string pref (or getStringPref on a bool) throws
  // NS_ERROR_UNEXPECTED, and Firefox logs every one even when it is
  // caught -- and num() runs per tab per sweep, so that logs continuously.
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

  // Only one window should own pref application; every window may warm
  // connections (hover is per-window anyway).
  const isMainAppWindow = () =>
    Services.wm.getMostRecentWindow("navigator:browser") === window;

  // ---- pref packs ---------------------------------------------------------
  // Each pack is a named, toggleable set. Values here are the tuned ones;
  // what the profile had before is snapshotted so turning a pack off puts
  // things back EXACTLY, including "no user value at all". A pref whose
  // current value no longer matches what this mod set is left alone -- the
  // user changed it by hand and owns it now.
  const PACKS = {
    // Connection limits, pacing, and DNS/TLS cache values; no timing claim.
    // (No DNS entry count: Firefox 161 already keeps 3200, more than the 2000
    // this asked for; an earlier capture of it is handed back on sync.)
    network: [
      ["network.http.max-persistent-connections-per-server", 10],
      ["network.http.pacing.requests.enabled", false],
      ["network.dnsCacheExpiration", 3600],
      ["network.ssl_tokens_cache_capacity", 32768],
    ],
    // Reuse Firefox's native page-link hover preconnect on HTTPS pages.
    predictor: [
      ["network.predictor.enable-hover-on-ssl", true],
    ],
    // Requests a 64 MiB media memory cache; actual reuse depends on workload.
    media: [
      ["media.memory_cache_max_size", 65536],
    ],
    // Forces GPU paths Mozilla blocklists conservatively. Only changes
    // anything on hardware where they are OFF; on broken drivers it can
    // glitch, and turning the pack off restores the profile exactly.
    gfx: [
      ["gfx.webrender.all", true],

    ],
  };

  // Packs default ON when the pref has not been written yet, EXCEPT these.
  // Without this, a pack whose preferences.json default is false would still
  // apply on a profile where Sine has not yet written the pref -- which is
  // what the plain `bool(..., true)` below used to do to the gfx pack.
  // Appearance belongs to the styling mods, so nothing that only changes how
  // the browser LOOKS gets a pack here.
  const PACK_DEFAULTS = { gfx: false };

  const SAVED = P + "saved-prefs";   // JSON: { prefName: {had:bool, v:value} }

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

  // A pref this browser does not have is not a tuning opportunity, it is a
  // dead entry: Firefox renames and removes prefs, and setting one it no
  // longer reads silently creates a user pref that does nothing forever, while
  // status() still reports the pack as managing it. That is exactly the snake
  // oil this mod promises not to be, so it is checked rather than assumed.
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
      // An existing snapshot means this pack already applied. Re-syncing
      // must not overwrite a later user edit, including after a restart.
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
      if (s === undefined) continue;                 // never touched by us
      // The user changed it since we set it; it is theirs now.
      if (getAny(name) !== v) { delete saved[name]; changed = true; continue; }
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

  // A pack that no longer exists can still own prefs in the snapshot written
  // while it did; with the pack gone nothing would revert them. Give back
  // anything the current packs no longer claim, unless it was changed since.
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
      // Firefox's own hover preconnection only when that is the chosen way;
      // otherwise Turbo's (links you rest on, or same site) does the work.
      const wanted = bool("pack-" + packName, PACK_DEFAULTS[packName] ?? true) && (packName !== "predictor" || num("hover-scope", 0) === 2);
      const updated = !release && wanted
        ? applyPack(packName, saved) : revertPack(packName, saved);
      changed ||= updated;
    }
    if (changed) writeSaved(saved);
  }

  // ---- speculative connection warmup -------------------------------------
  // Pre-opens TCP + TLS to an origin so the next real request rides a warm
  // socket: DNS, handshake and certificate work happen during the hover or
  // at idle instead of after the click. The connection carries the right
  // container (OriginAttributes), otherwise it would warm a pool the actual
  // request never uses.
  const recentWarm = new Map();          // origin|ctx -> last warm time

  // Correlates navigation origin/container with recent warmup requests.
  // The keep-alive pref is a heuristic window, not an observed socket lifetime;
  // these counters cannot establish connection reuse or time saved.
  const warmTtlMs = () => prefNum("network.http.keep-alive.timeout", 115) * 1000;
  const stats = { warmed: 0, hits: 0, cold: 0, byOrigin: new Map() };
  const ORIGIN_MAX = 200;                // as bounded as recentWarm, and for the same reason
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
  // A private window's warmups go to the private connection pool, never
  // the normal one: the origin attributes carry privateBrowsingId, and a
  // socket opened for a private tab is not one a normal tab can reuse.
  const isPrivate = () => {
    try {
      return ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs")
        .PrivateBrowsingUtils.isWindowPrivate(window);
    } catch { return false; }
  };
  // The window's docShell goes with each request, as Firefox's own address
  // bar sends it. Without it Firefox refuses every speculative connection
  // while any proxy filter is registered (NS_ERROR_FAILURE, to keep a DNS
  // lookup from going around a proxy), and one usually is. With it, the
  // proxy decision runs first and Firefox skips the connection when the
  // site would go through a proxy.
  const connectCallbacks = () => {
    try { return window.docShell?.QueryInterface(Ci.nsIInterfaceRequestor) || null; } catch { return null; }
  };
  function warm(uriLike, userContextId = 0) {
    try {
      const uri = typeof uriLike === "string" ? Services.io.newURI(uriLike) : uriLike;
      if (!uri || uri.scheme !== "https") return;   // encrypted connections only
      const key = uri.prePath + "|" + userContextId;
      const now = Date.now();
      const last = recentWarm.get(key) || 0;
      // Throttle repeat requests using half the configured keep-alive value.
      // No socket state is observed here.
      if (recentWarm.has(key) && now - last < warmTtlMs() / 2) return;
      // The principal-taking API derives the destination partition key,
      // including after HSTS upgrade. WithOriginAttributes uses it verbatim.
      const oa = { userContextId, privateBrowsingId: isPrivate() ? 1 : 0 };
      const principal = Services.scriptSecurityManager.createContentPrincipal(uri, oa);
      Services.io.speculativeConnect(uri, principal, connectCallbacks(), false);
      recentWarm.set(key, now);
      if (recentWarm.size > 200) recentWarm.delete(recentWarm.keys().next().value);
      if (bool("measure", false)) { stats.warmed++; bumpOrigin(uri.prePath, "warmed"); }
      note(`requested ${uri.prePath}${userContextId ? ` [container ${userContextId}]` : ""}`);
    } catch (e) { note(`warm failed: ${e}`); }
  }

  // ---- link hover --------------------------------------------------------
  // Firefox announces every hovered link (OverLink). A link the pointer rests
  // on for a moment gets a connection, in the tab's container; sweeping
  // across links contacts nobody. Same site only, if chosen, never reaches
  // another site. Only a connection: no request, no cookies.
  const HOVER_REST_MS = 250;
  let hoverTimer = null, hoverURL = "";
  function onOverLink(event) {
    const url = event?.detail?.url || "";
    clearTimeout(hoverTimer); hoverTimer = null; hoverURL = url;
    const scope = num("hover-scope", 0);
    if (!url || retired || scope === 2 || !bool("pack-predictor", PACK_DEFAULTS.predictor ?? true)) return;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (retired || hoverURL !== url) return;
      let uri = null;
      try { uri = Services.io.newURI(url); } catch { return; }
      if (uri.scheme !== "https") return;
      const tab = gBrowser.selectedTab, page = tab?.linkedBrowser?.currentURI;
      if (scope === 1) {
        let same = false;
        try { same = !!page && Services.eTLD.getBaseDomain(page) === Services.eTLD.getBaseDomain(uri); } catch {}
        if (!same) return;
      }
      warm(uri, parseInt(tab?.getAttribute?.("usercontextid") || "0", 10) || 0);
    }, HOVER_REST_MS);
  }

  let warmupTimer = null, warmIdle = null, startupDue = false;
  const startupWarmTimers = new Set();
  let warmupEpoch = 0;
  // While the startup warmup is due, a tab selection or a change in the
  // selected tab's loading state may be the moment it can run.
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
  // Favorites (Essentials/pinned tabs) use Firefox's existing tab hover
  // warmup and SessionStore.speculativeConnectOnTabHover, including containers.
  // A second request here bypassed native connectionPrepared deduplication.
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

  // ---- startup warmup -----------------------------------------------------
  // Up to 20 sites, requests 250 ms apart. A warmup is only a connection
  // (DNS, TCP, TLS): no request, so no cookies either way. Encrypted sites
  // only. By default the sites are those of open tabs, most recently used
  // first, each in its tab's container: the connection is the one that tab
  // will use, and no site you do not have open is contacted. History's most
  // visited sites (default container) remain a choice.
  // Successful handshakes and later connection reuse are not observed.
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
        try { const state = JSON.parse(SessionStore.getTabState(t)); url = state.entries?.[(state.index || state.entries.length) - 1]?.url || ""; } catch {}
      }
      let uri = null;
      try { uri = Services.io.newURI(url); } catch {}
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
    // Process owner survives window close/reinjection; browser restart resets it.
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
      // The query can outlive either this script generation or a live
      // settings change. In both cases its result is stale and must not
      // enqueue a fresh batch of timers.
      if (retired || epoch !== warmupEpoch || !bool("startup-warmup", true)) return;
      let delay = 0;
      for (const [origin, ctx] of sites) {
        const id = setTimeout(() => {
          startupWarmTimers.delete(id);
          if (!retired && epoch === warmupEpoch && bool("startup-warmup", true)) warm(origin, ctx);
        }, delay);
        startupWarmTimers.add(id);
        delay += 250;                    // spread, not burst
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

  // Match top-level navigations to recent origin/container request records.
  const navListener = {
    onLocationChange(browser, wp, _req, uri, flags) {
      // Subframes report here too, and an ad frame is not the navigation
      // the warmup was for: counting them made the hit rate a fiction.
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

  // ---- wiring -------------------------------------------------------------
  // Only the strips that move are marked. A single mark on :root restyled
  // every workspace's tab strip twice per switch, which cost more main-thread
  // and style time than the motion it was meant to spare.
  let smoothingObserver = null, smoothingTimer = null, smoothingMarked = false;
  const smoothed = new Set();
  // Zen moves "active" to the new space before it starts the slide, so the
  // space being left is remembered from those records until the slide begins.
  const leaving = new Set();
  function stopSmoothing() {
    clearTimeout(smoothingTimer); smoothingTimer = null;
    for (const strip of smoothed) strip.removeAttribute("zzturbo-smoothing");
    smoothed.clear();
  }
  // A click or shortcut moves the space being left and the one becoming
  // active. A swipe can drag either neighbour, so it marks every strip.
  function movingStrips() {
    const all = swiping(), out = [...leaving];
    for (const space of document.querySelectorAll("zen-workspace")) if (all || space.hasAttribute("active")) out.push(space);
    for (const box of document.querySelectorAll(".zen-essentials-container")) if (all || !box.hasAttribute("hidden")) out.push(box);
    leaving.clear();
    return out.filter(strip => strip.isConnected);
  }
  // Zen marks a trackpad swipe on the tab scroller (ZenSpacesSwipe.mjs) and a
  // workspace slide on #navigator-toolbox, never on :root.
  const swiping = () => !!document.getElementById?.("tabbrowser-arrowscrollbox")?.hasAttribute("swipe-gesture");
  const sliding = () => !!document.getElementById?.("navigator-toolbox")?.hasAttribute("animating-background") || swiping();
  function syncSmoothing(records) {
    for (const record of records || [])
      if (record.attributeName === "active" && record.target?.localName === "zen-workspace") leaving.add(record.target);
    const marked = sliding();
    if (!marked || !bool("smooth-workspace-switch", true)) {
      stopSmoothing(); smoothingMarked = false; return;
    }
    // A stuck native animation marker must not freeze tab effects indefinitely:
    // once the timer has released them, nothing is marked until it clears.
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
            k => [k, bool("pack-" + k, PACK_DEFAULTS[k] ?? true)])),
          managedPrefs: Object.keys(saved),
          // Prefs this build does not have. Anything listed here is dead
          // weight in a pack and should be removed from the mod.
          unknownPrefs: [...unknown],
          hoverWarmup: "native tab hover (including Favorites/Essentials)",
          startupWarmup: bool("startup-warmup", true),
          warmupRequests: stats.warmed,
          recentOriginContexts: recentWarm.size,
        };
      },
      // Navigation correlation only; no socket-reuse or timing measurements.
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
      warm,                              // ZenTurbo.warm("https://example.com")
      log: () => log.map(([t, m]) => `${new Date(t).toLocaleTimeString()}  ${m}`),
    };
    note("loaded");

    // Sine cleanup and window unload can both run; retire this copy once.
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
    // Registered with Sine, so an update re-injects this script live, no
    // restart: Sine calls cleanup, then loads the new file into the same
    // window, and the instance guard at the top retires whatever copy is
    // still here. Safe now that start() is contained and the top level
    // does nothing that can throw; the DOM unload listener above still
    // releases everything when the window closes.
    try { window.addUnloadListener?.(() => {
      cleanup();
      if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-zen-turbo") === "release") syncPacks(true);
    }); } catch {}
    instance.retire = cleanup;
  }


  // ---- declared defaults --------------------------------------------------
  // Native defaults serve CSS, Sine and runtime readers alike. Existing user
  // values always win, including values previously seeded into the user branch.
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
      } catch {}
    }
  }

  // ---- startup ------------------------------------------------------------
  // browser-delayed-startup-finished fires once. A script injected after it
  // -- Sine's rebuild path does that -- would wait forever, so the observer
  // is backed by a bounded poll and startOnce() makes whichever loses a
  // no-op. start() is wrapped: a throw here escapes into Sine's injection
  // loop, which does not catch, and every mod queued after this one is never
  // injected.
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

  // Seed before starting where possible. start() reads prefs immediately, so
  // a mod that starts first would run one session on the wrong fallbacks.
  const defaultsReady = seedDefaults();

  const startOnce = async () => {
    // A newer copy of this script may have claimed the window while this one
    // was waiting; that copy owns the registrations, so this one stays quiet.
    if (started || window[INSTANCE_KEY] !== instance) return;
    started = true;
    stopWaiting();
    await defaultsReady;
    if (retired || window[INSTANCE_KEY] !== instance) return;
    try { start(); } catch (e) {
      console.error("[ZenTurbo] failed to start:", e);
    }
  };

  // Read through the window first, then the bare global. A sub-script loaded
  // with the window as its target sees the same object either way, but that
  // is a property of how Sine loads us, not a guarantee -- and reading only
  // one of the two is how this check silently returns false in a window that
  // is in fact ready.
  const windowReady = () => {
    try { return !!(window.gBrowserInit ?? gBrowserInit)?.delayedStartupFinished; }
    catch { return false; }
  };

  // Until start() swaps in the real cleanup, releasing this copy means
  // dropping whatever it is waiting on.
  instance.retire = () => { retired = true; stopWaiting(); };

  if (windowReady()) {
    startOnce();
  } else {
    obs = (subject, topic) => {
      if (topic === "browser-delayed-startup-finished" && subject === window) startOnce();
    };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
    // A window closed before delayed startup never fires the topic, and the
    // observer service would keep this whole window alive for the session.
    window.addEventListener("unload", stopWaiting, { once: true });

    // The backstop. In the failure above the window is ALREADY past delayed
    // startup, so the first tick starts the mod half a second later. Bounded,
    // because a window that never gets there is not one this mod belongs in.
    const deadline = Date.now() + 60000;
    waitTimer = setInterval(() => {
      if (windowReady()) startOnce();
      else if (Date.now() > deadline) stopWaiting();
    }, 500);
  }
})();
