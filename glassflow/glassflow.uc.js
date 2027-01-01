// ==UserScript==
// @name           Glassflow
// @description    Glassflow's preference variables, sidebar blur upkeep, tab motion and Tools menu commands.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Glassflow] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzglassInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch (error) { warnOnce("retiring the old copy", error); }
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const PREFIX = "zzglass.";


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

  function readPrefValue(full) {
    const P = Services.prefs;
    let type;
    try { type = P.getPrefType(full); } catch { return null; }
    try {
      if (type === P.PREF_STRING) {
        const v = P.getStringPref(full);
        return v === "" ? null : v;
      }
      if (type === P.PREF_INT) return String(P.getIntPref(full));
    } catch {}
    return null;
  }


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
    const cfg = (window.Motion ?? window.gZenUIManager?.motion)?.MotionGlobalConfig;
    if (!cfg) return;
    instantOverride = { cfg, value: cfg.instantAnimations,
      had: Object.hasOwn(cfg, "instantAnimations") };
    cfg.instantAnimations = true;
  }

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


  const lastIcon = new WeakMap();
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
      if (!webProgress?.isTopLevel) return;
      const held = lastIcon.get(browser);
      if (!held) return;
      if (held.host !== hostOf(location)) { lastIcon.delete(browser); return; }
      if (keepIconOn() && !browser.mIconURL) browser.mIconURL = held.icon;
    },
  };

  const SHOWN = ["zen-has-hover", "zen-user-show", "zen-has-empty-tab", "flash-popup", "has-popup-menu", "movingtab", "zen-compact-mode-active"];
  const SHOWN_SELECTOR = SHOWN.map(name => `[${name}]`).join(", ");
  const revealed = toolbox => toolbox.matches(SHOWN_SELECTOR) || document.documentElement.getAttribute("zen-renaming-tab") === "true";
  const sliding = toolbox => !!toolbox?.getAnimations().some(a => a.transitionProperty === "translate" && a.playState === "running");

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
    const padLeft = el(filter, "feOffset", { in: "SourceGraphic", result: "pl" }), padRight = el(filter, "feOffset", { in: "SourceGraphic", result: "pr" });
    const padX = merged("px", ["pl", "pr", "SourceGraphic"]);
    const padTop = el(filter, "feOffset", { in: "px", result: "pt" }), padBottom = el(filter, "feOffset", { in: "px", result: "pb" });
    const padY = merged("p", ["pt", "pb", "px"]);
    const blur = el(filter, "feGaussianBlur", { in: "p", result: "b" });
    const flood = el(filter, "feFlood", { "flood-color": "#fff", result: "f" });
    const shapeBlur = el(filter, "feGaussianBlur", { in: "f", result: "fb" });
    const cut = el(filter, "feComponentTransfer", { in: "fb", result: "m" });
    const cutAlpha = el(cut, "feFuncA", { type: "linear" });
    const inside = el(filter, "feComposite", { in: "b", in2: "m", operator: "in", result: "bm" });
    const outside = el(filter, "feComposite", { in: "SourceGraphic", in2: "m", operator: "out", result: "o" });
    const sum = el(filter, "feComposite", { in: "bm", in2: "o", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0 });
    const wanted = () => S.getBoolPref(PREFIX + "sidebar.blur", false) || S.getBoolPref("zen.theme.acrylic-sidebar", false);
    const alpha = c => {
      if (c === "transparent") return 0;
      const m = c.match(/^rgba\((?:[^,]+,){3}\s*([\d.]+)\)$/) || c.match(/\/\s*([\d.]+)(%?)\s*\)$/);
      return m ? parseFloat(m[1]) / (m[2] === "%" ? 100 : 1) : 1;
    };
    const seeThrough = () => alpha(getComputedStyle(gBrowser.selectedBrowser).backgroundColor) < 1;
    const SHAPES = { round: 1, squircle: 2, bevel: 0, scoop: -1, notch: -Infinity, square: Infinity };
    const CORNERS = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"];
    const cornerDepth = cs => {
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
      const r = panel ? parseFloat(getComputedStyle(panel).backdropFilter.match(/\bblur\(([^)]+)\)/)?.[1]) : NaN;
      if (!wanted() || !(r > 0) || root.getAttribute("zen-compact-mode") !== "true" || !(revealed(toolbox) || moving) || !p?.width || !seeThrough()) {
        releaseFilter();
        return;
      }
      if (appliedFilter && box.style.getPropertyValue("filter") !== appliedFilter) {
        if (box.style.getPropertyValue("filter")) return;
        previousFilter = appliedFilter = null;
      }
      const b = box.getBoundingClientRect(), W = b.width, H = b.height, pad = Math.ceil(3 * r);
      const at = (e, x, y, width, height) => { attr(e, "x", x); attr(e, "y", y); attr(e, "width", Math.max(0, width)); attr(e, "height", Math.max(0, height)); };
      const P = [p.left - b.left, p.top - b.top, p.width, p.height];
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
        appliedFilter = box.style.getPropertyValue("filter");
      }
      if (moving) frame = requestAnimationFrame(update);
    };
    const soon = () => { if (!retired) frame ||= requestAnimationFrame(update); };
    const onSlide = e => { if (e.target === toolbox && e.propertyName === "translate") soon(); };
    const mo = new MutationObserver(soon);
    mo.observe(toolbox, { attributes: true, attributeFilter: SHOWN });
    mo.observe(root, { attributes: true, attributeFilter: ["zen-compact-mode", "zen-renaming-tab"] });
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

  function sidebarBackdrop() {
    const root = document.documentElement, toolbox = document.getElementById("navigator-toolbox");
    const page = document.getElementById("tabbrowser-tabbox");
    let frame = 0, retired = false, waiter = null;
    let pageChanged = true;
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
        if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) settle();
      },
    };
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
  function declared(mod) {
    return fetch(`chrome://sine/content/${mod}/preferences.json`).then(res => res.json());
  }
  let appearanceNames = null, appearanceLoad = null;
  const appearanceDefaults = new Map();
  function appearancePrefs() {
    return appearanceLoad ??= (async () => {
      const names = new Set();
      for (const mod of ["glassflow", "groupflow", "iconflow"]) {
        let rows;
        try { rows = await declared(`zz-${mod}`); } catch { continue; }
        for (const row of rows) {
          const name = row.property;
          if (!/^zz(?:glass|group|icon)\./.test(name || "") ||
              /\.ui\.|\.key\.|\.other\.|icon-rules|collapse-keep-last-used|neutralize-others/.test(name)) continue;
          if (!["checkbox", "dropdown", "string", "text"].includes(row.type)) continue;
          names.add(name);
          appearanceDefaults.set(name, row.defaultValue);
        }
      }
      return appearanceNames = names;
    })();
  }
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
  function savedAppearance(names = appearanceNames, text = Services.prefs.getStringPref(APPEARANCE, "null")) {
    try {
      const saved = JSON.parse(text);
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
  const BEFORE = APPEARANCE + ".before";
  async function keepBefore() {
    Services.prefs.setStringPref(BEFORE, JSON.stringify(await appearanceSnapshot()));
  }
  async function pasteAppearance(text) {
    const names = appearanceNames ?? await appearancePrefs();
    let pasted = null;
    try {
      const data = JSON.parse(text);
      if (data?.values) data.values = Object.fromEntries(Object.entries(data.values).filter(([name]) => names.has(name)));
      pasted = savedAppearance(names, JSON.stringify(data));
    } catch (error) { if (!(error instanceof SyntaxError)) warnOnce("reading the pasted appearance", error); }
    if (!pasted || !Object.keys(pasted.values).length || window[INSTANCE_KEY] !== instance) return false;
    await keepBefore();
    return applyAppearance(pasted);
  }
  async function resetAppearance() {
    const names = appearanceNames ?? await appearancePrefs(), S = Services.prefs;
    await keepBefore();
    if (window[INSTANCE_KEY] !== instance) return false;
    for (const name of names) {
      const value = appearanceDefaults.get(name);
      if (typeof value === "boolean") S.setBoolPref(name, value);
      else if (typeof value === "number") S.setIntPref(name, value);
      else if (typeof value === "string") S.setStringPref(name, value);
      else S.clearUserPref(name);
    }
    return true;
  }
  async function restoreAppearance() {
    return applyAppearance(savedAppearance(appearanceNames ?? await appearancePrefs()));
  }
  function applyAppearance(saved) {
    const S = Services.prefs;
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
      ["appearance-save", "Save", async () => {
        const saved = await appearanceSnapshot();
        if (window[INSTANCE_KEY] === instance) Services.prefs.setStringPref(APPEARANCE, JSON.stringify(saved));
      }],
      ["appearance-restore", "Restore saved", restoreAppearance],
      ["appearance-copy", "Copy", appearanceSnapshot],
      ["appearance-paste", "Paste", async () => {
        if (!await pasteAppearance(await navigator.clipboard.readText()))
          Services.prompt.alert(window, "Paste appearance", "The clipboard does not hold a copied appearance. Nothing was changed.");
      }],
      ["appearance-reset", "Reset Glassflow, Groupflow and Iconflow to defaults…", async () => {
        if (Services.prompt.confirm(window, "Reset to defaults", "Set the look and behaviour settings of Glassflow, Groupflow and Iconflow back to their defaults? Icon rules and shortcuts stay. Tools > Undo last paste or reset brings your settings back.")) await resetAppearance();
      }],
      ["appearance-undo", "Undo last paste or reset", () => applyAppearance(savedAppearance(appearanceNames, Services.prefs.getStringPref(BEFORE, "null")))],
      ["mods-report-copy", "Copy Zen Mods Report", async () => {
        const { collectReport } = ChromeUtils.importESModule("chrome://sine/content/zz-glassflow/zen-mods-report.sys.mjs");
        return collectReport(window);
      }],
    ];
    const menu = document.createXULElement("menu"), list = document.createXULElement("menupopup");
    menu.setAttribute("label", "Appearance"); menu.setAttribute("data-zz-action", "glassflow--appearance");
    menu.appendChild(list); event.target.appendChild(menu); toolItems.add(menu);
    for (const [id, label, action] of actions) {
      if (id === "appearance-restore" && !savedAppearance()) continue;
      if (id === "appearance-undo" && !Services.prefs.getStringPref(BEFORE, "")) continue;
      const item = document.createXULElement("menuitem"); item.setAttribute("label", label); item.setAttribute("data-zz-action", "glassflow--" + id);
      item.addEventListener("command", async () => {
        try {
          if (window[INSTANCE_KEY] !== instance) return;
          const value = await action();
          if (window[INSTANCE_KEY] !== instance) return;
          if (id === "appearance-copy" || id === "mods-report-copy") Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(JSON.stringify(value));
        } catch (error) { console.error("[Glassflow] Tools action failed", error); }
      });
      (id.startsWith("appearance-") ? list : event.target).appendChild(item); toolItems.add(item);
    }
  }

  const MENU_GROUPS = {
    tabContextMenu: [
      { id: "new", head: "context_openANewTab", rest: ["context_duplicateTab", "context_duplicateTabs", "context_reopenInContainer"], label: "Open" },
      { id: "rename", head: "context_zen-edit-tab-title", rest: ["context_zen-edit-tab-icon"], label: "Rename and icon", after: "context_bookmarkTab" },
      { id: "close", head: "context_closeTab", rest: ["context_undoCloseTab", "context_closeDuplicateTabs", "context_closeTabOptions"], label: "Close",
        plain: () => window.TabContextMenu?.contextTab?.multiselected },
    ],
    zenFolderActions: [
      { id: "folder-rename", head: "context_zenFolderRename", rest: ["context_zenFolderChangeIcon"], label: "Rename and icon" },
      { id: "folder-space", rest: ["context_zenChangeFolderSpace", "context_zenFolderToSpace", "context_zenShareFolder"], label: "Space and sharing" },
    ],
  };
  const JOINED = ["context_reloadTab", "context_bookmarkTab"];
  const groupedMenus = new Map();
  function ungroupMenu(popup) {
    groupedMenus.get(popup)?.();
    groupedMenus.delete(popup);
  }
  function groupZenMenu(event) {
    const popup = event.target, groups = MENU_GROUPS[popup.id];
    if (!groups) return;
    ungroupMenu(popup);
    if (!Services.prefs.getBoolPref(PREFIX + "menus.group", true)) return;
    const undo = [];
    const move = (node, parent, before = null) => {
      const mark = document.createComment("");
      node.before(mark);
      parent.insertBefore(node, before);
      undo.push(() => mark.replaceWith(node));
    };
    const hide = node => { const was = node.hidden; node.hidden = true; undo.push(() => { node.hidden = was; }); };
    for (const group of groups) {
      const members = [group.head, ...group.rest].map(id => id && document.getElementById(id))
        .filter(node => node?.parentNode === popup && !node.hidden);
      if (members.length < 2) continue;
      const head = members[0].id === group.head && !group.plain?.() ? members[0] : null;
      const menu = document.createXULElement("menu"), list = document.createXULElement("menupopup");
      menu.setAttribute("data-zz-action", "glassflow--group-" + group.id);
      menu.appendChild(list);
      const anchor = group.after && document.getElementById(group.after);
      popup.insertBefore(menu, anchor?.parentNode === popup ? anchor.nextSibling : members[0]);
      undo.push(() => menu.remove());
      for (const node of members) move(node, list);
      if (!head) { menu.setAttribute("label", group.label); continue; }
      const name = () => menu.setAttribute("label", head.getAttribute("label") || group.label);
      const labels = new MutationObserver(name);
      labels.observe(head, { attributes: true, attributeFilter: ["label"] });
      undo.push(() => labels.disconnect());
      name();
      document.l10n.translateElements([head]).catch(() => {});
      menu.setAttribute("data-zz-split", "true");
      head.style.fontWeight = "600";
      undo.push(() => head.style.removeProperty("font-weight"));
      menu.addEventListener("click", click => {
        if (click.target === menu && click.button === 0 && !head.disabled) popup.activateItem(head);
      });
    }
    if (!undo.length) return;
    let line = true;
    for (const node of popup.children) {
      if (node.hidden || node.hasAttribute("data-zz-order")) continue;
      if (node.localName !== "menuseparator") { line = false; continue; }
      let next = node.nextElementSibling;
      while (next?.hidden) next = next.nextElementSibling;
      if (line || JOINED.includes(next?.id)) hide(node);
      else line = true;
    }
    groupedMenus.set(popup, () => { for (let i = undo.length - 1; i >= 0; i--) undo[i](); });
  }
  const groupedMenuHidden = event => { if (groupedMenus.has(event.target)) ungroupMenu(event.target); };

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
      for (const { image, kind, x, y } of writes) {
        const factor = kind === "workspace" ? 2 : 1;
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
    let folderIcon = null;
    function folderPress(event) {
      const header = event.target.closest?.(".tab-group-label-container");
      const icon = header?.querySelector(":scope > :is(.zzgf-icon, .tab-group-folder-icon)");
      if (!icon?.closest("#navigator-toolbox, .zen-library-space-tabs") ||
          event.target.closest("button, input, [editing], .zzgf-control, .zzgf-close, .tab-close-button, .tab-reset-button")) return false;
      folderIcon?.animation?.cancel();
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

  function tabLoading() {
    const { STATE_START, STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener;
    const loads = new Map();
    let timer = 0;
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
    window.addEventListener("popupshowing", groupZenMenu);
    window.addEventListener("popuphidden", groupedMenuHidden);
    syncInstantUI();
    try { syncSubmenuDelay(); } catch (e) { console.error("[Glassflow] submenu delay failed:", e); }
    Services.prefs.addObserver(PREFIX + "menus.", delayObserver);
    Services.prefs.addObserver(PREFIX, prefVarObserver);
    try { Services.ww.registerNotification(zenWindowWatcher); for (const win of openZenWindows()) dressZenWindow(win); } catch (error) { warnOnce("styling other Zen windows", error); }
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
    let retired = false;
    const cleanup = () => {
      if (retired) return;
      retired = true;
      stopMotion();
      stopLoading();
      stopAlignment();
      window.removeEventListener("popupshowing", toolsMenu);
      window.removeEventListener("popupshowing", groupZenMenu);
      window.removeEventListener("popuphidden", groupedMenuHidden);
      for (const popup of [...groupedMenus.keys()]) ungroupMenu(popup);
      for (const item of toolItems) item.remove(); toolItems.clear();
      window.removeEventListener("unload", cleanup);
      try { Services.prefs.removeObserver(PREFIX, prefVarObserver); } catch {}
      try { Services.prefs.removeObserver(PREFIX + "menus.", delayObserver); } catch {}
      try { Services.ww.unregisterNotification(zenWindowWatcher); } catch {}
      for (const branch of OTHER_WATCH) try { Services.prefs.removeObserver(branch, otherModsObserver); } catch {}
      restoreInstantUI();
      try { gBrowser.removeTabsProgressListener(iconKeeper); } catch {}
      stopBackdrop();
      try { pageBlur?.destroy(); } catch {}
      pageBlur = null;
    };
    window.addEventListener("unload", cleanup, { once: true });
    try {
      window.addUnloadListener?.(() => {
        cleanup();
        if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-glassflow") === "release") {
          try { syncOtherMods(true); } catch (error) { warnOnce("restoring other mods' settings", error); }
          try { syncSubmenuDelay(true); } catch (error) { warnOnce("restoring the submenu delay", error); }
          const style = document.documentElement.style;
          for (const name of [...style].filter(n => n.startsWith("--zzglass-"))) style.removeProperty(name);
        }
      });
    } catch (error) { warnOnce("registering the unload handler", error); }
    instance.retire = cleanup;
  }

  const OTHER_MODS = {
    arc: [
      ["arc-macos-style-buttons", false, "zzglass.buttons.enabled"],
      ["arc-grayscale-unloaded-tabs", false, "zzglass.pending.enabled"],
      ["arc-folder-bg", false, "zzgroup.enabled"],
      ["arc.tab-groups-disable", 1, "zzgroup.enabled"],
    ],
    "arc-glass": [
      ["arc-compact-sidebar-bg", "transparent", "zzglass.sidebar.enabled"],
      ["arc-menu-opacity", false, "zzglass.overlays.enabled"],
    ],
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
  const OTHER_SAVED = "zzglass-saved.other-mods";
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
    try { before = S.getStringPref(OTHER_SAVED, "{}"); saved = JSON.parse(before) || {}; } catch (error) { warnOnce("reading the saved settings of other mods", error); }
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
    const listed = new Set(Object.values(OTHER_MODS).flat().map(([name]) => name));
    for (const [name, was] of Object.entries(saved)) {
      if (listed.has(name)) continue;
      try { if (get(name) === was.applied) was.had ? set(name, was.v) : S.clearUserPref(name); } catch (error) { warnOnce("restoring a setting of another mod", error); }
      delete saved[name];
    }
    const after = JSON.stringify(saved);
    if (after !== before) try { S.setStringPref(OTHER_SAVED, after); } catch {}
  }
  const OTHER_WATCH = [PREFIX + "other.", ...new Set(Object.values(OTHER_MODS).flat().map(([, , when]) => when))];
  const otherModsObserver = { observe: () => syncOtherMods() };

  const DELAY = "ui.submenuDelay", DELAY_SAVED = "zzglass-saved.submenu-delay";
  function syncSubmenuDelay(release = false) {
    const S = Services.prefs;
    let was = null;
    try { was = JSON.parse(S.getStringPref(DELAY_SAVED, "null")); } catch (error) { warnOnce("reading the saved submenu delay", error); }
    const want = release ? 0 : S.getIntPref(PREFIX + "menus.submenu-delay", 200);
    const now = S.prefHasUserValue(DELAY) ? S.getIntPref(DELAY, 0) : null;
    if (want > 0) {
      if (was && now !== was.applied && want === was.applied) return;
      S.setStringPref(DELAY_SAVED, JSON.stringify({ v: was ? was.v : now, applied: want }));
      if (now !== want) S.setIntPref(DELAY, want);
    } else if (was) {
      if (now === was.applied) was.v === null ? S.clearUserPref(DELAY) : S.setIntPref(DELAY, was.v);
      S.clearUserPref(DELAY_SAVED);
    }
  }
  const delayObserver = { observe: () => syncSubmenuDelay() };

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
        if (S.getPrefType(name) !== S.PREF_INVALID) continue;
        if (typeof value === "boolean") S.setBoolPref(name, value);
        else if (typeof value === "number") S.setIntPref(name, value);
        else if (typeof value === "string") S.setStringPref(name, value);
        else continue;
        wrote++;
      } catch {}
    }
    return wrote > 0;
  }

  try { injectPrefVars(); } catch (error) { warnOnce("writing the settings", error); }
  seedDefaults().then((wrote) => { if (wrote) injectPrefVars(); }).catch(error => warnOnce("writing default settings", error));


  let started = false;
  let obs = null;

  const stopWaiting = () => {
    if (obs) {
      try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
      obs = null;
    }
  };

  const startOnce = () => {
    if (started || window[INSTANCE_KEY] !== instance) return;
    started = true;
    stopWaiting();
    try { start(); } catch (e) {
      console.error("[Glassflow] failed to start:", e);
    }
  };

  const windowReady = () => {
    try { return !!(window.gBrowserInit ?? gBrowserInit)?.delayedStartupFinished; }
    catch { return false; }
  };

  instance.retire = stopWaiting;

  if (windowReady()) {
    startOnce();
  } else {
    obs = (subject, topic) => {
      if (topic === "browser-delayed-startup-finished" && subject === window) startOnce();
    };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
    window.addEventListener("unload", stopWaiting, { once: true });
  }
})();
