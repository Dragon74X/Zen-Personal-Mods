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
    if (id) IOUtils.remove(PathUtils.join(viewDir(), id + ".jpg"), { ignoreAbsent: true }).catch(() => {});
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
  const VIEW_LIMIT = 40, VIEW_BYTES = 48 * 1024 * 1024, VIEW_KEY = "zzpeekView";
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
  function storeView(tab, blob, at = Date.now(), disk = false) {
    views.delete(tab);
    views.set(tab, { blob, at });
    trimViews();
    if (!disk || !keepViews()) return;
    const id = viewId(tab, true);
    if (!id) return;
    blob.arrayBuffer().then(async buf => {
      if (!keepViews()) return;
      await IOUtils.makeDirectory(viewDir(), { ignoreExisting: true });
      await IOUtils.write(PathUtils.join(viewDir(), id + ".jpg"), new Uint8Array(buf), { tmpPath: PathUtils.join(viewDir(), id + ".tmp") });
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
    const path = PathUtils.join(viewDir(), id + ".jpg");
    try {
      const [bytes, info] = await Promise.all([IOUtils.read(path), IOUtils.stat(path)]);
      const view = { blob: new Blob([bytes], { type: "image/jpeg" }), at: info.lastModified || 0 };
      if (!views.has(tab)) { views.set(tab, view); trimViews(); }
      return view;
    } catch { return null; }
  }
  // Right before a tab unloads: one picture of the visible page, drawn from
  // the page itself (drawSnapshot paints the page's own content, like
  // printing it: other windows, the sidebar or popups cannot appear in it).
  // Both pictures come from it: the whole page for switching and its top for
  // the hover preview. Whether it may go to disk is Firefox's own rule for
  // its stored thumbnails (PageThumbs.shouldStoreThumbnail: not private, not
  // an about: or error page, a 2xx response, not Cache-Control: no-store).
  const blobOf = (canvas, quality) => new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
  async function beforeUnload(tab) {
    const wantView = viewsOn(), wantShot = picturesEnabled() && bool("last-view", true);
    if ((!wantView && !wantShot) || !canView(tab)) return;
    const global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    if (!global) return;
    const state = stateOf(tab);
    const storable = keepViews() && window.PageThumbs?.shouldStoreThumbnail
      ? window.PageThumbs.shouldStoreThumbnail(tab.linkedBrowser).catch(() => false) : Promise.resolve(false);
    let bitmap = null, disk = false;
    try { [bitmap, disk] = await Promise.all([global.drawSnapshot(null, Math.min(window.devicePixelRatio || 1, 2), "white"), storable]); }
    catch { return; }
    try {
      if (!bitmap || !canView(tab) || !sameState(tab, state)) return;
      const full = document.createElementNS(HTML, "canvas");
      full.width = bitmap.width; full.height = bitmap.height;
      full.getContext("2d").drawImage(bitmap, 0, 0);
      const at = Date.now();
      // Encoding runs on after the tab is gone; only the drawing needed the page.
      if (wantView) blobOf(full, 0.85).then(blob => { if (blob && viewsOn()) storeView(tab, blob, at, disk); });
      if (wantShot) {
        const dpr = window.devicePixelRatio || 1, small = document.createElementNS(HTML, "canvas");
        small.width = Math.round(280 * dpr); small.height = Math.round(140 * dpr);
        const cropHeight = Math.min(full.height, full.width / 2), cropWidth = cropHeight * 2;
        small.getContext("2d").drawImage(full, 0, 0, cropWidth, cropHeight, 0, 0, small.width, small.height);
        blobOf(small, 0.82).then(blob => { if (blob && picturesEnabled() && bool("last-view", true)) shots.set(tab, { blob, at }); });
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
      const id = PathUtils.filename(path).replace(/\.(jpg|tmp)$/, "");
      if (!ids.has(id)) try { await IOUtils.remove(path); } catch {}
    }
  }

  let preview = null;                       // { tab, el, img, url, loading, timer }
  const previewing = () => preview && !preview.loading ? preview.tab : null;
  function placePreview() {
    if (!preview) return;
    const r = gBrowser.tabpanels.getBoundingClientRect();
    Object.assign(preview.el.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  }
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
    const show = view => {
      if (!preview || preview.tab !== tab) return;
      if (view) {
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
    document.documentElement.append(el);
    placePreview();
    tab.setAttribute("zzpeek-previewing", "");
    window.addEventListener("mousedown", interacted, true);
    window.addEventListener("wheel", interacted, { capture: true, passive: false });
    window.addEventListener("keydown", keyed, true);
    window.addEventListener("resize", placePreview);
    return true;
  }
  function endPreview() {
    if (!preview) return;
    const { tab, el, url, timer } = preview;
    preview = null;
    clearTimeout(timer);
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
  // Selected now: the picture stays over the page until it is drawn.
  function load() {
    if (!preview || preview.loading) return;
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
    current.el.classList.add("zzpeek-gone");
    const quick = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => { if (preview === current) endPreview(); }, quick ? 0 : 200);
  }
  // Clicking, scrolling or typing on the picture loads the tab; the press
  // itself goes nowhere (the page under it is the old one).
  function interacted(event) {
    if (!preview || !preview.el.contains(event.originalTarget?.nodeType === 1 ? event.originalTarget : event.originalTarget?.parentElement)) return;
    event.preventDefault(); event.stopPropagation();
    load();
  }
  function keyed(event) {
    if (!preview) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endPreview(); return; }
    if (["Shift", "Alt", "Control", "Meta", "OS", "AltGraph", "CapsLock"].includes(event.key)) return;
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
