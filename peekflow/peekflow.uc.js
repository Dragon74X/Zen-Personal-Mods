// ==UserScript==
// @name           Peekflow
// @description    Places Zen's tab hover preview and remembers how unloaded tabs looked.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";

  // One copy per window: a second injection retires the first.
  const INSTANCE_KEY = "__zzpeekInstance";
  try { window[INSTANCE_KEY]?.retire?.(); } catch {}
  const instance = { active: false, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzpeek.", S = Services.prefs, HTML = "http://www.w3.org/1999/xhtml";
  const bool = (k, d) => { try { return S.getBoolPref(P + k, d); } catch { return d; } };
  const num = (k, d) => { try { return S.getIntPref(P + k, d); } catch { return d; } };
  const gap = () => { let v = NaN; try { v = parseFloat(S.getStringPref(P + "gap", "6")); } catch {} return Number.isFinite(v) ? v : 6; };

  // ---- Firefox's own switches ----------------------------------------------
  // The preview and its picture are Firefox prefs. Peekflow sets them from its
  // own settings; when Peekflow is removed or turned off, the last window
  // restores only the overrides still owned by us.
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
        if (owned && last === wanted) continue; // Unrelated settings must not overwrite a later manual edit.
        if (!owned || now !== last || !S.prefHasUserValue(pref)) {
          S.setBoolPref(had, S.prefHasUserValue(pref));
          S.setBoolPref(saved, now);
        }
        S.setBoolPref(pref, wanted);
        S.setBoolPref(applied, wanted);
      } catch {}
    }
  }

  // ---- where the preview opens ---------------------------------------------
  // Anchor corner, then the preview's own corner, as XUL popups take them.
  const PLACES = {
    1: ["rightcenter leftcenter", 1, 0], 2: ["leftcenter rightcenter", -1, 0],
    3: ["topcenter bottomcenter", 0, -1], 4: ["bottomcenter topcenter", 0, 1],
    5: ["topright bottomleft", 1, -1], 6: ["topleft bottomright", -1, -1],
    7: ["bottomright topleft", 1, 1], 8: ["bottomleft topright", -1, 1],
  };

  // ---- last views of unloaded tabs -------------------------------------------
  // A tab is photographed once, right before it unloads (see beforeUnload):
  // switching tabs takes no pictures. The small hover picture is a JPEG blob
  // held in memory against the tab: closing the tab or the window drops it,
  // and it is never written to disk.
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
  // One capture per document/revision and hover. Closing the hover or visiting
  // the page invalidates it so scroll/video/DOM changes get a fresh next view.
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
    const prev = event.detail?.previousTab;
    if (preview) {
      // The previewed tab selected another way (its row clicked) loads the same.
      if (event.target === preview.tab) load(); else endPreview();
    }
    invalidate(prev); invalidate(event.target);
  };
  // A new page in the tab: its old pictures no longer show it.
  const onLoaded = event => {
    const tab = event.target;
    if (!event.detail?.changed?.includes("busy")) return;
    invalidate(tab);
    if (tab.hasAttribute?.("busy")) { shots.delete(tab); views.delete(tab); }
  };
  // A closed tab's saved picture goes with it.
  function dropSaved(tab) {
    const id = viewId(tab, false);
    if (id) for (const ext of SAVED_EXTS) IOUtils.remove(PathUtils.join(viewDir(), id + ext), { ignoreAbsent: true }).catch(() => {});
  }
  const onClose = event => { views.delete(event.target); dropSaved(event.target); if (preview?.tab === event.target) endPreview(); };
  // Clearing history drops every picture; forgetting a site drops its tabs'.
  const hostOf = tab => { try { return tab.linkedBrowser.currentURI.host.toLowerCase(); } catch { return ""; } };
  const purgeObserver = { observe(_s, topic, data) {
    if (topic === "browser:purge-session-history") {
      endPreview(); views.clear();
      for (const tab of gBrowser.tabs) shots.delete(tab);
      if (!privateWindow) IOUtils.remove(viewDir(), { recursive: true, ignoreAbsent: true }).catch(() => {});
    } else if (topic === "browser:purge-domain-data" && data) {
      const domain = String(data).toLowerCase().replace(/^\./, "");
      for (const tab of gBrowser.tabs) {
        const host = hostOf(tab);
        if (host !== domain && !host.endsWith("." + domain)) continue;
        if (preview?.tab === tab) endPreview();
        views.delete(tab); shots.delete(tab); dropSaved(tab);
      }
    }
  } };
  // Firefox set to clear history when it closes: saved pictures do not
  // outlive the session either.
  function clearedOnShutdown() {
    try {
      const P2 = Services.prefs;
      if (!P2.getBoolPref("privacy.sanitize.sanitizeOnShutdown", false)) return false;
      return P2.getBoolPref("privacy.clearOnShutdown_v2.historyFormDataAndDownloads", P2.getBoolPref("privacy.clearOnShutdown.history", false));
    } catch { return false; }
  }

  // ---- switching by last view --------------------------------------------------
  // Switching with the wheel (Groupflow's hold-to-switch) lands on an unloaded
  // tab without loading it: the page area shows that tab as you last left it,
  // the whole visible page. The first click, scroll or key on the picture
  // selects the tab, which loads behind it; the picture fades once the page is
  // drawn. Escape, or switching anywhere else, puts the current tab back.
  // Views are JPEGs of the visible page, taken right before a tab unloads,
  // and kept in memory for the 40 most recently unloaded tabs, within about
  // 48 MB per window (the oldest go first). With Keep last views after a
  // restart they are also written to the profile (zz-peekflow-views; never
  // from a private window) and read back for restored tabs.
  const VIEW_LIMIT = 40, VIEW_BYTES = 48 * 1024 * 1024, VIEW_KEY = "zzpeekView", VIEW_EXTS = [".webp", ".jpg"];
  // A view's links sit beside its picture (<id>.json) when it is kept on disk.
  const SAVED_EXTS = [...VIEW_EXTS, ".json"];
  // Where a page's visible links were, read from the page right before it
  // unloads (links-child.sys.mjs), so a click on its last view follows the
  // link under the pointer. The page side is untrusted: its answer is checked.
  const ACTOR = "ZzPeekLinks", ACTOR_VERSION = "1.5.0", LINK_MAX = 400;
  function cleanLinks(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const link of list.slice(0, LINK_MAX)) {
      if (typeof link?.href !== "string" || link.href.length > 2048 || !/^https?:\/\//i.test(link.href) || !Array.isArray(link.rects)) continue;
      const rects = link.rects.slice(0, 6).filter(r => Array.isArray(r) && r.length === 4 &&
        r.every(v => typeof v === "number" && v >= 0 && v <= 1) && r[0] < r[2] && r[1] < r[3]);
      if (rects.length) out.push({ href: link.href, rects, blank: link.blank === true });
    }
    return out;
  }
  const shared = () => { try { return ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs").NetUtil; } catch { return null; } };
  // One registration for every window; a newer copy replaces an older one's.
  function registerLinks() {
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
        parent: { esModuleURI: `resource://zz-peekflow/links-parent.sys.mjs?v=${ACTOR_VERSION}` },
        child: { esModuleURI: `resource://zz-peekflow/links-child.sys.mjs?v=${ACTOR_VERSION}` },
        messageManagerGroups: ["browsers"],
        // Pages run in site-isolated processes; the answer is only data, checked above.
        safeForUntrustedWebProcess: true,
      });
      owner.__zzpeekLinks = ACTOR_VERSION;
    } catch (e) { console.warn("[Peekflow] link reader unavailable:", e); }
  }
  function unregisterLinks() {
    let others = false;
    try { others = [...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && !w.closed && w.Peekflow); } catch {}
    if (others) return;
    try { ChromeUtils.unregisterWindowActor(ACTOR); } catch {}
    const owner = shared();
    if (owner) delete owner.__zzpeekLinks;
  }
  // Asked alongside the drawing, bounded so an unload never waits on a page.
  function askLinks(global) {
    let ask;
    try { ask = global.getActor(ACTOR).sendQuery("links").then(answer => cleanLinks(answer?.links), () => null); }
    catch { return Promise.resolve(null); }
    return Promise.race([ask, new Promise(resolve => window.setTimeout?.(() => resolve(null), 300) ?? resolve(null))]);
  }
  const views = new Map();                  // tab -> { blob, at }, oldest first
  const viewsOn = () => !retired && bool("switch-preview", true);
  let privateWindow = false;
  try { privateWindow = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(window); } catch {}
  const keepViews = () => viewsOn() && bool("keep-views", false) && !privateWindow;
  const viewDir = () => PathUtils.join(PathUtils.profileDir, "zz-peekflow-views");
  const canView = tab => !retired && !!tab?.linkedBrowser && tab.isConnected && !tab.closing &&
    !tab.hasAttribute("pending") && !tab.hasAttribute("discarded") && !tab.hasAttribute("zen-empty-tab");
  function viewId(tab, create) {
    let id = "";
    try { id = SessionStore.getCustomTabValue(tab, VIEW_KEY) || ""; } catch {}
    if (!/^[0-9a-f-]{36}$/.test(id)) id = "";
    if (!id && create) {
      id = Services.uuid.generateUUID().toString().slice(1, -1);
      try { SessionStore.setCustomTabValue(tab, VIEW_KEY, id); } catch { return ""; }
    }
    return id;
  }
  function storeView(tab, blob, at = Date.now(), disk = false, alpha = false, links = null) {
    views.delete(tab);
    views.set(tab, { blob, at, alpha, links });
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
      if (links?.length) await IOUtils.writeJSON(linksPath, { links }, { tmpPath: linksPath + ".tmp" });
      else await IOUtils.remove(linksPath, { ignoreAbsent: true });
    }).catch(() => {});
  }
  // Oldest first, until both the count and the bytes fit; the newest stays.
  function trimViews() {
    let bytes = 0;
    for (const { blob } of views.values()) bytes += blob?.size || 0;
    while (views.size > 1 && (views.size > VIEW_LIMIT || bytes > VIEW_BYTES)) {
      const [oldest, { blob }] = views.entries().next().value;
      bytes -= blob?.size || 0;
      views.delete(oldest);
    }
  }
  // A restored tab's view, read back from the profile.
  async function savedView(tab) {
    const id = keepViews() && viewId(tab, false);
    if (!id) return null;
    for (const ext of VIEW_EXTS) {
      const path = PathUtils.join(viewDir(), id + ext);
      try {
        const [bytes, info] = await Promise.all([IOUtils.read(path), IOUtils.stat(path)]);
        const alpha = ext === ".webp";
        let links = null;
        try { links = cleanLinks((await IOUtils.readJSON(PathUtils.join(viewDir(), id + ".json")))?.links); } catch {}
        const view = { blob: new Blob([bytes], { type: alpha ? "image/webp" : "image/jpeg" }), at: info.lastModified || 0, alpha, links };
        if (!views.has(tab)) { views.set(tab, view); trimViews(); }
        return view;
      } catch {}
    }
    return null;
  }
  // Right before a tab unloads: one picture of the visible page, drawn from
  // the page itself (drawSnapshot paints the page's own content, like
  // printing it: other windows, the sidebar or popups cannot appear in it).
  // Both pictures come from it: the whole page for switching and its top for
  // the hover preview. Whether it may go to disk is Firefox's own rule for
  // its stored thumbnails (PageThumbs.shouldStoreThumbnail: not private, not
  // an about: or error page, a 2xx response, not Cache-Control: no-store).
  // See-through pages: with transparent web content on
  // (browser.tabs.allow_transparent_browser, which Zen's Mica and similar
  // looks use), a page without a background of its own shows the window
  // behind it. Drawn on white, such a page came out washed out, its light
  // text lost. Its picture keeps those parts clear (WebP keeps transparency;
  // JPEG cannot) and is shown over the same backdrop.
  const seeThrough = () => { try { return Services.prefs.getBoolPref("browser.tabs.allow_transparent_browser", false); } catch { return false; } };
  const blobOf = (canvas, quality, alpha) => new Promise(resolve => canvas.toBlob(resolve, alpha ? "image/webp" : "image/jpeg", quality));
  async function beforeUnload(tab) {
    const wantView = viewsOn(), wantShot = picturesEnabled() && bool("last-view", true);
    if ((!wantView && !wantShot) || !canView(tab)) return;
    const global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    if (!global) return;
    const state = stateOf(tab);
    const storable = keepViews() && window.PageThumbs?.shouldStoreThumbnail
      ? window.PageThumbs.shouldStoreThumbnail(tab.linkedBrowser).catch(() => false) : Promise.resolve(false);
    let bitmap = null, disk = false, links = null;
    const alpha = seeThrough();
    try { [bitmap, disk, links] = await Promise.all([global.drawSnapshot(null, Math.min(window.devicePixelRatio || 1, 2), alpha ? "transparent" : "white"), storable, wantView ? askLinks(global) : null]); }
    catch { return; }
    try {
      if (!bitmap || !canView(tab) || !sameState(tab, state)) return;
      const full = document.createElementNS(HTML, "canvas");
      full.width = bitmap.width; full.height = bitmap.height;
      full.getContext("2d").drawImage(bitmap, 0, 0);
      const at = Date.now();
      // Encoding runs on after the tab is gone; only the drawing needed the page.
      if (wantView) blobOf(full, 0.85, alpha).then(blob => { if (blob && viewsOn()) storeView(tab, blob, at, disk, alpha, links); });
      if (wantShot) {
        const dpr = window.devicePixelRatio || 1, small = document.createElementNS(HTML, "canvas");
        small.width = Math.round(280 * dpr); small.height = Math.round(140 * dpr);
        const cropHeight = Math.min(full.height, full.width / 2), cropWidth = cropHeight * 2;
        small.getContext("2d").drawImage(full, 0, 0, cropWidth, cropHeight, 0, 0, small.width, small.height);
        blobOf(small, 0.82, alpha).then(blob => { if (blob && picturesEnabled() && bool("last-view", true)) shots.set(tab, { blob, at }); });
      }
    } finally { bitmap.close?.(); }
  }
  // Firefox's two-step unload (Unload Tab, its low-memory unloader, Zen's
  // space unloading, Tab Unloader and Groupflow's idle tabs all use it):
  // the picture is taken in the first step, bounded so an unload never waits
  // long. Unloads that skip the first step get no picture.
  let nativePrepare = null;
  function hookUnload() {
    if (nativePrepare || typeof gBrowser.prepareDiscardBrowser !== "function") return;
    nativePrepare = gBrowser.prepareDiscardBrowser;
    const wrapped = async function (tab, ...rest) {
      const picture = retired ? null : Promise.race([beforeUnload(tab).catch(() => {}), new Promise(r => window.setTimeout?.(r, 800) ?? r())]);
      const result = await nativePrepare.call(this, tab, ...rest);
      await picture;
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
  // Files no open tab points at go, a while after startup.
  async function pruneViews() {
    if (!keepViews()) return;
    const ids = new Set();
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      try { for (const t of w.gBrowser.tabs) { const id = SessionStore.getCustomTabValue(t, VIEW_KEY); if (id) ids.add(id); } } catch {}
    }
    let names = [];
    try { names = await IOUtils.getChildren(viewDir()); } catch { return; }
    for (const path of names) {
      const id = PathUtils.filename(path).replace(/\.(jpg|webp|json|tmp)$/, "").replace(/\.json$/, "");
      if (!ids.has(id)) try { await IOUtils.remove(path); } catch {}
    }
  }

  let preview = null;                       // { tab, el, img, url, loading, timer }
  const previewing = () => preview && !preview.loading ? preview.tab : null;
  // The picture goes in Zen's page area, after the pages, so everything Zen
  // floats over the pages stays above it: the sidebar (also when compact mode
  // floats it over the page), the top toolbar, the Library. Laid on the
  // document itself it covered the floating sidebar and took its pointer, so
  // the sidebar closed and the wheel could not go on through the tabs.
  function previewHost() {
    for (const [id, z] of [["zen-appcontent-wrapper", "0"], ["browser", "1"]]) {
      const host = document.getElementById(id);
      if (host?.contains?.(gBrowser.tabpanels)) return [host, z];
    }
    return [document.documentElement, ""];
  }
  function placePreview() {
    if (!preview) return;
    const r = gBrowser.tabpanels.getBoundingClientRect(), style = preview.el.style;
    // Where 0,0 lands: an ancestor (Zen's window body) may hold fixed boxes.
    Object.assign(style, { left: "0px", top: "0px" });
    const o = preview.el.getBoundingClientRect();
    Object.assign(style, { left: r.left - o.left + "px", top: r.top - o.top + "px", width: r.width + "px", height: r.height + "px" });
  }
  // A see-through picture shows the window behind it: the pages under it are
  // hidden, and it carries the page's own backing (the browser's background).
  const hidePages = on => gBrowser.tabpanels?.toggleAttribute?.("zzpeek-hide-pages", on);
  function previewSwitch(tab) {
    if (!viewsOn() || !tab?.isConnected || tab.closing || tab.selected || !(tab.hasAttribute("pending") || tab.hasAttribute("discarded"))) return false;
    if (!gBrowser.tabpanels?.getBoundingClientRect().width) return false;
    endPreview();
    const el = document.createElementNS(HTML, "div");
    el.className = "zzpeek-switch";
    const radius = getComputedStyle(gBrowser.selectedBrowser.closest(".browserSidebarContainer") || gBrowser.selectedBrowser).borderTopLeftRadius;
    el.style.borderRadius = radius;
    const label = Object.assign(document.createElementNS(HTML, "div"), { className: "zzpeek-switch-label" });
    el.append(label);
    preview = { tab, el, img: null, url: null, loading: false, timer: null, label };
    const backing = getComputedStyle(gBrowser.selectedBrowser).backgroundColor;
    const show = view => {
      if (!preview || preview.tab !== tab) return;
      if (view) {
        preview.view = view;
        if (view.alpha) { el.style.backgroundColor = backing; hidePages(true); }
        preview.url = URL.createObjectURL(view.blob);
        preview.img = Object.assign(document.createElementNS(HTML, "img"), { className: "zzpeek-switch-view", alt: "", src: preview.url });
        el.prepend(preview.img);
        el.querySelector(".zzpeek-switch-card")?.remove();
      }
      const used = view?.at ?? tab.lastAccessed;
      label.textContent = (view ? "Last view" : "Not loaded") + (Number.isFinite(used) && used > 0 ? " · " + since(used) : "") + " · click to load";
    };
    // No picture yet: the tab's name, site and icon.
    const card = Object.assign(document.createElementNS(HTML, "div"), { className: "zzpeek-switch-card" });
    const icon = Object.assign(document.createElementNS(HTML, "img"), { alt: "", src: tab.getAttribute("image") || "" });
    if (!icon.src) icon.hidden = true;
    const title = Object.assign(document.createElementNS(HTML, "div"), { className: "zzpeek-switch-title", textContent: tab.label || "" });
    let site = "";
    try { site = tab.linkedBrowser.currentURI.displaySpec; } catch {}
    card.append(icon, title, Object.assign(document.createElementNS(HTML, "div"), { className: "zzpeek-switch-site", textContent: site }));
    el.append(card);
    const known = views.get(tab);
    show(known);
    if (!known) savedView(tab).then(view => { if (view) show(view); });
    const [host, z] = previewHost();
    if (z) el.style.zIndex = z;
    host.append(el);
    placePreview();
    tab.setAttribute("zzpeek-previewing", "");
    el.addEventListener("mousemove", hovered);
    el.addEventListener("mouseleave", leftLinks);
    window.addEventListener("mousedown", interacted, true);
    window.addEventListener("wheel", interacted, { capture: true, passive: false });
    window.addEventListener("keydown", keyed, true);
    window.addEventListener("resize", placePreview);
    return true;
  }
  function endPreview() {
    if (!preview) return;
    const { tab, el, url, timer } = preview;
    leftLinks();
    preview = null;
    clearTimeout(timer);
    hidePages(false);
    el.remove();
    if (url) URL.revokeObjectURL(url);
    tab.removeAttribute("zzpeek-previewing");
    window.removeEventListener("mousedown", interacted, true);
    window.removeEventListener("wheel", interacted, true);
    window.removeEventListener("keydown", keyed, true);
    window.removeEventListener("resize", placePreview);
    window.removeEventListener("TabAttrModified", drawn, true);
    window.removeEventListener("SSTabRestored", drawn, true);
  }
  // Selected now: the picture stays over the page until it is drawn. `after`
  // runs once the tab's own page is back (following a link from it).
  function load(after = null) {
    if (!preview || preview.loading) return;
    leftLinks();
    if (after) whenRestored(preview.tab, after);
    preview.loading = true;
    preview.el.classList.add("zzpeek-loading");
    preview.label.textContent = "Loading…";
    window.removeEventListener("mousedown", interacted, true);
    window.removeEventListener("wheel", interacted, true);
    window.removeEventListener("keydown", keyed, true);
    window.addEventListener("TabAttrModified", drawn, true);
    window.addEventListener("SSTabRestored", drawn, true);
    preview.timer = setTimeout(fade, 10000);
    if (!preview.tab.selected) gBrowser.selectedTab = preview.tab;
  }
  function drawn(event) {
    const tab = preview?.tab;
    if (!tab || event.target !== tab || tab.hasAttribute("busy") || tab.hasAttribute("pending")) return;
    if (event.type === "TabAttrModified" && !event.detail?.changed?.includes("busy")) return;
    // Two frames: the page's first paint is on screen.
    requestAnimationFrame(() => requestAnimationFrame(fade));
  }
  function fade() {
    const current = preview;
    if (!current) return;
    window.removeEventListener("TabAttrModified", drawn, true);
    window.removeEventListener("SSTabRestored", drawn, true);
    hidePages(false);   // the page comes back under the fading picture
    current.el.classList.add("zzpeek-gone");
    const quick = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => { if (preview === current) endPreview(); }, quick ? 0 : 200);
  }
  // Once the tab's own page is back and has finished loading: Firefox reports
  // the restore while that page is still loading, and a navigation then
  // would replace its history entry instead of adding one (no Back).
  function whenRestored(tab, fn) {
    let done = false, back = false, timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener("SSTabRestored", restored, true);
      window.removeEventListener("TabAttrModified", changed, true);
      clearTimeout(timer);
      if (!retired && tab.isConnected && !tab.closing) fn();
    };
    const ready = () => { if (back && !tab.hasAttribute("busy")) finish(); };
    const restored = event => { if (event.target === tab) { back = true; ready(); } };
    const changed = event => { if (event.target === tab && event.detail?.changed?.includes("busy")) ready(); };
    window.addEventListener("SSTabRestored", restored, true);
    window.addEventListener("TabAttrModified", changed, true);
    timer = setTimeout(finish, 10000);
  }
  // The link under the pointer. The picture fills the page area from its top
  // left corner (object-fit: cover), so a point maps back to the page's own
  // window by one scale.
  function linkAt(event) {
    const img = preview?.img, links = preview?.view?.links;
    if (!img || !links?.length || !img.naturalWidth || !img.naturalHeight) return null;
    const r = img.getBoundingClientRect(), k = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const fx = (event.clientX - r.left) / k / img.naturalWidth, fy = (event.clientY - r.top) / k / img.naturalHeight;
    if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return null;
    let best = null, area = Infinity;
    for (const link of links) {
      for (const [x1, y1, x2, y2] of link.rects) {
        const size = (x2 - x1) * (y2 - y1);
        if (fx >= x1 && fx <= x2 && fy >= y1 && fy <= y2 && size < area) { best = link; area = size; }
      }
    }
    return best;
  }
  // Over a link, as on the page: the pointer hand and the link's address in
  // the status panel (which also lets Zen Turbo warm it).
  let overHref = "";
  function hovered(event) {
    const href = preview && !preview.loading ? linkAt(event)?.href || "" : "";
    if (href === overHref) return;
    overHref = href;
    preview?.el.toggleAttribute("zzpeek-over-link", !!href);
    try { window.XULBrowserWindow?.setOverLink(href); } catch {}
  }
  function leftLinks() {
    if (!overHref) return;
    overHref = "";
    preview?.el.removeAttribute("zzpeek-over-link");
    try { window.XULBrowserWindow?.setOverLink(""); } catch {}
  }
  const referrerFor = page => {
    try { return new (Components.Constructor("@mozilla.org/referrer-info;1", "nsIReferrerInfo", "init"))(Ci.nsIReferrerInfo.EMPTY, true, page); } catch { return null; }
  };
  // A link on the picture works as on the page: the tab becomes the one in
  // use (it loads), then the link opens in it, or in a new tab with the
  // middle button, Ctrl or Cmd, or when the link opens one itself. The
  // referrer follows Firefox's default policy, as a click on the page would.
  function follow(link, newTab) {
    const tab = preview.tab;
    let uri;
    try { uri = Services.io.newURI(link.href); } catch { load(); return; }
    if (uri.scheme !== "https" && uri.scheme !== "http") { load(); return; }
    if (!newTab && !link.blank) {
      load(() => {
        const browser = tab.linkedBrowser;
        // The click was on this page (its picture): mark its history entry as
        // used, as a click on the page itself would, or Back skips over it
        // (Firefox passes over entries never interacted with).
        try { const history = browser.browsingContext.sessionHistory; history.getEntryAtIndex(history.index).hasUserInteraction = true; } catch {}
        try { browser.loadURI(uri, { triggeringPrincipal: browser.contentPrincipal, referrerInfo: referrerFor(browser.currentURI) }); }
        catch (e) { console.warn("[Peekflow] cannot follow link:", e); }
      });
      return;
    }
    let page = null;
    try { page = tab.linkedBrowser.currentURI; } catch {}
    load();
    try {
      const userContextId = tab.userContextId || 0;
      const principal = page ? Services.scriptSecurityManager.createContentPrincipal(page, { userContextId, privateBrowsingId: privateWindow ? 1 : 0 })
        : Services.scriptSecurityManager.createNullPrincipal({ userContextId });
      const params = { triggeringPrincipal: principal, referrerInfo: page ? referrerFor(page) : null, relatedToCurrent: true, userContextId, private: privateWindow };
      if (typeof window.openLinkIn === "function") window.openLinkIn(link.href, "tab", params);
      else window.URILoadingHelper.openLinkIn(window, link.href, "tab", params);
    } catch (e) { console.warn("[Peekflow] cannot open link:", e); }
  }
  // Clicking, scrolling or typing on the picture loads the tab; the press
  // itself goes nowhere (the page under it is the old one), except that a
  // click on a link follows it.
  function interacted(event) {
    if (!preview || !preview.el.contains(event.originalTarget?.nodeType === 1 ? event.originalTarget : event.originalTarget?.parentElement)) return;
    event.preventDefault(); event.stopPropagation();
    const link = event.type === "mousedown" && (event.button === 0 || event.button === 1) ? linkAt(event) : null;
    if (link) follow(link, event.button === 1 || event.ctrlKey || event.metaKey);
    else load();
  }
  function keyed(event) {
    if (!preview) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endPreview(); return; }
    if (["Shift", "Alt", "Control", "Meta", "OS", "AltGraph", "CapsLock"].includes(event.key)) return;
    // A shortcut (Ctrl+W, Ctrl+L, Ctrl+D, F5...) acts on the tab in use, as
    // on a page: the previewed tab becomes the current one, then the
    // shortcut goes on to Firefox as usual.
    if (event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(event.key)) { load(); return; }
    // Typing meant for the page (not the address bar or the sidebar) loads it.
    const focused = document.activeElement;
    if (focused !== gBrowser.selectedBrowser && focused !== document.documentElement && focused !== document.body && focused?.localName !== "browser") return;
    event.preventDefault(); event.stopPropagation();
    load();
  }

  // ---- the preview panel ------------------------------------------------------
  let tabPanel = null, panel = null, current = null, retired = false;
  let shotImg = null, shotBlob = null, shotURL = null;
  // Firefox shows the selected tab without a picture, as you are looking at
  // it; Peekflow takes one as you point at it, shown and not kept.
  let live = null;                          // { tab, canvas }
  let captureId = 0;
  const ago = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  function since(ms) {
    const s = (ms - Date.now()) / 1000;
    for (const [unit, size] of [["day", 86400], ["hour", 3600], ["minute", 60]]) {
      if (Math.abs(s) >= size) return ago.format(Math.round(s / size), unit);
    }
    return "just now";
  }
  // After Firefox fills the preview: an unloaded tab gets its last view and a
  // line saying it is unloaded and when it was last used.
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
    try { strip.ensureTabPreviewPanelLoaded?.(); } catch {}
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
    // Keeping views turned off: the saved ones go.
    if ((name === P + "keep-views" || name === P + "switch-preview") && !keepViews() && !privateWindow) {
      try {
        if (Services.wm.getMostRecentWindow("navigator:browser") === window)
          IOUtils.remove(viewDir(), { recursive: true, ignoreAbsent: true }).catch(() => {});
      } catch {}
    }
    syncFirefox(false);
    if (!picturesEnabled()) {
      for (const tab of gBrowser.tabs) invalidate(tab);
    }
    if (!bool("show", true)) release(); else { adopt(); dress(); }
  } };
  // Waiting for delayed startup. cleanup() drops the observer: a window closed
  // before then never fires the topic, and the observer service would keep the
  // whole window alive; a retired copy must not start when it does fire.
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
    for (const topic of ["browser:purge-session-history", "browser:purge-domain-data"]) { try { Services.obs.addObserver(purgeObserver, topic); } catch {} }
    hookUnload();
    registerLinks();
    window.Peekflow = { previewSwitch, previewing, endPreview };
    if (clearedOnShutdown() && !privateWindow) { try { IOUtils.remove(viewDir(), { recursive: true, ignoreAbsent: true }).catch(() => {}); } catch {} }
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
    for (const topic of ["browser:purge-session-history", "browser:purge-domain-data"]) { try { Services.obs.removeObserver(purgeObserver, topic); } catch {} }
    window.clearTimeout?.(pruneTimer);
    unhookUnload();
    endPreview();
    views.clear();
    try { if (window.Peekflow?.previewSwitch === previewSwitch) delete window.Peekflow; } catch {}
    unregisterLinks();
    release();
  }
  instance.retire = cleanup;
  window.addEventListener("unload", cleanup, { once: true });
  // Sine turning the mod off or removing it (not a window or the browser
  // closing): also hand Firefox's switches back.
  try { window.addUnloadListener?.(() => { cleanup(); if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-peekflow") === "release") syncFirefox(true); }); } catch {}

  // start() is wrapped: a throw here escapes into Sine's injection loop,
  // which does not catch, and every mod queued after this one is never injected.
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
