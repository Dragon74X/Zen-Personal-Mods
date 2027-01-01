// ==UserScript==
// @name           Peekflow
// @description    Places Zen's tab hover preview and remembers how unloaded tabs looked.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Peekflow] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzpeekInstance";
  try { window[INSTANCE_KEY]?.retire?.(); } catch (error) { warnOnce("retiring the old copy", error); }
  const instance = { active: false, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzpeek.", S = Services.prefs, HTML = "http://www.w3.org/1999/xhtml";
  const bool = (k, d) => { try { return S.getBoolPref(P + k, d); } catch { return d; } };
  const num = (k, d) => { try { return S.getIntPref(P + k, d); } catch { return d; } };
  const gap = () => { let v = NaN; try { v = parseFloat(S.getStringPref(P + "gap", "6")); } catch {} return Number.isFinite(v) ? v : 6; };

  const OWNED = { "browser.tabs.hoverPreview.enabled": "show", "browser.tabs.hoverPreview.showThumbnails": "pictures" };
  function syncFirefox(release) {
    if (release) for (const w of Services.wm.getEnumerator("navigator:browser")) if (w[INSTANCE_KEY]?.active) return;
    for (const [pref, key] of Object.entries(OWNED)) {
      const saved = P + "saved." + key, had = saved + ".had", applied = saved + ".applied";
      try {
        const wanted = bool(key, true), now = S.getBoolPref(pref, false), owned = S.prefHasUserValue(saved);
        const last = S.getBoolPref(applied, wanted);
        if (release) {
          if (owned && S.prefHasUserValue(pref) && now === last) {
            if (S.getBoolPref(had, false)) S.setBoolPref(pref, S.getBoolPref(saved));
            else S.clearUserPref(pref);
          }
          for (const name of [saved, had, applied]) S.clearUserPref(name);
          continue;
        }
        if (owned && last === wanted) continue;
        if (!owned || now !== last || !S.prefHasUserValue(pref)) {
          S.setBoolPref(had, S.prefHasUserValue(pref));
          S.setBoolPref(saved, now);
        }
        S.setBoolPref(pref, wanted);
        S.setBoolPref(applied, wanted);
      } catch (error) { warnOnce("writing the Firefox preview setting", error); }
    }
  }

  const PLACES = {
    1: ["rightcenter leftcenter", 1, 0], 2: ["leftcenter rightcenter", -1, 0],
    3: ["topcenter bottomcenter", 0, -1], 4: ["bottomcenter topcenter", 0, 1],
    5: ["topright bottomleft", 1, -1], 6: ["topleft bottomright", -1, -1],
    7: ["bottomright topleft", 1, 1], 8: ["bottomleft topright", -1, 1],
  };

  const shots = new WeakMap();
  const captures = new WeakMap(), revisions = new WeakMap();
  const picturesEnabled = () => !retired && bool("show", true) && bool("pictures", true);
  const canCapture = tab => picturesEnabled() && !!tab?.linkedBrowser &&
    !tab.closing && !tab.hasAttribute("pending") && !tab.hasAttribute("discarded");
  const revision = tab => revisions.get(tab) || 0;
  const stateOf = tab => [tab.linkedBrowser, tab.linkedBrowser?.currentURI?.spec,
    tab.linkedBrowser?.browsingContext?.currentWindowGlobal?.innerWindowId, revision(tab)];
  const sameState = (tab, state) => !retired && !tab.closing && !tab.hasAttribute("pending") &&
    stateOf(tab).every((value, i) => value === state[i]);
  function invalidate(tab) {
    if (!tab) return;
    revisions.set(tab, revision(tab) + 1); captures.delete(tab);
    if (live?.tab === tab) { live.canvas.remove(); live = null; }
  }
  function capture(tab) {
    if (!canCapture(tab)) return Promise.resolve(null);
    const state = stateOf(tab), old = captures.get(tab);
    if (old && sameState(tab, old.state)) return old.promise;
    const canvas = document.createElementNS(HTML, "canvas"), dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(280 * dpr); canvas.height = Math.round(140 * dpr);
    const promise = window.PageThumbs.captureTabPreviewThumbnail(tab.linkedBrowser, canvas)
      .then(ok => ok && canCapture(tab) && sameState(tab, state) ? canvas : null, () => null);
    captures.set(tab, { state, promise });
    return promise;
  }
  const onSelect = event => {
    const prev = event.detail?.previousTab, tab = event.target;
    stopResting();
    if (preview && tab === preview.tab) load();
    else {
      endPreview();
      if (viewsOn() && (tab.hasAttribute?.("pending") || tab.hasAttribute?.("discarded"))) {
        const view = views.get(tab), media = mediaOf(view);
        if (media.length) {
          const replay = newReplay();
          Object.assign(replay, { media, origin: view.origin || "" });
          whenRestored(tab, () => sendReplay(tab, replay), () => releaseKeys(replay));
        }
      }
    }
    invalidate(prev); invalidate(tab);
  };
  const onLoaded = event => {
    const tab = event.target;
    if (marked && tab !== marked.tab && event.detail?.changed?.includes(VISUAL)) unpaint(tab);
    if (!event.detail?.changed?.includes("busy")) return;
    invalidate(tab);
    if (tab.hasAttribute?.("busy")) { shots.delete(tab); views.delete(tab); }
  };
  function dropSaved(tab) {
    const id = viewId(tab, false);
    if (id) for (const ext of SAVED_EXTS) IOUtils.remove(PathUtils.join(viewDir(), id + ext), { ignoreAbsent: true }).catch(error => warnOnce("removing a saved view", error));
  }
  const onClose = event => { views.delete(event.target); dropSaved(event.target); if (preview?.tab === event.target) endPreview(); };
  const hostOf = tab => { try { return tab.linkedBrowser.currentURI.host.toLowerCase(); } catch { return ""; } };
  const purgeObserver = { observe(_s, topic, data) {
    if (topic === "browser:purge-session-history") {
      endPreview(); views.clear();
      for (const tab of gBrowser.tabs) shots.delete(tab);
      if (!privateWindow) IOUtils.remove(viewDir(), { recursive: true, ignoreAbsent: true }).catch(error => warnOnce("removing the saved views", error));
    } else if (topic === "browser:purge-session-history-for-domain" && data) {
      const domain = String(data).toLowerCase().replace(/^\./, "");
      for (const tab of gBrowser.tabs) {
        const host = hostOf(tab);
        if (host !== domain && !host.endsWith("." + domain)) continue;
        if (preview?.tab === tab) endPreview();
        views.delete(tab); shots.delete(tab); dropSaved(tab);
      }
    }
  } };
  function clearedOnShutdown() {
    try {
      const P2 = Services.prefs;
      if (!P2.getBoolPref("privacy.sanitize.sanitizeOnShutdown", false)) return false;
      return P2.getBoolPref("privacy.clearOnShutdown_v2.browsingHistoryAndDownloads", true);
    } catch { return false; }
  }

  const VIEW_LIMIT = 40, VIEW_BYTES = 48 * 1024 * 1024, VIEW_KEY = "zzpeekView", VIEW_EXTS = [".webp", ".jpg"];
  const SAVED_EXTS = [...VIEW_EXTS, ".json"];
  const ACTOR = "ZzPeekPage", ACTOR_VERSION = "1.8.2", LINK_MAX = 400, ITEM_MAX = 500;
  const ITEM_KINDS = new Set(["control", "field", "slider", "media"]);
  const goodRect = r => Array.isArray(r) && r.length === 4 && r.every(v => typeof v === "number" && v >= 0 && v <= 1) && r[0] < r[2] && r[1] < r[3];
  const goodCursor = c => typeof c === "string" && /^[a-z-]{1,24}$/.test(c) ? c : "";
  function cleanItems(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const item of list.slice(0, ITEM_MAX)) {
      if (!ITEM_KINDS.has(item?.kind) || !goodRect(item.rect) || typeof item.path !== "string" || item.path.length > 1000 ||
          typeof item.tag !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(item.tag) || typeof item.label !== "string") continue;
      const clean = { kind: item.kind, rect: item.rect, path: item.path, tag: item.tag, label: item.label.slice(0, 80), cursor: goodCursor(item.cursor), loose: item.loose === true };
      if (item.kind === "media") {
        const m = item.media;
        if (!m || !Number.isFinite(m.time) || m.time < 0 || !Number.isFinite(m.duration) || m.duration < 0) continue;
        clean.media = { time: m.time, duration: m.duration, paused: m.paused === true };
      }
      out.push(clean);
    }
    return out;
  }
  function cleanLinks(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const link of list.slice(0, LINK_MAX)) {
      if (typeof link?.href !== "string" || link.href.length > 2048 || !/^https?:\/\//i.test(link.href) || !Array.isArray(link.rects)) continue;
      const rects = link.rects.slice(0, 6).filter(r => Array.isArray(r) && r.length === 4 &&
        r.every(v => typeof v === "number" && v >= 0 && v <= 1) && r[0] < r[2] && r[1] < r[3]);
      if (rects.length) out.push({ href: link.href, rects, ...(link.tabControl === true && { tabControl: true }), blank: link.blank === true, noreferrer: link.noreferrer === true,
        ...(Number.isInteger(link.policy) && link.policy >= 0 && link.policy <= 8 && { policy: link.policy }),
        cursor: goodCursor(link.cursor) });
    }
    return out;
  }
  const shared = () => { try { return ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs").NetUtil; } catch { return null; } };
  function registerPage() {
    const owner = shared();
    if (!owner || owner.__zzpeekLinks === ACTOR_VERSION) return;
    try {
      const id = /^chrome:\/\/sine\/content\/([^/]+)\//.exec(Components.stack.filename)?.[1] || "zz-peekflow";
      let modUri;
      try {
        modUri = Cc["@mozilla.org/chrome/chrome-registry;1"].getService(Ci.nsIChromeRegistry)
          .convertChromeURL(Services.io.newURI(`chrome://sine/content/${id}/`));
      } catch {
        const dir = Services.dirsvc.get("ProfD", Ci.nsIFile);
        for (const seg of ["chrome", "sine-mods", id]) dir.append(seg);
        modUri = Services.io.newFileURI(dir);
      }
      const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
      if (!res.hasSubstitution("zz-peekflow")) res.setSubstitution("zz-peekflow", modUri);
      try { ChromeUtils.unregisterWindowActor(ACTOR); } catch {}
      ChromeUtils.registerWindowActor(ACTOR, {
        parent: { esModuleURI: `resource://zz-peekflow/page-parent.sys.mjs?v=${ACTOR_VERSION}` },
        child: { esModuleURI: `resource://zz-peekflow/page-child.sys.mjs?v=${ACTOR_VERSION}` },
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      owner.__zzpeekLinks = ACTOR_VERSION;
    } catch (e) { console.warn("[Peekflow] page reader unavailable:", e); }
  }
  function unregisterPage() {
    let others = false;
    try { others = [...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && !w.closed && w.Peekflow); } catch {}
    if (others) return;
    try { ChromeUtils.unregisterWindowActor(ACTOR); } catch {}
    const owner = shared();
    if (owner) delete owner.__zzpeekLinks;
  }
  function askPage(global) {
    let ask;
    try {
      ask = global.getActor(ACTOR).sendQuery("capture").then(answer => ({ links: cleanLinks(answer?.links), items: cleanItems(answer?.items),
        policy: typeof answer?.policy === "string" ? answer.policy.toLowerCase().slice(0, 40) : "" }), () => null);
    }
    catch { return Promise.resolve(null); }
    return Promise.race([ask, new Promise(resolve => window.setTimeout?.(() => resolve(null), 300) ?? resolve(null))]);
  }
  const views = new Map();
  const encoding = new WeakMap();
  const viewsOn = () => !retired && bool("switch-preview", true);
  let privateWindow = false;
  try { privateWindow = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(window); } catch {}
  const keepViews = () => viewsOn() && bool("keep-views", false) && !privateWindow;
  const viewDir = () => PathUtils.join(PathUtils.profileDir, "zz-peekflow-views");
  const canView = tab => !retired && !!tab?.linkedBrowser && tab.isConnected && !tab.closing &&
    !tab.hasAttribute("pending") && !tab.hasAttribute("discarded") && !tab.hasAttribute("zen-empty-tab");
  function viewId(tab, create) {
    let id = "";
    try { id = SessionStore.getCustomTabValue(tab, VIEW_KEY) || ""; } catch (error) { warnOnce("reading a tab's saved view id", error); }
    if (!/^[0-9a-f-]{36}$/.test(id)) id = "";
    if (!id && create) {
      id = Services.uuid.generateUUID().toString().slice(1, -1);
      try { SessionStore.setCustomTabValue(tab, VIEW_KEY, id); } catch { return ""; }
    }
    return id;
  }
  function storeView(tab, blob, at = Date.now(), disk = false, alpha = false, page = null) {
    const links = page?.links || null, items = page?.items || null, origin = page?.origin || "", url = page?.url || "", policy = page?.policy || "";
    views.delete(tab);
    views.set(tab, { blob, at, alpha, links, items, origin, policy });
    trimViews();
    if (!disk || !keepViews()) return;
    const id = viewId(tab, true);
    if (!id) return;
    blob.arrayBuffer().then(async buf => {
      if (!keepViews()) return;
      await IOUtils.makeDirectory(viewDir(), { ignoreExisting: true });
      const ext = alpha ? ".webp" : ".jpg";
      await IOUtils.write(PathUtils.join(viewDir(), id + ext), new Uint8Array(buf), { tmpPath: PathUtils.join(viewDir(), id + ".tmp") });
      for (const other of VIEW_EXTS) if (other !== ext) await IOUtils.remove(PathUtils.join(viewDir(), id + other), { ignoreAbsent: true });
      const linksPath = PathUtils.join(viewDir(), id + ".json");
      await IOUtils.writeJSON(linksPath, { url, origin, policy, links, items }, { tmpPath: linksPath + ".tmp" });
    }).catch(error => warnOnce("saving a view", error));
  }
  function trimViews() {
    let bytes = 0;
    for (const { blob } of views.values()) bytes += blob?.size || 0;
    while (views.size > 1 && (views.size > VIEW_LIMIT || bytes > VIEW_BYTES)) {
      const [oldest, { blob }] = views.entries().next().value;
      bytes -= blob?.size || 0;
      views.delete(oldest);
    }
  }
  async function savedView(tab) {
    const id = keepViews() && viewId(tab, false);
    if (!id) return null;
    for (const ext of VIEW_EXTS) {
      const path = PathUtils.join(viewDir(), id + ext);
      try {
        const [bytes, info] = await Promise.all([IOUtils.read(path), IOUtils.stat(path)]);
        const alpha = ext === ".webp";
        let links = null, items = null, origin = "", policy = "";
        try {
          const page = await IOUtils.readJSON(PathUtils.join(viewDir(), id + ".json"));
          let now = "";
          try { now = tab.linkedBrowser.currentURI.spec; } catch {}
          if (typeof page?.url === "string" && page.url && now && now !== page.url) { dropSaved(tab); return null; }
          links = cleanLinks(page?.links); items = cleanItems(page?.items);
          origin = typeof page?.origin === "string" ? page.origin.slice(0, 300) : "";
          policy = typeof page?.policy === "string" ? page.policy.slice(0, 40) : "";
        } catch (error) { if (error.name !== "NotFoundError") warnOnce("reading saved preview details", error); }
        const view = { blob: new Blob([bytes], { type: alpha ? "image/webp" : "image/jpeg" }), at: info.lastModified || 0, alpha, links, items, origin, policy };
        if (!views.has(tab)) { views.set(tab, view); trimViews(); }
        return view;
      } catch (error) { if (error.name !== "NotFoundError") warnOnce("reading a saved preview picture", error); }
    }
    return null;
  }
  const seeThrough = () => { try { return Services.prefs.getBoolPref("browser.tabs.allow_transparent_browser", false); } catch { return false; } };
  const blobOf = (canvas, quality, alpha) => new Promise(resolve => canvas.toBlob(resolve, alpha ? "image/webp" : "image/jpeg", quality));
  async function beforeUnload(tab) {
    const wantView = viewsOn(), wantShot = picturesEnabled() && bool("last-view", true);
    if ((!wantView && !wantShot) || !canView(tab)) return;
    const global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    if (!global) return;
    const state = stateOf(tab), unloadRevision = revision(tab);
    blocked.delete(tab);
    let origin = "", url = "";
    try { origin = global.documentPrincipal?.originNoSuffix || ""; url = tab.linkedBrowser.currentURI.spec; } catch {}
    const storable = keepViews() && window.PageThumbs?.shouldStoreThumbnail
      ? window.PageThumbs.shouldStoreThumbnail(tab.linkedBrowser).catch(() => false) : Promise.resolve(false);
    let bitmap = null, disk = false, page = null;
    const alpha = seeThrough();
    try { [bitmap, disk, page] = await Promise.all([global.drawSnapshot(null, Math.min(window.devicePixelRatio || 1, 2), alpha ? "transparent" : "white"), storable, wantView ? askPage(global) : null]); }
    catch { return; }
    try {
      if (!bitmap || !canView(tab) || !sameState(tab, state)) return;
      const full = document.createElementNS(HTML, "canvas");
      full.width = bitmap.width; full.height = bitmap.height;
      full.getContext("2d").drawImage(bitmap, 0, 0);
      const at = Date.now();
      const current = () => !blocked.has(tab) && revision(tab) === unloadRevision && !tab.closing;
      if (wantView) {
        const made = blobOf(full, 0.85, alpha).then(blob => {
          if (encoding.get(tab) === made) encoding.delete(tab);
          if (!blob || !viewsOn() || !current()) return null;
          storeView(tab, blob, at, disk, alpha, page && { ...page, origin, url });
          return views.get(tab) || null;
        }, () => null);
        encoding.set(tab, made);
      }
      if (wantShot) {
        const dpr = window.devicePixelRatio || 1, small = document.createElementNS(HTML, "canvas");
        small.width = Math.round(280 * dpr); small.height = Math.round(140 * dpr);
        const cropHeight = Math.min(full.height, full.width / 2), cropWidth = cropHeight * 2;
        small.getContext("2d").drawImage(full, 0, 0, cropWidth, cropHeight, 0, 0, small.width, small.height);
        blobOf(small, 0.82, alpha).then(blob => { if (blob && picturesEnabled() && bool("last-view", true) && current()) shots.set(tab, { blob, at }); });
      }
    } finally { bitmap.close?.(); }
  }
  let nativePrepare = null;
  const blocked = new WeakSet();
  function hookUnload() {
    if (nativePrepare || typeof gBrowser.prepareDiscardBrowser !== "function") return;
    const native = nativePrepare = gBrowser.prepareDiscardBrowser;
    const wrapped = async function (tab, ...rest) {
      const picture = retired ? null : Promise.race([beforeUnload(tab).catch(error => warnOnce("capturing a view before unload", error)), new Promise(r => window.setTimeout?.(r, 800) ?? r())]);
      const result = await native.call(this, tab, ...rest);
      await picture;
      if (result === false) { blocked.add(tab); views.delete(tab); shots.delete(tab); }
      return result;
    };
    wrapped.zzPeekflow = true;
    gBrowser.prepareDiscardBrowser = wrapped;
  }
  function unhookUnload() {
    if (!nativePrepare) return;
    if (gBrowser.prepareDiscardBrowser?.zzPeekflow) gBrowser.prepareDiscardBrowser = nativePrepare;
    nativePrepare = null;
  }
  async function pruneViews() {
    if (!keepViews()) return;
    const ids = new Set();
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      try { for (const t of w.gBrowser.tabs) { const id = SessionStore.getCustomTabValue(t, VIEW_KEY); if (id) ids.add(id); } } catch (error) { warnOnce("reading saved view ids", error); }
    }
    let names = [];
    try { names = await IOUtils.getChildren(viewDir()); } catch { return; }
    for (const path of names) {
      const id = PathUtils.filename(path).replace(/\.(jpg|webp|json|tmp)$/, "").replace(/\.json$/, "");
      if (!ids.has(id)) try { await IOUtils.remove(path); } catch (error) { warnOnce("removing an old preview picture", error); }
    }
  }

  let preview = null;
  const previewing = () => resting?.tab ?? (preview && !preview.loading ? preview.tab : null);

  const VISUAL = "visuallyselected";
  let marked = null;
  function unpaint(tab) {
    if (!marked || !tab?.hasAttribute?.(VISUAL)) return;
    tab.removeAttribute(VISUAL);
    marked.cleared.add(tab);
  }
  function markAway() {
    if (!marked) return;
    const selected = gBrowser.selectedTab, away = selected === marked.tab ? null : selected;
    if (marked.away !== away) {
      marked.away?.removeAttribute("zzpeek-away");
      away?.setAttribute("zzpeek-away", "");
      marked.away = away;
    }
    let showing = null;
    try { showing = gBrowser._switcher?.visibleTab; } catch {}
    for (const other of [selected, showing]) if (other !== marked.tab) unpaint(other);
  }
  const announce = (tab, on) => { try { tab.dispatchEvent(new CustomEvent("ZzPeekPreview", { bubbles: true, detail: { on } })); } catch {} };
  function markList(tab) {
    if (marked?.tab !== tab) {
      const cleared = marked?.cleared ?? new Set(), away = marked?.away ?? null;
      if (marked) {
        marked.tab.removeAttribute("zzpeek-previewing");
        if (!marked.had) marked.tab.removeAttribute(VISUAL);
      }
      marked = { tab, had: tab.hasAttribute(VISUAL), away, cleared };
      tab.setAttribute("zzpeek-previewing", "");
      tab.setAttribute(VISUAL, "true");
    }
    markAway();
    try { const strip = tab.closest("arrowscrollbox"); if (strip?.overflowing) strip.ensureElementIsVisible(tab); } catch (error) { warnOnce("scrolling to the previewed tab", error); }
    announce(tab, true);
  }
  function unmarkList() {
    if (!marked) return;
    const { tab, had, away, cleared } = marked;
    marked = null;
    tab.removeAttribute("zzpeek-previewing");
    away?.removeAttribute("zzpeek-away");
    let shown = gBrowser.selectedTab;
    try { if (shown !== tab) shown = gBrowser._switcher?.visibleTab || shown; } catch {}
    if (tab.isConnected) tab.toggleAttribute(VISUAL, tab === shown || had);
    for (const other of cleared) if (other.isConnected && other !== tab) other.toggleAttribute(VISUAL, other === shown);
    announce(tab, false);
  }

  const REST = 220;
  let resting = null;
  function stopResting() {
    if (!resting) return;
    clearTimeout(resting.timer);
    resting = null;
  }
  function rest(tab) {
    stopResting();
    const mine = resting = { tab, timer: null };
    markList(tab);
    const coming = (encoding.get(tab) || savedView(tab)).catch(error => { warnOnce("loading a saved view", error); return null; });
    const settle = (view, rested) => {
      if (resting !== mine || retired) return;
      const unloaded = tab.hasAttribute("pending") || tab.hasAttribute("discarded");
      if (view && unloaded && tab.isConnected && !tab.closing && !tab.selected) { stopResting(); showView(tab, view); }
      else if (rested) {
        stopResting();
        if (tab.isConnected && !tab.closing) gBrowser.selectedTab = tab; else endPreview();
      }
    };
    coming.then(view => settle(view, false));
    mine.timer = setTimeout(() => coming.then(view => settle(view, true)), REST);
  }

  function previewHosts() {
    const out = [], wrapper = document.getElementById("zen-appcontent-wrapper"),
      tabbox = document.getElementById("tabbrowser-tabbox"), browser = document.getElementById("browser");
    const holds = el => el?.contains?.(gBrowser.tabpanels);
    if (holds(wrapper)) out.push([wrapper, "0"]);
    if (holds(tabbox)) out.push([tabbox, "10"]);
    if (holds(wrapper)) out.push([wrapper, "100"]);
    if (holds(browser)) out.push([browser, "1"]);
    out.push([document.documentElement, ""]);
    return out;
  }
  function onTop(el) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    return [[0.5, 0.5], [0.7, 0.6], [0.35, 0.4]].some(([fx, fy]) => {
      const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
      return !!hit && el.contains(hit);
    });
  }
  function mount(el) {
    for (const [host, z] of previewHosts()) {
      el.style.zIndex = z;
      host.append(el);
      placePreview();
      if (onTop(el)) return true;
    }
    return false;
  }
  function placePreview() {
    if (!preview) return;
    const r = gBrowser.tabpanels.getBoundingClientRect(), style = preview.el.style;
    Object.assign(style, { left: "0px", top: "0px" });
    const o = preview.el.getBoundingClientRect();
    Object.assign(style, { left: r.left - o.left + "px", top: r.top - o.top + "px", width: r.width + "px", height: r.height + "px" });
  }
  const hidePages = on => gBrowser.tabpanels?.toggleAttribute?.("zzpeek-hide-pages", on);
  function previewSwitch(tab) {
    if (!viewsOn() || !tab?.isConnected || tab.closing || tab.selected || !(tab.hasAttribute("pending") || tab.hasAttribute("discarded"))) return false;
    if (!gBrowser.tabpanels?.getBoundingClientRect().width) return false;
    const view = views.get(tab);
    if (view) showView(tab, view); else rest(tab);
    return true;
  }
  function showView(tab, view) {
    closePicture();
    stopResting();
    const el = document.createElementNS(HTML, "div");
    el.className = "zzpeek-switch";
    const radius = getComputedStyle(gBrowser.selectedBrowser.closest(".browserSidebarContainer") || gBrowser.selectedBrowser).borderTopLeftRadius;
    el.style.borderRadius = radius;
    const label = Object.assign(document.createElementNS(HTML, "div"), { className: "zzpeek-switch-label" });
    if (view.alpha) el.style.backgroundColor = getComputedStyle(gBrowser.selectedBrowser).backgroundColor;
    const url = URL.createObjectURL(view.blob);
    const img = Object.assign(document.createElementNS(HTML, "img"), { className: "zzpeek-switch-view", alt: "", src: url });
    label.textContent = "Last view" + (Number.isFinite(view.at) && view.at > 0 ? " · " + since(view.at) : "") + " · click to load";
    el.append(img, label);
    preview = { tab, el, img, url, loading: false, timer: null, label, view, replay: newReplay(), sized: null };
    hidePages(true);
    preview.placed = mount(el);
    markList(tab);
    el.addEventListener("mousemove", hovered);
    el.addEventListener("mouseleave", leftLinks);
    window.addEventListener("mousedown", interacted, true);
    window.addEventListener("wheel", interacted, { capture: true, passive: false });
    window.addEventListener("keydown", keyed, true);
    window.addEventListener("resize", placePreview);
    try { preview.sized = new ResizeObserver(placePreview); preview.sized.observe(gBrowser.tabpanels); } catch {}
  }
  function closePicture() {
    if (!preview) return;
    const { el, url, timer, sized, painting } = preview;
    leftLinks();
    preview = null;
    clearTimeout(timer);
    clearTimeout(painting);
    sized?.disconnect();
    hidePages(false);
    el.remove();
    if (url) URL.revokeObjectURL(url);
    window.removeEventListener("mousedown", interacted, true);
    window.removeEventListener("wheel", interacted, true);
    window.removeEventListener("keydown", keyed, true);
    window.removeEventListener("resize", placePreview);
    window.removeEventListener("TabAttrModified", drawn, true);
    window.removeEventListener("SSTabRestored", drawn, true);
  }
  function endPreview() {
    stopResting();
    closePicture();
    unmarkList();
  }
  function load({ click = null, navigate = null } = {}) {
    if (!preview || preview.loading) return;
    leftLinks();
    const tab = preview.tab, replay = preview.replay;
    preview.loading = true;
    preview.el.classList.add("zzpeek-loading");
    preview.label.textContent = "Loading…";
    window.removeEventListener("mousedown", interacted, true);
    window.addEventListener("TabAttrModified", drawn, true);
    window.addEventListener("SSTabRestored", drawn, true);
    preview.timer = setTimeout(fade, 10000);
    watchPaint(tab);
    if (navigate) {
      window.removeEventListener("wheel", interacted, true);
      window.removeEventListener("keydown", keyed, true);
      prepareNavigation(tab);
      if (!tab.selected) gBrowser.selectedTab = tab;
      markAway();
      navigate();
      rescueBlank(tab);
      return;
    }
    if (click) replay.click = click;
    replay.media = mediaOf(preview.view);
    replay.origin = preview.view?.origin || "";
    if (replay.keys.length || click?.item?.kind === "field") holdKeys(replay, tab);
    whenRestored(tab, () => sendReplay(tab, replay), () => releaseKeys(replay));
    if (!tab.selected) gBrowser.selectedTab = tab;
    markAway();
  }
  const LINGER = 1200;
  function watchPaint(tab) {
    const current = preview;
    let tries = 0;
    const again = () => { if (preview === current && ++tries < 80) current.painting = setTimeout(ask, 125); };
    const ask = () => {
      if (preview !== current || retired) return;
      let global = null, ready = false;
      try {
        global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
        ready = !!global && !global.isInitialDocument && global.documentURI?.spec !== "about:blank";
      } catch {}
      if (!ready) { again(); return; }
      let query;
      try { query = global.getActor(ACTOR).sendQuery("painted"); } catch { again(); return; }
      query.then(answer => {
        if (preview !== current) return;
        if (!answer?.painted) { again(); return; }
        current.painting = setTimeout(() => { if (preview === current) { sendEarly(tab, current.replay); fade(); } }, LINGER);
      }, again);
    };
    current.painting = setTimeout(ask, 125);
  }
  const pageFocused = () => {
    const focused = document.activeElement;
    return focused === gBrowser.selectedBrowser || focused === document.documentElement || focused === document.body;
  };
  const isShortcut = event => ((event.ctrlKey || event.metaKey || event.altKey) && !event.getModifierState?.("AltGraph")) || /^F\d+$/.test(event.key);
  const EDIT_KEYS = new Set(["Backspace", "Delete", "Enter", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
  const typing = event => !isShortcut(event) && (event.key.length === 1 || EDIT_KEYS.has(event.key));
  const MODIFIER_KEYS = ["Shift", "Alt", "Control", "Meta", "OS", "AltGraph", "CapsLock", "Escape"];
  const held = new Set();
  function holdKeys(replay, tab) {
    if (replay.onKey) return;
    replay.onKey = event => {
      if (replay.done) return;
      if (gBrowser.selectedTab !== tab || !tab.isConnected) { releaseKeys(replay); return; }
      if (!typing(event) || !pageFocused() || replay.keys.length >= 200) return;
      event.preventDefault(); event.stopPropagation();
      replay.keys.push({ key: event.key, code: event.code, keyCode: event.keyCode });
    };
    window.addEventListener("keydown", replay.onKey, true);
    held.add(replay);
    replay.keyTimer = setTimeout(() => releaseKeys(replay), 15000);
  }
  function releaseKeys(replay) {
    replay.done = true;
    clearTimeout(replay.keyTimer);
    if (replay.onKey) window.removeEventListener("keydown", replay.onKey, true);
    replay.onKey = null;
    held.delete(replay);
  }
  const mediaOf = view => (view?.items || []).filter(item => item.kind === "media");
  const newReplay = () => ({ click: null, scroll: null, keys: [], media: [], origin: "", sent: false, early: false, exposed: false, done: false, onKey: null, keyTimer: null });
  function pageFor(tab, replay) {
    let global = null, origin = "";
    try { global = tab.linkedBrowser.browsingContext.currentWindowGlobal; origin = global?.documentPrincipal?.originNoSuffix || ""; } catch {}
    return global && (!replay.origin || origin === replay.origin) ? global : null;
  }
  const askPageTo = (global, data) => {
    try { return global.getActor(ACTOR).sendQuery("replay", data); }
    catch (e) { return Promise.reject(e); }
  };
  function sendEarly(tab, replay) {
    if (replay.sent || replay.early) return;
    const click = replay.click?.item?.kind === "field" ? null : replay.click, media = replay.media;
    if (!click && !media.length) return;
    const global = pageFor(tab, replay);
    if (!global) return;
    replay.early = true;
    if (click) replay.click = null;
    replay.media = [];
    askPageTo(global, { media, click }).catch(e => warnOnce("replaying early input", e));
  }
  function sendReplay(tab, replay) {
    replay.sent = true;
    if (!preview || preview.replay === replay) window.removeEventListener("keydown", keyed, true);
    const { media, click, scroll } = replay, keys = replay.keys.splice(0);
    if (!media.length && !click && !scroll && !keys.length) { releaseKeys(replay); return; }
    const global = pageFor(tab, replay);
    if (!global) { releaseKeys(replay); return; }
    const ask = data => askPageTo(global, data);
    ask({ media, click, scroll, keys, guard: replay.exposed === true && !replay.early }).then(result => {
      const later = replay.keys.splice(0);
      releaseKeys(replay);
      if (later.length && !result?.keysDropped) ask({ keys: later }).catch(e => warnOnce("replaying late keys", e));
    }, e => { warnOnce("replaying input", e); releaseKeys(replay); });
  }
  function rescueBlank(tab) {
    let seenBusy = false, timer = null;
    const check = () => {
      window.removeEventListener("TabAttrModified", changed, true);
      clearTimeout(timer);
      if (retired || !tab.isConnected || tab.closing || tab.hasAttribute("pending")) return;
      try {
        const browser = tab.linkedBrowser, doc = browser.browsingContext?.currentWindowGlobal?.documentURI?.spec;
        if (doc === "about:blank" && browser.currentURI?.spec !== "about:blank") browser.reload();
      } catch {}
    };
    const changed = event => {
      if (event.target !== tab || !event.detail?.changed?.includes("busy")) return;
      if (tab.hasAttribute("busy")) seenBusy = true; else if (seenBusy) setTimeout(check, 500);
    };
    window.addEventListener("TabAttrModified", changed, true);
    timer = setTimeout(check, 15000);
  }
  function prepareNavigation(tab) {
    try { if (!tab.linkedPanel) (gBrowser.insertBrowser || gBrowser._insertBrowser)?.call(gBrowser, tab); } catch (error) { warnOnce("preparing the tab", error); }
    try { const history = tab.linkedBrowser.browsingContext.sessionHistory; if (history.index !== -1) history.getEntryAtIndex(history.index).hasUserInteraction = true; } catch (error) { warnOnce("marking the tab history", error); }
  }
  function drawn(event) {
    const tab = preview?.tab;
    if (!tab || event.target !== tab || tab.hasAttribute("busy") || tab.hasAttribute("pending")) return;
    if (event.type === "TabAttrModified" && !event.detail?.changed?.includes("busy")) return;
    const current = preview;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (preview === current) fade(); }));
  }
  function fade() {
    const current = preview;
    if (!current) return;
    window.removeEventListener("TabAttrModified", drawn, true);
    window.removeEventListener("SSTabRestored", drawn, true);
    clearTimeout(current.painting);
    if (!current.replay.sent) current.replay.exposed = true;
    hidePages(false);
    current.el.classList.add("zzpeek-gone");
    const quick = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => { if (preview === current) endPreview(); }, quick ? 0 : 200);
  }
  function whenRestored(tab, fn, failed = null) {
    let done = false, back = false, timer = null;
    const finish = ok => {
      if (done) return;
      done = true;
      window.removeEventListener("SSTabRestored", restored, true);
      window.removeEventListener("TabAttrModified", changed, true);
      clearTimeout(timer);
      if (ok && !retired && tab.isConnected && !tab.closing) fn(); else failed?.();
    };
    const ready = () => { if (back && !tab.hasAttribute("busy")) finish(true); };
    const restored = event => { if (event.target === tab) { back = true; ready(); } };
    const changed = event => { if (event.target === tab && event.detail?.changed?.includes("busy")) ready(); };
    window.addEventListener("SSTabRestored", restored, true);
    window.addEventListener("TabAttrModified", changed, true);
    timer = setTimeout(() => finish(false), 10000);
  }
  function pointAt(event) {
    const img = preview?.img;
    if (!img?.naturalWidth || !img.naturalHeight) return null;
    const r = img.getBoundingClientRect(), k = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const fx = (event.clientX - r.left) / k / img.naturalWidth, fy = (event.clientY - r.top) / k / img.naturalHeight;
    return fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1 ? { fx, fy } : null;
  }
  function hitAt(point) {
    const view = preview?.view;
    if (!point || !view) return null;
    const { fx, fy } = point, inside = ([x1, y1, x2, y2]) => fx >= x1 && fx <= x2 && fy >= y1 && fy <= y2;
    let best = null, area = Infinity;
    const consider = (rect, hit) => {
      const size = (rect[2] - rect[0]) * (rect[3] - rect[1]);
      if (inside(rect) && size < area) { best = hit; area = size; }
    };
    for (const link of view.links || []) for (const rect of link.rects) consider(rect, { link });
    for (const item of view.items || []) consider(item.rect, { item });
    return best;
  }
  let overHref = "";
  function hovered(event) {
    if (!preview || preview.loading) return;
    const hit = hitAt(pointAt(event)), href = hit?.link?.href || "";
    preview.el.style.cursor = hit?.link ? hit.link.cursor || "pointer" : hit?.item?.cursor || "";
    if (href === overHref) return;
    overHref = href;
    preview.el.toggleAttribute("zzpeek-over-link", !!href);
    try { window.XULBrowserWindow?.setOverLink(href); } catch (error) { warnOnce("showing the link address", error); }
  }
  function leftLinks() {
    if (preview) preview.el.style.cursor = "";
    if (!overHref) return;
    overHref = "";
    preview?.el.removeAttribute("zzpeek-over-link");
    try { window.XULBrowserWindow?.setOverLink(""); } catch (error) { warnOnce("clearing the link address", error); }
  }
  const referrerFor = (page, policy) => {
    try { return new (Components.Constructor("@mozilla.org/referrer-info;1", "nsIReferrerInfo", "init"))(policy ?? Ci.nsIReferrerInfo.EMPTY, true, page); } catch { return null; }
  };
  function sameSection(source, href, control) {
    try {
      const a = new URL(source), b = new URL(href);
      if (a.origin !== b.origin || !/^https?:$/.test(a.protocol)) return false;
      const route = u => /^#!?\//.test(u.hash) ? u.hash : "";
      if (route(a) !== route(b)) return false;
      const path = u => u.pathname.replace(/\/+$/, "");
      const base = p => p.replace(/^(.*\/\d+)\/(?:overview|description|files|images|videos|posts|comments|discussion|bugs|logs|stats|changelog|versions|reviews|details|articles|docs)$/i, "$1");
      if (control) return true;
      if (base(path(a)) !== base(path(b))) return false;
      const params = u => {
        const q = new URLSearchParams(u.search);
        for (const k of [...q.keys()]) if (/^(?:tab|subtab|section|panel|view|activeTab|utm_[a-z]+|fbclid|gclid|msclkid)$/i.test(k)) q.delete(k);
        q.sort();
        return q.toString();
      };
      return params(a) === params(b);
    } catch { return false; }
  }
  async function follow(link, newTab) {
    const source = preview, tab = source.tab;
    let uri;
    try { uri = Services.io.newURI(link.href); } catch { load(); return; }
    if (uri.scheme !== "https" && uri.scheme !== "http") { load(); return; }
    const userContextId = tab.userContextId || 0;
    const section = !newTab && !link.blank && sameSection(tab.linkedBrowser?.currentURI?.spec, link.href, link.tabControl);
    if (!section) try {
      const router = window.TabRouter;
      const selected = await (router?.selectOpenPage ?? router?.switchIfOpen)?.(link.href, userContextId, tab);
      if (selected) { if (preview === source) endPreview(); return; }
    } catch (error) { warnOnce("switching to an open tab", error); }
    if (preview !== source || !tab.isConnected || tab.closing) return;
    let page = null;
    try { page = tab.linkedBrowser.currentURI; } catch {}
    const attrs = { userContextId, privateBrowsingId: privateWindow ? 1 : 0 };
    let triggeringPrincipal;
    try {
      triggeringPrincipal = page && (page.scheme === "https" || page.scheme === "http")
        ? Services.scriptSecurityManager.createContentPrincipal(page, attrs) : Services.scriptSecurityManager.createNullPrincipal(attrs);
    } catch { load(); return; }
    const quiet = link.noreferrer || (link.policy == null && preview.view?.policy === "no-referrer");
    const referrerInfo = page && !quiet ? referrerFor(page, link.policy) : null;
    const folderLink = !section && tab.hasAttribute("zzgf-page-tab") && window.Groupflow?.pageKey &&
      window.Groupflow.pageKey(page?.spec) !== window.Groupflow.pageKey(link.href);
    if (newTab || link.blank || folderLink) {
      const background = newTab ? Services.prefs.getBoolPref("browser.tabs.loadInBackground", true)
        : link.blank && Services.prefs.getBoolPref("browser.tabs.loadDivertedInBackground", false);
      openBeside(tab, link.href, { triggeringPrincipal, referrerInfo, userContextId }, background);
      return;
    }
    load({ navigate: () => {
      try { tab.linkedBrowser.loadURI(uri, { triggeringPrincipal, referrerInfo }); }
      catch (e) { console.warn("[Peekflow] cannot follow link:", e); }
    } });
  }
  function openBeside(tab, href, params, background) {
    const split = tab.group?.hasAttribute?.("split-view-group") ? tab.group : null;
    const group = split ? split.group : tab.group, last = split?.tabs?.at?.(-1) || tab;
    const options = { ...params, inBackground: background, tabIndex: gBrowser.tabs.indexOf(last) + 1 };
    if (group) options.tabGroup = group;
    let added = null;
    try { added = gBrowser.addTab(href, options); } catch (e) { console.warn("[Peekflow] cannot open link:", e); return; }
    if (added && !added.openerTab) { try { added.openerTab = tab; } catch (error) { warnOnce("setting the parent of the new tab", error); } }
    if (added && !background) gBrowser.selectedTab = added;
  }
  const MODIFIERS = event => (event.ctrlKey ? 2 : 0) | (event.metaKey ? 8 : 0);
  function interacted(event) {
    if (!preview || !preview.el.contains(event.originalTarget?.nodeType === 1 ? event.originalTarget : event.originalTarget?.parentElement)) return;
    const replay = preview.replay;
    if (event.type === "wheel") {
      if (replay.sent) return;
      event.preventDefault(); event.stopPropagation();
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      const point = pointAt(event), unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (gBrowser.tabpanels?.clientHeight || 600) : 1;
      if (point) {
        replay.scroll ??= { fx: point.fx, fy: point.fy, dx: 0, dy: 0 };
        replay.scroll.dx += (event.deltaX || 0) * unit;
        replay.scroll.dy += (event.deltaY || 0) * unit;
      }
      if (!preview.loading) load();
      return;
    }
    event.preventDefault(); event.stopPropagation();
    if (preview.loading) return;
    const point = pointAt(event), hit = hitAt(point);
    if (hit?.link && (event.button === 0 || event.button === 1)) { follow(hit.link, event.button === 1 || event.ctrlKey || event.metaKey); return; }
    let click = null;
    if (point && event.button === 0 && hit?.item) {
      click = { fx: point.fx, fy: point.fy, button: event.button, modifiers: MODIFIERS(event) };
      if (hit?.item) {
        const [x1, y1, x2, y2] = hit.item.rect;
        Object.assign(click, { item: hit.item, rx: (point.fx - x1) / (x2 - x1), ry: (point.fy - y1) / (y2 - y1) });
      }
    }
    load({ click });
  }
  const editingChrome = () => {
    const el = document.activeElement;
    return !!el && (el.localName === "input" || el.localName === "textarea" || el.isContentEditable || !!el.closest?.("#urlbar, findbar, .findbar-textbox"));
  };
  function keyed(event) {
    if (!preview || editingChrome()) return;
    if (event.key === "Escape" && !preview.loading) { event.preventDefault(); event.stopPropagation(); endPreview(); return; }
    if (MODIFIER_KEYS.includes(event.key)) return;
    if (isShortcut(event)) { if (!preview.loading) load(); return; }
    if (preview.loading || !pageFocused() || !typing(event)) return;
    const replay = preview.replay;
    event.preventDefault(); event.stopPropagation();
    replay.keys.push({ key: event.key, code: event.code, keyCode: event.keyCode });
    load();
  }

  let tabPanel = null, panel = null, current = null, retired = false;
  let shotImg = null, shotBlob = null, shotURL = null;
  let live = null;
  let captureId = 0;
  const ago = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  function since(ms) {
    const s = (ms - Date.now()) / 1000;
    for (const [unit, size] of [["day", 86400], ["hour", 3600], ["minute", 60]]) {
      if (Math.abs(s) >= size) return ago.format(Math.round(s / size), unit);
    }
    return "just now";
  }
  function dress() {
    const tab = current, pictures = picturesEnabled();
    if (!pictures) {
      captureId++;
      if (current) invalidate(current);
      live?.canvas.remove();
      live = null;
      shotImg?.remove();
    }
    if (!panel || !tab) return;
    const box = panel.querySelector(".tab-preview-thumbnail-container");
    const text = panel.querySelector(".tab-preview-text-container");
    const unloaded = tab.hasAttribute("pending") || tab.hasAttribute("discarded"), selected = tab.selected;
    if (!pictures) box?.classList.add("hide-thumbnail");
    const shot = unloaded && !selected && pictures && bool("last-view", true) ? shots.get(tab) : null;
    let picture = pictures && selected && live?.tab === tab ? live.canvas : null;
    if (shot) {
      if (shotBlob !== shot.blob) {
        if (shotURL) URL.revokeObjectURL(shotURL);
        shotURL = URL.createObjectURL(shot.blob);
        shotImg ??= Object.assign(document.createElementNS(HTML, "img"), { className: "zzpeek-shot", alt: "" });
        shotImg.src = shotURL;
        shotBlob = shot.blob;
      }
      picture = shotImg;
    }
    if (box && picture) {
      if (box.firstChild !== picture) box.replaceChildren(picture);
      box.classList.remove("hide-thumbnail");
    }
    for (const own of [shotImg, live?.canvas]) if (own && own !== picture && own.isConnected) own.remove();
    let line = text?.querySelector(":scope > .zzpeek-seen");
    if (text && !line) {
      line = Object.assign(document.createElementNS(HTML, "div"), { className: "zzpeek-seen" });
      text.append(line);
    }
    if (line) {
      const used = shot?.at ?? tab.lastAccessed;
      line.hidden = !unloaded && !selected;
      line.textContent = selected ? "Current tab" : !unloaded ? "" : Number.isFinite(used) && used > 0
        ? `Unloaded · ${shot ? "seen" : "last used"} ${since(used)}` : "Unloaded";
    }
  }
  const hoverEnded = event => invalidate(event.target);
  function adopt() {
    if (tabPanel || !bool("show", true)) return;
    const strip = gBrowser.tabContainer;
    try { strip.ensureTabPreviewPanelLoaded?.(); } catch (error) { warnOnce("loading Zen's preview panel", error); }
    tabPanel = strip.previewPanel?.tabPanel ?? null;
    panel = document.getElementById("tab-preview-panel");
    if (!tabPanel || !panel) { tabPanel = null; return; }
    const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(tabPanel), "popupOptions")?.get;
    Object.defineProperty(tabPanel, "popupOptions", {
      configurable: true,
      get() {
        const place = PLACES[num("place", 0)];
        if (!place) return own.call(this);
        const g = gap();
        return { position: place[0], x: place[1] * g, y: place[2] * g };
      },
    });
    const activate = Object.getPrototypeOf(tabPanel).activate;
    tabPanel.activate = function (tab) {
      const request = ++captureId;
      current = tab;
      if (live?.tab !== tab) { live?.canvas.remove(); live = null; }
      if (tab?.selected && canCapture(tab)) {
        capture(tab).then(canvas => {
          if (!canvas || !canCapture(tab) || current !== tab || request !== captureId) return;
          canvas.className = "zzpeek-shot";
          live = { tab, canvas };
          dress();
        });
      }
      return activate.call(this, tab);
    };
    panel.addEventListener("TabPreviewUpdated", dress);
  }
  function release() {
    captureId++;
    if (tabPanel) {
      delete tabPanel.popupOptions;
      delete tabPanel.activate;
    }
    panel?.removeEventListener("TabPreviewUpdated", dress);
    panel?.querySelectorAll(".zzpeek-seen").forEach(n => n.remove());
    shotImg?.remove();
    live?.canvas.remove();
    if (shotURL) URL.revokeObjectURL(shotURL);
    tabPanel = panel = current = shotImg = shotBlob = shotURL = live = null;
  }

  const observer = { observe(_, __, name) {
    if (name.startsWith(P + "saved.")) return;
    if (name === P + "switch-preview" && !viewsOn()) { endPreview(); views.clear(); }
    if ((name === P + "keep-views" || name === P + "switch-preview") && !keepViews() && !privateWindow) {
      try {
        if (Services.wm.getMostRecentWindow("navigator:browser") === window)
          IOUtils.remove(viewDir(), { recursive: true, ignoreAbsent: true }).catch(error => warnOnce("removing the saved views", error));
      } catch (error) { warnOnce("removing the saved views", error); }
    }
    syncFirefox(false);
    if (!picturesEnabled()) {
      for (const tab of gBrowser.tabs) invalidate(tab);
    }
    if (!bool("show", true)) release(); else { adopt(); dress(); }
  } };
  let obs = null;
  const stopWaiting = () => {
    if (!obs) return;
    try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
    obs = null;
  };
  function start() {
    instance.active = true;
    syncFirefox(false);
    adopt();
    S.addObserver(P, observer);
    window.addEventListener("TabSelect", onSelect, true);
    window.addEventListener("TabHoverEnd", hoverEnded, true);
    window.addEventListener("TabClose", hoverEnded, true);
    window.addEventListener("TabAttrModified", onLoaded, true);
    window.addEventListener("TabClose", onClose, true);
    for (const topic of ["browser:purge-session-history", "browser:purge-session-history-for-domain"]) { try { Services.obs.addObserver(purgeObserver, topic); } catch {} }
    hookUnload();
    registerPage();
    window.Peekflow = { previewSwitch, previewing, endPreview };
    if (clearedOnShutdown() && !privateWindow) { try { IOUtils.remove(viewDir(), { recursive: true, ignoreAbsent: true }).catch(error => warnOnce("removing the saved views", error)); } catch (error) { warnOnce("removing the saved views", error); } }
    pruneTimer = window.setTimeout?.(() => { if (!retired) pruneViews(); }, 60000) ?? null;
  }
  let pruneTimer = null;
  function cleanup() {
    if (retired) return;
    retired = true;
    stopWaiting();
    instance.active = false;
    try { S.removeObserver(P, observer); } catch {}
    window.removeEventListener("TabSelect", onSelect, true);
    window.removeEventListener("TabHoverEnd", hoverEnded, true);
    window.removeEventListener("TabClose", hoverEnded, true);
    window.removeEventListener("TabAttrModified", onLoaded, true);
    window.removeEventListener("TabClose", onClose, true);
    for (const topic of ["browser:purge-session-history", "browser:purge-session-history-for-domain"]) { try { Services.obs.removeObserver(purgeObserver, topic); } catch {} }
    window.clearTimeout?.(pruneTimer);
    unhookUnload();
    endPreview();
    for (const replay of [...held]) releaseKeys(replay);
    views.clear();
    try { if (window.Peekflow?.previewSwitch === previewSwitch) delete window.Peekflow; } catch {}
    unregisterPage();
    release();
  }
  instance.retire = cleanup;
  window.addEventListener("unload", cleanup, { once: true });
  try { window.addUnloadListener?.(() => { cleanup(); if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-peekflow") === "release") syncFirefox(true); }); } catch (error) { warnOnce("registering the unload handler", error); }

  const startOnce = () => {
    stopWaiting();
    try { start(); } catch (e) { console.error("[Peekflow] failed to start:", e); }
  };
  if (window.gBrowserInit?.delayedStartupFinished) startOnce();
  else {
    obs = subject => { if (subject === window) startOnce(); };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
  }
})();
