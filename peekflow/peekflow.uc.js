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
  // A tab is photographed once its first load finishes, and again as you
  // leave it after looking at it, while it is still loaded. Pictures
  // are small JPEG blobs held in memory against the tab: closing the tab or
  // the window drops them, and nothing is written to disk.
  const shots = new WeakMap();
  const captures = new WeakMap(), revisions = new WeakMap();
  const idleWork = new Set();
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
  function idle(fn) {
    if (!picturesEnabled()) return;
    const id = window.requestIdleCallback(() => { idleWork.delete(id); if (!retired) fn(); });
    idleWork.add(id);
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
  function remember(tab, canvas, state = stateOf(tab)) {
    if (!canCapture(tab) || !bool("last-view", true)) return;
    canvas?.toBlob(blob => {
      if (blob && canCapture(tab) && sameState(tab, state) && bool("last-view", true))
        shots.set(tab, { blob, at: Date.now() });
    }, "image/jpeg", 0.82);
  }
  async function photograph(tab) {
    if (!canCapture(tab) || !bool("last-view", true)) return;
    const state = stateOf(tab);
    remember(tab, await capture(tab), state);
  }
  // Only a tab you actually looked at (selected for a second or more) is
  // photographed, at an idle moment: scrolling through tabs takes none.
  const LOOKED_MS = 1000;
  let selectedAt = Date.now();
  const onSelect = event => {
    const prev = event.detail?.previousTab, looked = Date.now() - selectedAt >= LOOKED_MS;
    selectedAt = Date.now();
    if (preview) {
      // The previewed tab selected another way (its row clicked) loads the same.
      if (event.target === preview.tab) load(); else endPreview();
    }
    invalidate(prev); invalidate(event.target);
    if (prev && looked) { idle(() => photograph(prev)); viewIdle(prev); }
  };
  // A tab's first finished load is photographed too, so one opened in the
  // background and unloaded before you looked at it still has a picture.
  const onLoaded = event => {
    const tab = event.target;
    if (!event.detail?.changed?.includes("busy")) return;
    invalidate(tab);
    if (tab.hasAttribute?.("busy")) { shots.delete(tab); return; }
    if (!shots.has(tab)) idle(() => { if (!shots.has(tab)) photograph(tab); });
    if (!views.has(tab)) viewIdle(tab);
  };
  const onClose = event => { views.delete(event.target); if (preview?.tab === event.target) endPreview(); };

  // ---- switching by last view --------------------------------------------------
  // Switching with the wheel (Groupflow's hold-to-switch) lands on an unloaded
  // tab without loading it: the page area shows that tab as you last left it,
  // the whole visible page. The first click, scroll or key on the picture
  // selects the tab, which loads behind it; the picture fades once the page is
  // drawn. Escape, or switching anywhere else, puts the current tab back.
  // Views are JPEGs of the visible page, taken at an idle moment when a tab's
  // first load finishes and as you leave it after looking at it, and kept for
  // the 40 most recent tabs. With Keep last views after a restart they are
  // also written to the profile (zz-peekflow-views; never from a private
  // window) and read back for restored tabs.
  const VIEW_LIMIT = 40, VIEW_KEY = "zzpeekView";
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
  function storeView(tab, blob, at = Date.now()) {
    views.delete(tab);
    views.set(tab, { blob, at });
    while (views.size > VIEW_LIMIT) views.delete(views.keys().next().value);
    if (!keepViews()) return;
    const id = viewId(tab, true);
    if (!id) return;
    blob.arrayBuffer().then(async buf => {
      if (!keepViews()) return;
      await IOUtils.makeDirectory(viewDir(), { ignoreExisting: true });
      await IOUtils.write(PathUtils.join(viewDir(), id + ".jpg"), new Uint8Array(buf), { tmpPath: PathUtils.join(viewDir(), id + ".tmp") });
    }).catch(() => {});
  }
  // A restored tab's view, read back from the profile.
  async function savedView(tab) {
    const id = keepViews() && viewId(tab, false);
    if (!id) return null;
    const path = PathUtils.join(viewDir(), id + ".jpg");
    try {
      const [bytes, info] = await Promise.all([IOUtils.read(path), IOUtils.stat(path)]);
      const view = { blob: new Blob([bytes], { type: "image/jpeg" }), at: info.lastModified || 0 };
      if (!views.has(tab)) views.set(tab, view);
      return view;
    } catch { return null; }
  }
  async function photographView(tab) {
    if (!viewsOn() || !canView(tab)) return;
    const global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    if (!global) return;
    const state = stateOf(tab);
    let bitmap = null;
    try { bitmap = await global.drawSnapshot(null, Math.min(window.devicePixelRatio || 1, 2), "white"); } catch { return; }
    try {
      if (!viewsOn() || !canView(tab) || !sameState(tab, state)) return;
      const canvas = document.createElementNS(HTML, "canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      canvas.toBlob(blob => { if (blob && viewsOn() && sameState(tab, state)) storeView(tab, blob); }, "image/jpeg", 0.85);
    } finally { bitmap.close?.(); }
  }
  function viewIdle(tab) {
    if (!viewsOn()) return;
    const id = window.requestIdleCallback(() => { idleWork.delete(id); if (!retired) photographView(tab); });
    idleWork.add(id);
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
  const nativeThumbnail = event => {
    const canvas = event.detail?.thumbnail;
    if (current && canvas?.toBlob && !current.hasAttribute("pending")) remember(current, canvas);
  };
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
    panel.addEventListener("TabPreviewThumbnailUpdated", nativeThumbnail);
  }
  function release() {
    captureId++;
    if (tabPanel) {
      delete tabPanel.popupOptions;
      delete tabPanel.activate;
    }
    panel?.removeEventListener("TabPreviewUpdated", dress);
    panel?.removeEventListener("TabPreviewThumbnailUpdated", nativeThumbnail);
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
      for (const id of idleWork) window.cancelIdleCallback?.(id);
      idleWork.clear();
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
    window.Peekflow = { previewSwitch, previewing, endPreview };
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
    for (const id of idleWork) window.cancelIdleCallback?.(id);
    idleWork.clear();
    window.removeEventListener("TabAttrModified", onLoaded, true);
    window.removeEventListener("TabClose", onClose, true);
    window.clearTimeout?.(pruneTimer);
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
