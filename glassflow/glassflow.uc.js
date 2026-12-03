// ==UserScript==
// @name           Glassflow
// @description    Glassflow's preference variables, sidebar blur upkeep, tab motion and Tools menu commands.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";

  // ---- single instance ---------------------------------------------------
  // Sine has two injection paths and only one of them checks whether this
  // script is already in the window, so a rebuild can install a second copy.
  // Retire whatever is here, then claim the window. instance.retire is the
  // pending startup observer until start() swaps in the real cleanup.
  const INSTANCE_KEY = "__zzglassInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch {}
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const PREFIX = "zzglass.";


  // ---- pref variables at startup -----------------------------------------
  // Sine injects mod prefs as CSS variables, and current versions do it for
  // every chrome window as it opens rather than only after the settings
  // page or a reload (which is what made configured values appear only
  // after a reload on older ones). Two reasons this still writes its own:
  // that injection covers string prefs and dropdowns that ask for it, not
  // the integer prefs behind every numeric dropdown here; and it lands
  // after an async read of the mod store, where these are set synchronously
  // as the script loads, before first paint.
  //
  // Naming matches Sine's own convention exactly: PREFIX.foo-bar becomes
  // --PREFIX-foo-bar, dots to dashes. Booleans are skipped -- those are read
  // with -moz-pref(), never as variables.
  function injectPrefVars() {
    let names = [];
    try { names = Services.prefs.getBranch(PREFIX).getChildList(""); } catch { return; }
    const root = document.documentElement;
    for (const leaf of names) {
      const full = PREFIX + leaf;
      const value = readPrefValue(full);
      if (value === null) continue;
      try {
        root.style.setProperty("--" + full.replace(/\./g, "-"), value);
      } catch {}
    }
  }

  // The type is CHECKED, never guessed by attempting reads: calling
  // getStringPref on a boolean throws NS_ERROR_UNEXPECTED, and Firefox logs
  // every one of those even when it is caught -- which floods the console
  // with "failed to read pref" for every boolean in the branch. Booleans are
  // skipped entirely; they are read with -moz-pref(), never as variables.
  function readPrefValue(full) {
    const P = Services.prefs;
    let type;
    try { type = P.getPrefType(full); } catch { return null; }
    try {
      if (type === P.PREF_STRING) {
        const v = P.getStringPref(full);
        return v === "" ? null : v;     // empty would invalidate a declaration
      }
      if (type === P.PREF_INT) return String(P.getIntPref(full));
    } catch {}
    return null;                        // booleans and unknown types
  }


  // ---- instant UI animations ---------------------------------------------
  // Zen animates its interface through its vendored Motion library, which
  // exposes a global switch: with instantAnimations set, every animation jumps
  // straight to its final frame. This is the real lever -- no zen.animations
  // pref exists. It is a LOOK change, which is why it lives here and not in a
  // performance mod. In-memory, applies live, reverts live, touches nothing on
  // web pages.
  let instantOverride = null;
  function restoreInstantUI() {
    if (!instantOverride) return;
    const { cfg, value, had } = instantOverride;
    if (cfg.instantAnimations === true) {
      if (had) cfg.instantAnimations = value;
      else delete cfg.instantAnimations;
    }
    instantOverride = null;
  }
  function syncInstantUI() {
    let want = false;
    try { want = Services.prefs.getBoolPref(PREFIX + "instant-ui", false); } catch {}
    if (!want) { restoreInstantUI(); return; }
    if (instantOverride) return;
    // Zen loads Motion on first use; gZenUIManager.motion loads it now.
    const cfg = (window.Motion ?? window.gZenUIManager?.motion)?.MotionGlobalConfig;
    if (!cfg) return;
    instantOverride = { cfg, value: cfg.instantAnimations,
      had: Object.hasOwn(cfg, "instantAnimations") };
    cfg.instantAnimations = true;
  }

  // ---- Zen's own windows ---------------------------------------------------
  // Zen 1.25's settings window (and the About window it opens) draw their own
  // window buttons. This mod's style sheet reaches them, but this script,
  // which writes the buttons' size and colours as variables, runs only in
  // browser windows: write the same variables there, so the buttons match.
  // Every browser window does it; the values are the same, so it is harmless.
  const ZEN_WINDOWS = "chrome://browser/content/zen-components/windows/";
  const zenWindow = win => { try { return !win.closed && !!win.document?.documentURI?.startsWith(ZEN_WINDOWS); } catch { return false; } };
  function writeVar(root, full) {
    const name = "--" + full.replace(/\./g, "-"), value = readPrefValue(full);
    try {
      if (value === null) root.style.removeProperty(name);
      else root.style.setProperty(name, value);
    } catch {}
  }
  function dressZenWindow(win) {
    if (!zenWindow(win)) return;
    let names = [];
    try { names = Services.prefs.getBranch(PREFIX).getChildList(""); } catch { return; }
    for (const leaf of names) writeVar(win.document.documentElement, PREFIX + leaf);
  }
  const openZenWindows = () => [...Services.wm.getEnumerator(null)].filter(zenWindow);
  const zenWindowWatcher = {
    observe(win, topic) {
      if (topic !== "domwindowopened") return;
      win.addEventListener("load", () => { if (window[INSTANCE_KEY] === instance) dressZenWindow(win); }, { once: true });
    },
  };

  const prefVarObserver = {
    observe(_s, _t, data) {
      if (!data || !data.startsWith(PREFIX)) return;
      if (data === PREFIX + "instant-ui") { syncInstantUI(); return; }
      if (data === PREFIX + "sidebar.blur-transparent-pages") { syncPageBlur(); return; }
      writeVar(document.documentElement, data);
      for (const win of openZenWindows()) writeVar(win.document.documentElement, data);
    },
  };


  // ---- keep the favicon through a load ---------------------------------
  // Firefox (tabbrowser.js) forgets a tab's icon URL as a new document
  // starts loading, and when the load ENDS with no icon offered yet, takes
  // the image off the tab outright -- no event -- so the page's real
  // favicon, arriving later, comes in as a fresh image: a blank, then a
  // decode, on every load. Putting the image back after the fact still
  // showed that frame. So the icon URL is put back the moment it is
  // forgotten, for as long as the load stays on the SITE the icon came
  // from: the load then ends with the icon still on, and the page's own
  // icon, usually the very same file, lands without a repaint. A
  // different site starts clean and never wears the previous icon.
  const lastIcon = new WeakMap();             // browser -> source accepted by tabbrowser, on its owning host
  const keepIconOn = () => { try { return Services.prefs.getBoolPref("zen.theme.hide-tab-throbber", false); } catch { return false; } };
  const hostOf = (uri) => { try { return /^https?$/.test(uri?.scheme) ? uri.host : null; } catch { return null; } };
  const iconKeeper = {
    onLinkIconAvailable(browser, icon) {
      const host = hostOf(browser.currentURI);
      if (host && typeof icon === "string" && /^(?:data|chrome|resource|about):/.test(icon))
        lastIcon.set(browser, { host, icon });
      else lastIcon.delete(browser);
    },
    onLocationChange(browser, webProgress, request, location) {
      // Subframes report here too -- tabbrowser.js says so in as many
      // words. An ad frame navigating would otherwise overwrite the tab's
      // host, and the next same-site load would look like a new site and
      // lose the icon: the hold quietly stopped working on half the web.
      if (!webProgress?.isTopLevel) return;
      const held = lastIcon.get(browser);
      if (!held) return;
      if (held.host !== hostOf(location)) { lastIcon.delete(browser); return; }
      // The image attribute may be a process-bound moz-remote-image display
      // URL. SessionStore saves mIconURL, so retain only Gecko's source.
      if (keepIconOn() && !browser.mIconURL) browser.mIconURL = held.icon;
    },
  };

  // ---- compact sidebar ----------------------------------------------------
  // Zen shows the compact sidebar while its toolbox has any of these
  // attributes, or while a tab is renamed, and slides it on translate.
  const SHOWN = ["zen-has-hover", "zen-user-show", "zen-has-empty-tab", "flash-popup", "has-popup-menu", "movingtab", "zen-compact-mode-active"];
  const SHOWN_SELECTOR = SHOWN.map(name => `[${name}]`).join(", ");
  const revealed = toolbox => toolbox.matches(SHOWN_SELECTOR) || document.documentElement.getAttribute("zen-renaming-tab") === "true";
  const sliding = toolbox => !!toolbox?.getAnimations().some(a => a.transitionProperty === "translate" && a.playState === "running");

  // ---- optional transparent-page blur compatibility --------------------
  // Zen 1.24's native backdrop covered transparent and opaque pages in the
  // Windows pixel test. Keep the page filter opt-in for renderers/themes
  // that still show sharp page content through the panel. Current acrylic
  // prefs cannot reveal the renderer's startup latch; do not guess support
  // from the browser version or silently replace a saved choice.
  // Off means no SVG, geometry reads, frame loop or page-blur listeners.
  // Only primitives WebRender draws itself (feFlood, feGaussianBlur,
  // feOffset, feComponentTransfer, feComposite, feMerge; all on by default in
  // gfx.webrender.svg-filter-effects.*). Zen 1.23.4b ships feImage off, and a
  // filter using it falls back to software: remote pages went blank and
  // corners changed.
  // WebRender's blur ignores edgeMode, so a panel near the window edge
  // averaged in nothing there: its corners showed a darker, see-through
  // square plate. Copies of the page's outer bands are laid just outside the
  // page before blurring, and the blurred page is cut to the panel's own
  // corner curve, so its bounding box corners keep the sharp page.
  let pageBlur = null;
  function syncPageBlur() {
    if (Services.prefs.getBoolPref(PREFIX + "sidebar.blur-transparent-pages", false)) {
      try { pageBlur ||= transparentPageBlur(); } catch (e) { console.error("[Glassflow] page blur failed to start:", e); }
    } else {
      const old = pageBlur;
      pageBlur = null;
      old?.destroy();
    }
  }
  function transparentPageBlur() {
    const NS = "http://www.w3.org/2000/svg", S = Services.prefs, root = document.documentElement;
    const toolbox = document.getElementById("navigator-toolbox"), box = document.getElementById("tabbrowser-tabbox");
    if (!toolbox || !box) return null;
    const attr = (e, k, v) => { const text = String(v); if (e.getAttribute(k) !== text) e.setAttribute(k, text); };
    const el = (parent, tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) attr(e, k, attrs[k]); parent.append(e); return e; };
    const svg = el(document.documentElement, "svg", { width: 0, height: 0, style: "position:fixed;pointer-events:none", "aria-hidden": "true" });
    const filter = el(svg, "filter", { id: "zzg-strip", filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
    const merged = (result, inputs) => { const m = el(filter, "feMerge", { result }); for (const i of inputs) el(m, "feMergeNode", { in: i }); return m; };
    // Left/right bands first, then top/bottom bands of that, which fills the
    // corners too. Each copy is clipped to the strip outside the page.
    const padLeft = el(filter, "feOffset", { in: "SourceGraphic", result: "pl" }), padRight = el(filter, "feOffset", { in: "SourceGraphic", result: "pr" });
    const padX = merged("px", ["pl", "pr", "SourceGraphic"]);
    const padTop = el(filter, "feOffset", { in: "px", result: "pt" }), padBottom = el(filter, "feOffset", { in: "px", result: "pb" });
    const padY = merged("p", ["pt", "pb", "px"]);
    const blur = el(filter, "feGaussianBlur", { in: "p", result: "b" });
    // A blurred rectangle cut at half alpha traces a round or superellipse
    // corner to within a fraction of a pixel.
    const flood = el(filter, "feFlood", { "flood-color": "#fff", result: "f" });
    const shapeBlur = el(filter, "feGaussianBlur", { in: "f", result: "fb" });
    const cut = el(filter, "feComponentTransfer", { in: "fb", result: "m" });
    const cutAlpha = el(cut, "feFuncA", { type: "linear" });
    const inside = el(filter, "feComposite", { in: "b", in2: "m", operator: "in", result: "bm" });
    const outside = el(filter, "feComposite", { in: "SourceGraphic", in2: "m", operator: "out", result: "o" });
    // A sum, not a merge: at the soft edge both halves are partial and "over"
    // would leave a darker seam.
    const sum = el(filter, "feComposite", { in: "bm", in2: "o", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0 });
    const wanted = () => S.getBoolPref(PREFIX + "sidebar.blur", false) || S.getBoolPref("zen.theme.acrylic-sidebar", false);
    const alpha = c => {
      if (c === "transparent") return 0;
      const m = c.match(/^rgba\((?:[^,]+,){3}\s*([\d.]+)\)$/) || c.match(/\/\s*([\d.]+)(%?)\s*\)$/);
      return m ? parseFloat(m[1]) / (m[2] === "%" ? 100 : 1) : 1;
    };
    const seeThrough = () => alpha(getComputedStyle(gBrowser.selectedBrowser).backgroundColor) < 1;
    // corner-shape is superellipse(K): round 1, squircle 2, bevel 0, scoop -1,
    // notch -infinity, square infinity. Its curve crosses the diagonal
    // r·(1 - 2^(-1/2^K)) in from both edges; a blurred rectangle cut at half
    // alpha crosses it 0.545 sigma in. One cut serves all four corners, so the
    // deepest corner sets it: nothing blurred may show outside the panel. A
    // shallower corner, and the inward shapes (bevel, scoop, notch), which a
    // convex cut can only follow from inside, keep a sliver of sharp page
    // under the panel for its own backdrop blur.
    const SHAPES = { round: 1, squircle: 2, bevel: 0, scoop: -1, notch: -Infinity, square: Infinity };
    const CORNERS = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"];
    const cornerDepth = cs => {
      // The shorthand repeats missing values the way border-radius does.
      const all = String(cs.cornerShape || "round").trim().split(/\s+(?![^(]*\))/);
      return Math.max(...CORNERS.map((corner, i) => {
        const radius = parseFloat(cs[`border${corner}Radius`]) || 0;
        const shape = String(cs[`corner${corner}Shape`] || all[i] || (i === 3 && all[1]) || all[0]).trim();
        const value = shape.match(/^superellipse\(\s*([^)\s]+)\s*\)$/)?.[1];
        let k = shape in SHAPES ? SHAPES[shape] : /^-?infinity$/i.test(value) ? (value[0] === "-" ? -Infinity : Infinity) : parseFloat(value);
        if (Number.isNaN(k)) k = 1;
        return radius * (1 - 2 ** (-1 / 2 ** k));
      }));
    };
    // Follows the panel every frame while it slides, in and out, so the blur
    // moves with it and stays until it has gone. Another mod's inline filter
    // on the page box is kept ahead of ours and put back afterwards.
    let frame = 0, previousFilter = null, appliedFilter = null, retired = false;
    const releaseFilter = () => {
      if (appliedFilter && box.style.getPropertyValue("filter") === appliedFilter) {
        if (previousFilter[0]) box.style.setProperty("filter", ...previousFilter);
        else box.style.removeProperty("filter");
      }
      previousFilter = appliedFilter = null;
    };
    const update = () => {
      frame = 0;
      const panel = document.getElementById("zen-toolbar-background"), p = panel?.getBoundingClientRect(), moving = sliding(toolbox);
      // Computed CSS resolves lengths (rem, calc, etc.) and the native/custom
      // switch once. A zero radius or disabled backdrop needs no page filter.
      const r = panel ? parseFloat(getComputedStyle(panel).backdropFilter.match(/\bblur\(([^)]+)\)/)?.[1]) : NaN;
      if (!wanted() || !(r > 0) || root.getAttribute("zen-compact-mode") !== "true" || !(revealed(toolbox) || moving) || !p?.width || !seeThrough()) {
        releaseFilter();
        return;
      }
      if (appliedFilter && box.style.getPropertyValue("filter") !== appliedFilter) {
        // A different filter belongs to someone else. An empty one was wiped
        // along with everything before ours: Zen's split view clears the page
        // box's whole inline style on every tab switch
        // (ZenViewSplitter._maybeRemoveFakeBrowser). Put ours back.
        if (box.style.getPropertyValue("filter")) return;
        previousFilter = appliedFilter = null;
      }
      const b = box.getBoundingClientRect(), W = b.width, H = b.height, pad = Math.ceil(3 * r);
      const at = (e, x, y, width, height) => { attr(e, "x", x); attr(e, "y", y); attr(e, "width", Math.max(0, width)); attr(e, "height", Math.max(0, height)); };
      const P = [p.left - b.left, p.top - b.top, p.width, p.height];
      // What the blur reads: the panel plus its reach, within the padded page.
      const ex = Math.max(-pad, P[0] - pad), ey = Math.max(-pad, P[1] - pad);
      const E = [ex, ey, Math.min(W + pad, P[0] + P[2] + pad) - ex, Math.min(H + pad, P[1] + P[3] + pad) - ey];
      at(filter, -pad, -pad, W + 2 * pad, H + 2 * pad);
      attr(padLeft, "dx", -pad); at(padLeft, -pad, E[1], pad, E[3]);
      attr(padRight, "dx", pad); at(padRight, W, E[1], pad, E[3]);
      attr(padTop, "dy", -pad); at(padTop, E[0], -pad, E[2], pad);
      attr(padBottom, "dy", pad); at(padBottom, E[0], H, E[2], pad);
      for (const e of [padX, padY]) at(e, ...E);
      for (const e of [blur, flood, shapeBlur, cut, inside]) at(e, ...P);
      for (const e of [outside, sum]) at(e, 0, 0, W, H);
      attr(blur, "stdDeviation", r);
      const cs = getComputedStyle(panel), sigma = Math.max(0.1, cornerDepth(cs) / 0.545), slope = Math.max(4, 3 * sigma);
      attr(shapeBlur, "stdDeviation", +sigma.toFixed(3));
      attr(cutAlpha, "slope", +slope.toFixed(3));
      attr(cutAlpha, "intercept", +(0.5 - slope / 2).toFixed(3));
      if (!appliedFilter) {
        previousFilter = [box.style.getPropertyValue("filter"), box.style.getPropertyPriority("filter")];
        appliedFilter = (previousFilter[0] && previousFilter[0] !== "none" ? previousFilter[0] + " " : "") + "url(#zzg-strip)";
        box.style.setProperty("filter", appliedFilter, "important");
        appliedFilter = box.style.getPropertyValue("filter"); // CSSOM normalizes URL quoting.
      }
      if (moving) frame = requestAnimationFrame(update);
    };
    const soon = () => { if (!retired) frame ||= requestAnimationFrame(update); };
    // Descendant icon/colour transitions do not move the sidebar. Rewriting
    // its page filter for each one invalidates the same pixels repeatedly.
    const onSlide = e => { if (e.target === toolbox && e.propertyName === "translate") soon(); };
    const mo = new MutationObserver(soon);
    mo.observe(toolbox, { attributes: true, attributeFilter: SHOWN });
    mo.observe(root, { attributes: true, attributeFilter: ["zen-compact-mode", "zen-renaming-tab"] });
    // Restored in the same task as the wipe, so no frame shows the bare page.
    const wiped = new MutationObserver(() => {
      if (retired || !appliedFilter || box.style.getPropertyValue("filter")) return;
      cancelAnimationFrame(frame);
      update();
    });
    wiped.observe(box, { attributes: true, attributeFilter: ["style"] });
    const prefs = { observe: soon };
    const transparency = window.matchMedia("(prefers-reduced-transparency: reduce)");
    transparency.addEventListener("change", soon);
    S.addObserver(PREFIX + "sidebar.", prefs);
    S.addObserver("zen.theme.acrylic-sidebar", prefs);
    window.addEventListener("resize", soon);
    for (const type of ["transitionrun", "transitioncancel"]) toolbox.addEventListener(type, onSlide);
    update();
    return { refresh: soon, destroy() {
      retired = true;
      mo.disconnect();
      wiped.disconnect();
      transparency.removeEventListener("change", soon);
      S.removeObserver(PREFIX + "sidebar.", prefs);
      S.removeObserver("zen.theme.acrylic-sidebar", prefs);
      window.removeEventListener("resize", soon);
      for (const type of ["transitionrun", "transitioncancel"]) toolbox.removeEventListener(type, onSlide);
      cancelAnimationFrame(frame);
      releaseFilter();
      svg.remove();
    } };
  }

  // Sidebar selection, navigation and slide completion share one invalidation
  // owner. Loading a new page while the sidebar stays open changes its backdrop
  // without a TabSelect or translate transition. Refresh after top-level load
  // completion, including the optional page filter's transparency decision.
  function sidebarBackdrop() {
    const root = document.documentElement, toolbox = document.getElementById("navigator-toolbox");
    const page = document.getElementById("tabbrowser-tabbox");
    let frame = 0, retired = false, waiter = null;
    // The first open after a page loaded (or a tab or launch) showed no blur
    // on Windows until the next open: the renderer blurred a stale copy of
    // the page, and changing the filter alone re-blurs that same copy. Once
    // per changed page, the page itself is repainted for the same two frames.
    let pageChanged = true;
    // Zen's workspace switch re-blurs this panel on every frame while it fades
    // the background; a redraw then only adds another full blur. It waits for
    // the switch to finish and runs once.
    const switching = () => !!toolbox?.hasAttribute?.("animating-background");
    const dropWaiter = () => { waiter?.disconnect(); waiter = null; };
    const refresh = () => {
      if (retired) return;
      pageBlur?.refresh();
      cancelAnimationFrame(frame);
      toolbox?.removeAttribute("zzg-redraw");
      page?.removeAttribute("zzg-repaint");
      if (switching()) {
        if (!waiter && toolbox) {
          waiter = new MutationObserver(() => { if (!switching()) { dropWaiter(); refresh(); } });
          waiter.observe(toolbox, { attributes: true, attributeFilter: ["animating-background"] });
        }
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (retired || !toolbox || root.getAttribute("zen-compact-mode") !== "true" || !revealed(toolbox)) return;
        const panel = document.getElementById("zen-toolbar-background");
        if (!panel || getComputedStyle(panel).backdropFilter === "none") return;
        // ponytail: finite renderer invalidation, not a renderer repair. Retain
        // until Windows load/slide captures prove stale backdrops are fixed.
        toolbox.setAttribute("zzg-redraw", "");
        const repaint = pageChanged && page;
        if (repaint) { pageChanged = false; page.setAttribute("zzg-repaint", ""); }
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            frame = 0; toolbox.removeAttribute("zzg-redraw");
            if (repaint) page.removeAttribute("zzg-repaint");
          });
        });
      });
    };
    // A page keeps painting after its load finishes (images, fonts, scripts),
    // the sidebar may open while it is still loading, a site can change page
    // in place (no load), and a switched-to tab shows its content only once
    // Firefox finishes the switch: each counts the page as changed, redraws
    // an open sidebar, and redraws it again as the page settles.
    let settleTimers = [];
    const clearSettle = () => { for (const id of settleTimers) clearTimeout(id); settleTimers = []; };
    const settle = () => {
      pageChanged = true; refresh();
      clearSettle();
      settleTimers = [400, 1500, 4000].map(ms => setTimeout(() => { if (!retired) { pageChanged = true; refresh(); } }, ms));
    };
    const progress = {
      onStateChange(browser, wp, _request, flags) {
        const W = Ci.nsIWebProgressListener;
        if (browser !== gBrowser.selectedBrowser || !wp?.isTopLevel || !(flags & W.STATE_IS_NETWORK)) return;
        if (flags & W.STATE_START) { pageChanged = true; return; }
        if (flags & W.STATE_STOP) settle();
      },
      onLocationChange(browser, wp, _request, _location, flags) {
        if (browser !== gBrowser.selectedBrowser || !wp?.isTopLevel) return;
        pageChanged = true;
        // A load ends in STATE_STOP; a same-document change has no load.
        if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) settle();
      },
    };
    // A loaded page switched to is shown only once its picture is ready (the
    // old page staying on screen meanwhile with GPU compositing): redrawn
    // then too, the frame it appears, not only at TabSwitchDone, which comes
    // after Firefox's 300 ms clean-up.
    let shownFrame = 0;
    const showing = () => { try { const v = gBrowser._switcher?.visibleTab; return !v || v === gBrowser.selectedTab; } catch { return true; } };
    const whenShown = () => {
      cancelAnimationFrame(shownFrame);
      if (showing()) return;
      const until = Date.now() + 1500, tab = gBrowser.selectedTab;
      const check = () => {
        shownFrame = 0;
        if (retired || gBrowser.selectedTab !== tab) return;
        if (showing() || Date.now() > until) { pageChanged = true; refresh(); return; }
        shownFrame = requestAnimationFrame(check);
      };
      shownFrame = requestAnimationFrame(check);
    };
    const selected = () => { pageChanged = true; refresh(); whenShown(); };
    // Also as the sidebar starts to slide in, so a changed page is right for
    // the whole slide rather than only once it has stopped.
    const slide = e => {
      if (e.target !== toolbox || e.propertyName !== "translate") return;
      if (e.type === "transitionend" || (pageChanged && toolbox.matches(SHOWN_SELECTOR))) refresh();
    };
    gBrowser.addTabsProgressListener(progress);
    gBrowser.tabContainer.addEventListener("TabSelect", selected);
    window.addEventListener("TabSwitchDone", settle, true);
    toolbox?.addEventListener("transitionend", slide);
    toolbox?.addEventListener("transitionrun", slide);
    return () => {
      retired = true;
      dropWaiter();
      clearSettle();
      cancelAnimationFrame(shownFrame);
      cancelAnimationFrame(frame);
      toolbox?.removeAttribute("zzg-redraw");
      page?.removeAttribute("zzg-repaint");
      gBrowser.removeTabsProgressListener(progress);
      gBrowser.tabContainer.removeEventListener("TabSelect", selected);
      window.removeEventListener("TabSwitchDone", settle, true);
      toolbox?.removeEventListener("transitionend", slide);
      toolbox?.removeEventListener("transitionrun", slide);
    };
  }

  const APPEARANCE = "zzglass-saved.appearance";
  // A mod's declared settings, as Sine serves its preferences.json.
  function declared(mod) {
    return fetch(`chrome://sine/content/${mod}/preferences.json`).then(res => res.json());
  }
  // Only declared appearance settings, never an entire profile branch, read
  // when the Tools menu first opens. A mod that is not installed adds none.
  let appearanceNames = null, appearanceLoad = null;
  function appearancePrefs() {
    return appearanceLoad ??= (async () => {
      const names = new Set();
      for (const mod of ["glassflow", "groupflow", "iconflow"]) {
        let rows;
        try { rows = await declared(`zz-${mod}`); } catch { continue; }
        for (const row of rows) {
          const name = row.property;
          if (!/^zz(?:glass|group|icon)\./.test(name || "") ||
              /\.ui\.|\.other\.|icon-rules|collapse-keep-last-used|neutralize-others/.test(name)) continue;
          if (["checkbox", "dropdown", "string", "text"].includes(row.type)) names.add(name);
        }
      }
      return appearanceNames = names;
    })();
  }
  // No embedded image/file address or path in a saved value, even in a CSS
  // text setting. A colour's alpha slash (rgb(0 0 0 / 15%)) is not a path.
  const UNSAFE = /url\s*\(|\\|[a-z][\w+.-]*:|[a-z.~]\/|\/\.?[a-z~]/i;
  async function appearanceSnapshot() {
    const S = Services.prefs, values = {};
    for (const name of await appearancePrefs()) {
      const type = S.getPrefType(name), had = S.prefHasUserValue(name);
      const value = !had ? null : type === S.PREF_BOOL ? S.getBoolPref(name)
        : type === S.PREF_INT ? S.getIntPref(name) : S.getStringPref(name);
      if (typeof value === "string" && UNSAFE.test(value)) continue;
      values[name] = { had, type, value };
    }
    return { version: 1, values };
  }
  // The saved snapshot when it is whole and valid. Before the declared names
  // are read the Tools menu checks only its shape; restoring checks names.
  function savedAppearance(names = appearanceNames) {
    try {
      const saved = JSON.parse(Services.prefs.getStringPref(APPEARANCE, "null"));
      if (saved?.version !== 1 || !saved.values || Array.isArray(saved.values)) return null;
      const S = Services.prefs;
      for (const [name, entry] of Object.entries(saved.values)) {
        if (names && !names.has(name) || typeof entry?.had !== "boolean") return null;
        if (!entry.had) { if (entry.value !== null) return null; continue; }
        const v = entry.value;
        if (!(entry.type === S.PREF_BOOL && typeof v === "boolean" || entry.type === S.PREF_INT && Number.isInteger(v) ||
          entry.type === S.PREF_STRING && typeof v === "string" && !UNSAFE.test(v))) return null;
      }
      return saved;
    } catch { return null; }
  }
  async function restoreAppearance() {
    const saved = savedAppearance(appearanceNames ?? await appearancePrefs()), S = Services.prefs;
    if (!saved || window[INSTANCE_KEY] !== instance) return false;
    for (const [name, entry] of Object.entries(saved.values)) {
      if (!entry.had) S.clearUserPref(name);
      else if (entry.type === S.PREF_BOOL) S.setBoolPref(name, entry.value);
      else if (entry.type === S.PREF_INT) S.setIntPref(name, entry.value);
      else S.setStringPref(name, entry.value);
    }
    return true;
  }
  const toolItems = new Set();
  function toolsMenu(event) {
    if (event.target.id !== "menu_ToolsPopup") return;
    appearancePrefs();
    for (const node of toolItems) node.remove(); toolItems.clear();
    const actions = [
      ["appearance-save", "Save appearance", async () => {
        const saved = await appearanceSnapshot();
        if (window[INSTANCE_KEY] === instance) Services.prefs.setStringPref(APPEARANCE, JSON.stringify(saved));
      }],
      ["appearance-restore", "Restore appearance", restoreAppearance],
      ["appearance-copy", "Copy appearance", appearanceSnapshot],
      ["mods-report-copy", "Copy Zen Mods Report", async () => {
        const { collectReport } = ChromeUtils.importESModule("chrome://sine/content/zz-glassflow/zen-mods-report.sys.mjs");
        return collectReport(window);
      }],
    ];
    for (const [id, label, action] of actions) {
      if (label === "Restore appearance" && !savedAppearance()) continue;
      const item = document.createXULElement("menuitem"); item.setAttribute("label", label); item.setAttribute("data-zz-action", "glassflow--" + id);
      item.addEventListener("command", async () => {
        try {
          if (window[INSTANCE_KEY] !== instance) return;
          const value = await action();
          if (window[INSTANCE_KEY] !== instance) return;
          if (label.startsWith("Copy ")) Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(JSON.stringify(value));
        } catch (error) { console.error("[Glassflow] Tools action failed", error); }
      });
      event.target.appendChild(item); toolItems.add(item);
    }
  }

  // Keep the image's layout origin on the device-pixel grid before scaling.
  // Fractional layout placement can change raster placement at compositor
  // handoff even when the CSS center stays fixed. Translated layers do not fix
  // that: align layout once, then leave every animation frame to CSS.
  function iconAlignment() {
    const selector = "#zen-workspaces-button img.zen-workspace-icon, .tabbrowser-tab[zen-essential='true'] .tab-icon-image";
    const toolbox = document.getElementById("navigator-toolbox");
    const owned = new Map(), abort = new AbortController();
    let frame = 0;
    const clear = image => {
      image.style.removeProperty("--zzg-icon-pixel-x");
      image.style.removeProperty("--zzg-icon-pixel-y");
      resize.unobserve(image); owned.delete(image);
    };
    function update() {
      frame = 0;
      // Its translated screen coordinates are transient while compact mode
      // slides the sidebar. Align at the endpoint, including its first reveal.
      if (sliding(toolbox)) return;
      const keep = new Set(), writes = [], dpr = window.devicePixelRatio || 1;
      for (const image of document.querySelectorAll(selector)) {
        const style = getComputedStyle(image), kind = style.getPropertyValue("--zzg-icon-align").trim();
        if (kind !== "workspace" && kind !== "favorite") continue;
        keep.add(image);
        const box = image.getBoundingClientRect();
        if (!box.width || !box.height || box.right <= 0 || box.bottom <= 0 || box.left >= innerWidth || box.top >= innerHeight) continue;
        const factor = kind === "workspace" ? 2 : 1;
        const old = owned.get(image) || {
          x: (parseFloat(style.getPropertyValue("--zzg-icon-pixel-x")) || 0) / factor,
          y: (parseFloat(style.getPropertyValue("--zzg-icon-pixel-y")) || 0) / factor,
        };
        const align = (center, size, offset) => {
          const raw = center - offset, phase = Math.round(size * dpr) % 2 / 2;
          return Math.round(((Math.round(raw * dpr - phase) + phase) / dpr - raw) * 60) / 60;
        };
        const x = align(box.x + box.width / 2, parseFloat(style.width), old.x);
        const y = align(box.y + box.height / 2, parseFloat(style.height), old.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (!owned.has(image) || Math.abs(x - old.x) > 1 / 60 || Math.abs(y - old.y) > 1 / 60)
          writes.push({ image, kind, x, y });
      }
      for (const image of owned.keys()) if (!keep.has(image)) clear(image);
      // Batch reads above; only layout changes write, never hover/press frames.
      for (const { image, kind, x, y } of writes) {
        const factor = kind === "workspace" ? 2 : 1; // absolute flex centering splits margins
        image.style.setProperty("--zzg-icon-pixel-x", `${x * factor}px`);
        image.style.setProperty("--zzg-icon-pixel-y", `${y * factor}px`);
        if (!owned.has(image)) resize.observe(image);
        owned.set(image, { x, y });
      }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    for (const id of ["navigator-toolbox", "zen-workspaces-button", "tabbrowser-tabs"]) {
      const node = document.getElementById(id); if (node) resize.observe(node);
    }
    const mutations = new MutationObserver(records => {
      if (records.some(r => r.type === "attributes" || [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 &&
        (n.matches(".tab-icon-image,.zen-workspace-icon") || n.querySelector(".tab-icon-image,.zen-workspace-icon"))))) schedule();
    });
    // Icons live in Zen's app area (sidebar, Library); menus and popups,
    // the window's busiest children, sit outside it.
    mutations.observe(document.getElementById("zen-main-app-wrapper") || document.documentElement, { childList: true, subtree: true });
    if (toolbox) {
      mutations.observe(toolbox, { attributes: true, attributeFilter: SHOWN });
      const moved = event => { if (event.target === toolbox && event.propertyName === "translate") schedule(); };
      for (const type of ["transitionend", "transitioncancel"]) toolbox.addEventListener(type, moved, { signal: abort.signal });
    }
    for (const type of ["resize", "TabOpen", "TabClose", "TabPinned", "TabUnpinned", "ZenWorkspacesUIUpdate", "aftercustomization"])
      window.addEventListener(type, schedule, { signal: abort.signal });
    const prefs = { observe: schedule }; Services.prefs.addObserver(PREFIX, prefs);
    schedule();
    return () => {
      abort.abort(); resize.disconnect(); mutations.disconnect(); cancelAnimationFrame(frame);
      Services.prefs.removeObserver(PREFIX, prefs);
      for (const image of owned.keys()) clear(image);
    };
  }

  // One retargetable horizontal settle on the existing title. Zen owns its
  // transform (including the 1.24 sublabel lift), which must stay live throughout.
  function tabMotion() {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const active = new Map();
    const presses = new Map();
    let held = null;
    const enabled = () => !reduced.matches && Services.prefs.getBoolPref(PREFIX + "motion.enabled", true) &&
      !Services.prefs.getBoolPref(PREFIX + "instant-ui", false) && !window.Motion?.MotionGlobalConfig?.instantAnimations;
    function clearPress(host) {
      clearTimeout(presses.get(host)?.timer); presses.delete(host);
      host.removeAttribute("zzg-icon-pressed"); host.removeAttribute("zzg-icon-click");
      if (held === host) held = null;
    }
    function cancelPresses() {
      for (const host of presses.keys()) clearPress(host);
      if (folderIcon) { folderIcon.animation.cancel(); folderIcon.icon.removeAttribute("zzg-folder-press"); folderIcon = null; }
    }
    function cancel() { for (const { animation } of active.values()) animation.cancel(); active.clear(); cancelPresses(); }
    // Native CSS remains the only scale owner. Hold a short tap for the 90ms
    // compression, then use a 240ms spring return; native activation never waits.
    // A press anywhere on a folder's header gives its icon the same press:
    // the 90ms compression, then a spring back that overshoots and settles.
    // Its hover slide owns its CSS transition, so the press runs as its own
    // animation.
    let folderIcon = null;
    function folderPress(event) {
      const header = event.target.closest?.(".tab-group-label-container");
      const icon = header?.querySelector(":scope > :is(.zzgf-icon, .tab-group-folder-icon)");
      if (!icon?.closest("#navigator-toolbox, .zen-library-space-tabs") ||
          event.target.closest("button, input, [editing], .zzgf-control, .zzgf-close, .tab-close-button, .tab-reset-button")) return false;
      folderIcon?.animation?.cancel();
      // Zen's open/close morph slides and skews the folder's panels; beside
      // the zoom it read as a jitter. While pressed the state swaps at once,
      // so the zoom is the only motion.
      icon.setAttribute("zzg-folder-press", "");
      const animation = icon.animate([{ scale: 1 }, { scale: .95 }], { duration: 90, easing: "cubic-bezier(.2,.7,.3,1)", fill: "forwards" });
      folderIcon = { icon, animation, at: performance.now() };
      return true;
    }
    function folderRelease() {
      if (!folderIcon) return;
      const { icon, animation, at } = folderIcon; folderIcon = null;
      setTimeout(() => {
        if (!icon.isConnected) return;
        animation.cancel();
        // The shared spring easing overshoots by a share of the distance,
        // which over a 5% press is too small to see: the overshoot is drawn.
        const back = icon.animate([
          { scale: .95, easing: "cubic-bezier(.2,.7,.3,1)" },
          { scale: 1.06, offset: .4, easing: "cubic-bezier(.4,0,.4,1)" },
          { scale: .985, offset: .72, easing: "cubic-bezier(.4,0,.4,1)" },
          { scale: 1 },
        ], { duration: 340 });
        const done = () => { if (folderIcon?.icon !== icon) icon.removeAttribute("zzg-folder-press"); };
        back.finished.then(done, done);
      }, Math.max(0, 90 - (performance.now() - at)));
    }
    function press(event) {
      if ((event.type === "keydown" ? event.repeat || !["Enter", " "].includes(event.key)
        : event.button !== 0 || event.isPrimary === false) || !enabled()) return;
      if (folderPress(event)) return;
      if (event.target.closest?.("button, input, menuitem, .tab-close-button, .tab-icon-overlay, .tab-sharing-icon-overlay")) return;
      const host = event.target.closest?.(".tabbrowser-tab[zen-essential='true'], #zen-workspaces-button toolbarbutton");
      const image = host?.querySelector(".tab-icon-image, .zen-workspace-icon");
      if (!image || !host.closest("#navigator-toolbox, .zen-library-space-tabs") ||
          host.closest("#zen-workspaces-button") && !Services.prefs.getBoolPref(PREFIX + "workspaces.enabled", true)) return;
      if (held && held !== host) clearPress(held);
      clearTimeout(presses.get(host)?.timer);
      held = host; presses.set(host, { at: performance.now(), timer: null });
      host.setAttribute("zzg-icon-click", ""); host.setAttribute("zzg-icon-pressed", "");
    }
    function release(event) {
      if (event.type === "keyup" ? ["Enter", " "].includes(event.key) : event.button === 0) folderRelease();
      if (!held || event.type === "keyup" && !["Enter", " "].includes(event.key) ||
          event.type === "pointerup" && event.button !== 0) return;
      const host = held, record = presses.get(host); held = null;
      record.timer = setTimeout(() => {
        host.removeAttribute("zzg-icon-pressed");
        record.timer = setTimeout(() => clearPress(host), 240);
      }, Math.max(0, 90 - (performance.now() - record.at)));
    }
    const inputs = [["pointerdown", press], ["pointerup", release], ["keydown", press], ["keyup", release],
      ["pointercancel", cancelPresses], ["dragstart", cancelPresses], ["deactivate", cancelPresses]];
    for (const [type, handler] of inputs) window.addEventListener(type, handler, true);
    function settle(label) {
      if (!label?.isConnected || !enabled()) return;
      const old = active.get(label);
      old?.animation.cancel();
      const style = getComputedStyle(document.documentElement);
      const duration = 90 + (parseFloat(style.getPropertyValue("--zzg-motion-ms")) || 150);
      const easing = style.getPropertyValue("--zzg-motion-ease").trim() || "cubic-bezier(.2,.85,.25,1)";
      // Added on top of the label's own translate (the hover slide that
      // makes room for a left close button), so a click never undoes it.
      const animation = label.animate([
        { translate: "0px", offset: 0, easing: "cubic-bezier(.2,.7,.3,1)" },
        { translate: "4px", offset: .24, easing: "cubic-bezier(.3,0,.35,1)" },
        { translate: "-1px", offset: .65, easing },
        { translate: "0px", offset: 1 },
      ], { duration, composite: "add" });
      active.set(label, { animation });
      animation.finished.then(() => { if (active.get(label)?.animation === animation) active.delete(label); }, () => {});
    }
    const selected = event => settle(event.target.querySelector?.(".tab-label"));
    const clicked = event => {
      if (event.button !== 0 || event.target.closest?.("button, toolbarbutton, input, menuitem, .zzgf-control")) return;
      const header = event.target.closest?.(".tab-group-label-container");
      if (header?.closest(":is(#navigator-toolbox, .zen-library-space-tabs)")) settle(header.querySelector(".tab-group-label"));
    };
    const changed = { observe: cancel };
    gBrowser.tabContainer.addEventListener("TabSelect", selected);
    window.addEventListener("click", clicked);
    reduced.addEventListener("change", cancel);
    Services.prefs.addObserver(PREFIX + "motion.", changed);
    Services.prefs.addObserver(PREFIX + "instant-ui", changed);
    return () => {
      cancel();
      for (const [type, handler] of inputs) window.removeEventListener(type, handler, true);
      gBrowser.tabContainer.removeEventListener("TabSelect", selected);
      window.removeEventListener("click", clicked);
      reduced.removeEventListener("change", cancel);
      Services.prefs.removeObserver(PREFIX + "motion.", changed);
      Services.prefs.removeObserver(PREFIX + "instant-ui", changed);
    };
  }

  // Blended Addressbar's "glow" loading bar (kkugot/blended-addressbar, along
  // its address bar), on every loading tab and on a folder header whose own
  // page (Groupflow) is loading: its progress model (scripts/loadbar.js) and
  // its drawing (styles/loadbar.css, in userChrome.css). A load starts at 8%;
  // every 250ms it creeps a share of the way to 90%, or follows the page's
  // real progress up to 95%; done, it runs to the end and fades after 450ms.
  // Each is drawn by an element of its own, behind the tab's content, as a
  // light passing through it: --zzg-load-p places its head.
  function tabLoading() {
    const { STATE_START, STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener;
    const loads = new Map();
    let timer = 0;
    // Where a tab's load shows: its background, and the header of the folder
    // its own page stands for.
    const hosts = tab => [tab.querySelector(".tab-background"),
      tab.hasAttribute("zzgf-page-tab") && tab.group?.querySelector(":scope > .tab-group-label-container")].filter(Boolean);
    const bars = new Set();
    function paint(tab, load) {
      const showing = load.loading || Date.now() < load.hideAt;
      for (const host of hosts(tab)) {
        let bar = host.querySelector(":scope > .zzg-loadbar");
        if (!bar && !showing) continue;
        if (!bar) {
          bar = host.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "div");
          bar.className = "zzg-loadbar";
          bar.setAttribute("aria-hidden", "true");
          host.prepend(bar);
          bars.add(bar);
        }
        bar.style.setProperty("--zzg-load-p", load.progress.toFixed(4));
        if (showing) bar.setAttribute("loading", "true");
        else fade(bar);
      }
    }
    function fade(bar) {
      if (!bar.hasAttribute("loading")) return;
      bar.removeAttribute("loading");
      setTimeout(() => { if (!bar.hasAttribute("loading")) { bar.remove(); bars.delete(bar); } }, 250);
    }
    function tick() {
      for (const [tab, load] of loads) {
        if (!tab.isConnected || (!load.loading && Date.now() >= load.hideAt)) { paint(tab, { ...load, loading: false, hideAt: 0 }); loads.delete(tab); }
        else { advance(load); paint(tab, load); }
      }
      if (!loads.size) { clearInterval(timer); timer = 0; }
    }
    function advance(load, fraction) {
      if (!load.loading) return;
      const next = Number.isFinite(fraction) ? Math.min(0.95, Math.max(0, fraction)) : load.progress + Math.max(0, 0.9 - load.progress) * 0.08;
      load.progress = Math.max(load.progress, next);
    }
    function track(tab, phase, fraction) {
      let load = loads.get(tab);
      if (phase === "start") loads.set(tab, load = { progress: 0.08, loading: true, hideAt: 0 });
      else if (!load) return;
      else if (phase === "stop") { if (load.loading) Object.assign(load, { progress: 1, loading: false, hideAt: Date.now() + 450 }); }
      else advance(load, fraction);
      paint(tab, load);
      timer ||= setInterval(tick, 250);
    }
    const listener = {
      onStateChange(browser, webProgress, request, flags) {
        if (!webProgress.isTopLevel || !(flags & STATE_IS_WINDOW)) return;
        const tab = gBrowser.getTabForBrowser(browser);
        if (!tab) return;
        if (flags & STATE_START) track(tab, "start");
        else if (flags & STATE_STOP) track(tab, "stop");
      },
      onProgressChange(browser, webProgress, request, curSelf, maxSelf, curTotal, maxTotal) {
        const tab = maxTotal > 0 && gBrowser.getTabForBrowser(browser);
        if (tab) track(tab, "progress", curTotal / maxTotal);
      },
    };
    const closed = event => { const load = loads.get(event.target); if (load) { loads.delete(event.target); paint(event.target, { ...load, loading: false, hideAt: 0 }); } };
    gBrowser.addTabsProgressListener(listener);
    gBrowser.tabContainer.addEventListener("TabClose", closed);
    // Tabs already loading when this starts.
    for (const tab of gBrowser.tabs) if (tab.hasAttribute("busy")) track(tab, "start");
    return () => {
      try { gBrowser.removeTabsProgressListener(listener); } catch {}
      gBrowser.tabContainer.removeEventListener("TabClose", closed);
      clearInterval(timer); timer = 0;
      loads.clear();
      for (const bar of bars) bar.remove();
      bars.clear();
    };
  }

  function start() {
    const stopMotion = tabMotion();
    let stopLoading = () => {};
    try { stopLoading = tabLoading(); } catch (e) { console.error("[Glassflow] tab loading bar failed to start:", e); }
    const stopAlignment = iconAlignment();
    window.addEventListener("popupshowing", toolsMenu);
    syncInstantUI();
    Services.prefs.addObserver(PREFIX, prefVarObserver);
    try { Services.ww.registerNotification(zenWindowWatcher); for (const win of openZenWindows()) dressZenWindow(win); } catch {}
    try { syncOtherMods(); } catch (e) { console.error("[Glassflow] other mods failed:", e); }
    for (const branch of OTHER_WATCH) Services.prefs.addObserver(branch, otherModsObserver);
    try {
      gBrowser.addTabsProgressListener(iconKeeper);
      for (const tab of gBrowser.tabs) {
        if (tab.linkedPanel && tab.linkedBrowser?.mIconURL)
          iconKeeper.onLinkIconAvailable(tab.linkedBrowser, tab.linkedBrowser.mIconURL);
      }
    } catch (e) { console.error("[Glassflow] favicon hold failed to start:", e); }
    syncPageBlur();
    const stopBackdrop = sidebarBackdrop();
    // Sine cleanup and window unload can both run; retire this copy once.
    let retired = false;
    const cleanup = () => {
      if (retired) return;
      retired = true;
      stopMotion();
      stopLoading();
      stopAlignment();
      window.removeEventListener("popupshowing", toolsMenu);
      for (const item of toolItems) item.remove(); toolItems.clear();
      window.removeEventListener("unload", cleanup);
      try { Services.prefs.removeObserver(PREFIX, prefVarObserver); } catch {}
      try { Services.ww.unregisterNotification(zenWindowWatcher); } catch {}
      for (const branch of OTHER_WATCH) try { Services.prefs.removeObserver(branch, otherModsObserver); } catch {}
      restoreInstantUI();
      try { gBrowser.removeTabsProgressListener(iconKeeper); } catch {}
      stopBackdrop();
      try { pageBlur?.destroy(); } catch {}
      pageBlur = null;
    };
    window.addEventListener("unload", cleanup, { once: true });
    // Registered with Sine, so an update re-injects this script live, no
    // restart: Sine calls cleanup, then loads the new file into the same
    // window, and the instance guard at the top retires whatever copy is
    // still here. Safe now that start() is contained and the top level
    // does nothing that can throw; the DOM unload listener above still
    // releases everything when the window closes.
    // A release (disable or removal) also hands back other mods' settings and
    // takes this mod's variables off the root, where other mods read them. An
    // update or a closing window keeps both: the next copy writes the same.
    try {
      window.addUnloadListener?.(() => {
        cleanup();
        if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-glassflow") === "release") {
          try { syncOtherMods(true); } catch {}
          const style = document.documentElement.style;
          for (const name of [...style].filter(n => n.startsWith("--zzglass-"))) style.removeProperty(name);
        }
      });
    } catch {}
    instance.retire = cleanup;
  }

  // ---- other mods ---------------------------------------------------------
  // Other mods' settings are ordinary prefs, so they can be set from here.
  // Each row under "Other mods" switches off the ones that double up with
  // something Glassflow or Groupflow draws, but only while that feature of
  // ours is on, and only settings the other mod has actually written. The
  // value found is saved and put back when the row or our feature goes off;
  // a setting changed by hand since then is left alone.
  const OTHER_MODS = {
    arc: [
      ["arc-macos-style-buttons", false, "zzglass.buttons.enabled"],
      ["arc-grayscale-unloaded-tabs", false, "zzglass.pending.enabled"],
      ["arc-folder-bg", false, "zzgroup.enabled"],
      ["arc.tab-groups-disable", 1, "zzgroup.enabled"],
    ],
    // Arc's blur and transparency settings that sit on the same surfaces as
    // ours. Its compact-sidebar blur is not here: Glassflow's Zen blur
    // replaces it on the panel itself.
    "arc-glass": [
      ["arc-compact-sidebar-bg", "transparent", "zzglass.sidebar.enabled"],
      ["arc-menu-opacity", false, "zzglass.overlays.enabled"],
    ],
    // Arc's workspace icon styles sit on the same switcher as ours; 3 is its
    // "Disable".
    "arc-workspaces": [["arc-workspace-style", 3, "zzglass.workspaces.enabled"]],
    "zen-fade": [
      ["browser.tabs.fadeOutUnloadedTabs", false, "zzglass.pending.enabled"],
      ["browser.tabs.fadeOutExplicitlyUnloadedTabs", false, "zzglass.pending.enabled"],
    ],
    superpins: [
      ["uc.tabs.dim-type", "", "zzglass.pending.enabled"],
      ["uc.tabs.strikethrough-on-pending", false, "zzglass.pending.enabled"],
    ],
    "sidebar-expand": [["mod.autoexpand.fade_sleeping_tabs", false, "zzglass.pending.enabled"]],
    "transparent-zen": [["mod.sameerasw_zen_compact_sidebar_type", "0", "zen.theme.acrylic-sidebar"]],
  };
  const OTHER_SAVED = "zzglass-saved.other-mods";   // outside PREFIX: not a CSS variable
  // release: Glassflow is being disabled or removed, so every override goes back.
  function syncOtherMods(release = false) {
    if (!release && Services.wm.getMostRecentWindow("navigator:browser") !== window) return;
    const S = Services.prefs;
    const get = name => {
      try {
        switch (S.getPrefType(name)) {
          case S.PREF_BOOL: return S.getBoolPref(name);
          case S.PREF_INT: return S.getIntPref(name);
          case S.PREF_STRING: return S.getStringPref(name);
        }
      } catch {}
      return undefined;
    };
    const set = (name, v) => typeof v === "boolean" ? S.setBoolPref(name, v)
      : typeof v === "number" ? S.setIntPref(name, v) : S.setStringPref(name, v);
    let before = "{}", saved = {};
    try { before = S.getStringPref(OTHER_SAVED, "{}"); saved = JSON.parse(before) || {}; } catch {}
    for (const [row, entries] of Object.entries(OTHER_MODS)) {
      const rowOn = S.getBoolPref(PREFIX + "other." + row, true);
      for (const [name, value, when] of entries) {
        const now = get(name), was = saved[name];
        try {
          if (!release && rowOn && S.getBoolPref(when, false)) {
            if (was || now === undefined || now === value) continue;
            saved[name] = { had: S.prefHasUserValue(name), v: now, applied: value };
            set(name, value);
          } else if (was) {
            if (now === was.applied) was.had ? set(name, was.v) : S.clearUserPref(name);
            delete saved[name];
          }
        } catch (e) { console.warn("[Glassflow] other mods:", name, e); }
      }
    }
    // A setting no longer on any row (Arc's compact-sidebar blur, which this
    // used to zero) goes back to what it was, unless changed by hand since.
    const listed = new Set(Object.values(OTHER_MODS).flat().map(([name]) => name));
    for (const [name, was] of Object.entries(saved)) {
      if (listed.has(name)) continue;
      try { if (get(name) === was.applied) was.had ? set(name, was.v) : S.clearUserPref(name); } catch {}
      delete saved[name];
    }
    const after = JSON.stringify(saved);
    if (after !== before) try { S.setStringPref(OTHER_SAVED, after); } catch {}
  }
  // The rows' own switches and the features they follow.
  const OTHER_WATCH = [PREFIX + "other.", ...new Set(Object.values(OTHER_MODS).flat().map(([, , when]) => when))];
  const otherModsObserver = { observe: () => syncOtherMods() };

  // ---- declared defaults --------------------------------------------------
  // Sine does not write the defaults declared in preferences.json into the
  // profile. manager.sys.mjs says so outright: "TODO: Apply default
  // preferences." So an unset pref reads as whatever the READER falls back
  // to, and the readers disagree with each other.
  //
  // A mod's own reader falls back one way (getBoolPref(name, true) here),
  // Sine's settings panel another (getBoolPref(name, false) when deciding
  // whether a conditioned row shows), and a -moz-pref() media query in the
  // stylesheet a third. Each is reasonable alone; together they produce a mod
  // behaving as if a setting is on while every row it governs is hidden as if
  // it were off.
  //
  // Writing each declared default once, and only when the pref has never
  // been set, removes the disagreement for all three at once. Nothing that
  // was already chosen is touched.
  const MOD_ID = "zz-glassflow";
  async function seedDefaults() {
    let rows;
    try { rows = await declared(MOD_ID); } catch { return false; }

    const S = Services.prefs;
    let wrote = 0;
    for (const pref of rows) {
      const name = pref?.property;
      const value = pref?.defaultValue;
      if (!name || !name.startsWith(PREFIX) || value === undefined || value === null) continue;
      try {
        if (S.getPrefType(name) !== S.PREF_INVALID) continue;   // already chosen
        if (typeof value === "boolean") S.setBoolPref(name, value);
        else if (typeof value === "number") S.setIntPref(name, value);
        else if (typeof value === "string") S.setStringPref(name, value);
        else continue;
        wrote++;
      } catch {}
    }
    return wrote > 0;
  }

  // Written the moment this script is injected, not from start(). These
  // variables need only Services.prefs and the document element -- never
  // gBrowser -- and browser-delayed-startup-finished, which start() waits for,
  // fires well AFTER first paint. Deferring meant every window opened painting
  // the CSS fallbacks (10px roundness, the default tints) and then snapping to
  // the configured values. Doing it here is what actually makes the startup comment
  // above true.
  try { injectPrefVars(); } catch {}
  // Seeding is a file read, so it cannot happen before first paint like the
  // line above. Re-inject after it, and only if it actually wrote something,
  // so a profile that already has its prefs pays nothing.
  seedDefaults().then((wrote) => { if (wrote) injectPrefVars(); }).catch(() => {});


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

  const startOnce = () => {
    // A newer copy of this script may have claimed the window while this one
    // was waiting; that copy owns the registrations, so this one stays quiet.
    if (started || window[INSTANCE_KEY] !== instance) return;
    started = true;
    stopWaiting();
    try { start(); } catch (e) {
      console.error("[Glassflow] failed to start:", e);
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
  instance.retire = stopWaiting;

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
