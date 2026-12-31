// ==UserScript==
// @name           Tab Unloader
// @description    Time-based tab unloading with explicit exclusions.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Tab Unloader] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzunloadInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch {}
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzunload.";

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

  function num(key, dflt) { return prefNum(P + key, dflt); }
  const SPAN_UNITS = { s: 1, m: 60, h: 3600, d: 86400 };
  function span(key, dflt) {
    let text = "";
    try { text = Services.prefs.getStringPref(P + key, ""); } catch {}
    const m = /^\s*(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)?\s*$/i.exec(text);
    return m ? Number(m[1]) * SPAN_UNITS[(m[2] || "s")[0].toLowerCase()] : num(key, dflt);
  }
  const bool = (k, d) => { try { return Services.prefs.getBoolPref(P + k, d); } catch { return d; } };
  const str  = (k, d) => { try { return Services.prefs.getStringPref(P + k, d); } catch { return d; } };

  let timer = null;
  let kick  = null;
  let log = [];
  let sweeping = false, retired = false;

  function note(msg) {
    log.push(`${new Date().toLocaleTimeString()}  ${msg}`);
    if (log.length > 300) log.shift();
    if (bool("debug", false)) console.log("[TabUnloader]", msg);
  }

  const sessionStore = () => typeof SessionStore === "undefined" ? null : SessionStore;

  function meaningful(v) {
    if (typeof v === "string") return v.trim() !== "";
    if (Array.isArray(v)) return v.some(meaningful);
    if (v && typeof v === "object") {
      if ("selectedIndex" in v) return false;
      return Object.values(v).some(meaningful);
    }
    return false;
  }

  function hasFields(fd) {
    if (!fd || typeof fd !== "object") return false;
    if (meaningful(fd.innerHTML)) return true;
    if (Object.values(fd.id || {}).some(meaningful)) return true;
    if (Object.values(fd.xpath || {}).some(meaningful)) return true;
    return Array.isArray(fd.children) && fd.children.some(hasFields);
  }

  function hasFormData(tab) {
    const ss = sessionStore();
    if (!ss) return true;
    try {
      return hasFields(JSON.parse(ss.getTabState(tab))?.formdata);
    } catch {
      return true;
    }
  }

  const lists = {};
  function urlMatches(tab, prefKey) {
    const list = lists[prefKey] ??= str(prefKey, "").split(",").map(s => s.trim()).filter(Boolean);
    if (!list.length) return false;
    let url = "";
    try { url = tab.linkedBrowser?.currentURI?.spec ?? ""; } catch { return false; }
    return list.some(f => url.includes(f));
  }
  const formExempt = (tab) => urlMatches(tab, "forms-ignore-urls");
  const urlExcluded = (tab) => urlMatches(tab, "exclude-urls");

  const anchors = new Map();

  const workspaceOf = (tab) =>
    tab?.getAttribute?.("zen-workspace-id") ||
    tab?.closest?.("zen-workspace")?.id || null;

  function onTabSelect(event) {
    const tab = event.target;
    const ws = workspaceOf(tab);
    if (ws) anchors.set(ws, tab);
  }

  function onTabClose(event) {
    const tab = event.target;
    for (const [ws, held] of anchors) {
      if (held === tab) anchors.delete(ws);
    }
  }

  function isWorkspaceAnchor(tab) {
    const ws = workspaceOf(tab);
    if (!ws) return false;
    const held = anchors.get(ws);
    if (held && !held.isConnected) { anchors.delete(ws); return false; }
    return held === tab;
  }

  function workspaceKeepsAnother(tab, cfg) {
    const ws = workspaceOf(tab);
    return allTabs().some(t => t !== tab && workspaceOf(t) === ws && !t.hasAttribute("pending") &&
      ((cfg.audio && t.hasAttribute("soundplaying")) || (cfg.pip && t.hasAttribute("pictureinpicture")) ||
       (cfg.sharing && t.hasAttribute("sharing"))));
  }

  function sweepConfig() {
    return {
      idleSec: Math.max(5, span("idle-seconds", 1800)),
      anchor: bool("exclude-workspace-anchor", true),
      audio: bool("exclude-audio", true),
      attention: bool("exclude-attention", true),
      sharing: bool("exclude-sharing", true),
      pip: bool("exclude-pip", true),
      essentials: bool("exclude-essentials", true),
      pinned: bool("exclude-pinned", true),
      glance: bool("exclude-glance", true),
      split: bool("exclude-split", true),
      forms: bool("exclude-forms", true),
    };
  }

  function whyKeep(tab, now, cfg = sweepConfig()) {
    if (!tab || !tab.isConnected) return "gone";
    if (tab.closing) return "closing";
    if (tab.selected) return "active tab";
    if (tab.undiscardable || tab.linkedBrowser?.zenModeActive) return "browser-protected tab";
    if (tab.hasAttribute("pending")) return "already unloaded";
    if (!tab.linkedBrowser) return "no browser";
    if (tab.hasAttribute("zen-empty-tab")) return "empty tab";

    const idleFor = (now - (tab.lastAccessed || now)) / 1000;
    if (idleFor < cfg.idleSec) return `idle ${Math.round(idleFor)}s of ${cfg.idleSec}s`;

    if (cfg.anchor && isWorkspaceAnchor(tab) && !workspaceKeepsAnother(tab, cfg)) return "last tab in its workspace";
    if (cfg.audio && tab.hasAttribute("soundplaying")) return "playing audio";
    if (cfg.attention && tab.hasAttribute("attention")) return "wants attention";
    if (cfg.sharing && tab.hasAttribute("sharing")) return "sharing camera/mic/screen";
    if (cfg.pip && tab.hasAttribute("pictureinpicture")) return "picture-in-picture";
    if (cfg.essentials && tab.getAttribute("zen-essential") === "true") return "essential";
    if (cfg.pinned && tab.pinned) return "pinned";
    if (cfg.glance && (tab.hasAttribute("zen-glance-tab") || tab.hasAttribute("glance-id"))) return "glance";
    if (cfg.split && (tab.hasAttribute("split-view") ||
        tab.group?.hasAttribute("split-view-group"))) return "split view";
    if (urlExcluded(tab)) return "url excluded";
    if (cfg.forms && !formExempt(tab) && hasFormData(tab))
      return "unsubmitted form data";

    return null;
  }

  function allTabs() {
    return [...document.querySelectorAll(".tabbrowser-tab:not(zen-library *)")];
  }
  const loadedCount = (tabs = allTabs()) => tabs.filter(t => !t.hasAttribute("pending") && !t.closing).length;

  const MAX_DEFER_MS = 10000;
  let deferredSince = 0, deferredTimer = null;
  const swiping = () => !!document.getElementById?.("tabbrowser-arrowscrollbox")?.hasAttribute("swipe-gesture");
  const sliding = () => !!document.getElementById?.("navigator-toolbox")?.hasAttribute("animating-background") || swiping();

  async function sweep(scope = null) {
    const manual = !!scope;
    if (sweeping || retired || (!manual && !bool("enabled", false))) return;
    if (!manual && sliding()) {
      if (!deferredSince) deferredSince = Date.now();
      const waited = Date.now() - deferredSince;
      if (waited < MAX_DEFER_MS) {
        note("sweep deferred: workspace animation in progress");
        deferredTimer ??= setTimeout(() => { deferredTimer = null; sweep(); }, MAX_DEFER_MS - waited);
        return;
      }
      note(`animation marker stuck for ${Math.round(waited / 1000)}s; sweeping anyway`);
    }
    clearTimeout(deferredTimer); deferredTimer = null; deferredSince = 0;
    const now = Date.now();
    const tabs = allTabs();

    const cap = manual ? 0 : num("max-per-sweep", 5);
    let budget = cap > 0 ? cap : tabs.length;

    const floor = num("keep-loaded", 0);
    if (floor > 0) budget = Math.min(budget, Math.max(0, loadedCount(tabs) - floor));
    if (budget <= 0) { note(`sweep: budget 0 (floor ${floor}); nothing to do`); return; }

    const cfg = sweepConfig();
    if (manual) cfg.idleSec = 0;
    const byAge = tabs
      .filter(t => t && (!scope || scope.contains(t)) && !t.selected && !t.closing && !t.hasAttribute("pending") &&
        (now - (t.lastAccessed || now)) / 1000 >= cfg.idleSec)
      .sort((a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0));

    let done = 0, examined = 0;
    sweeping = true;
    try {
      for (const tab of byAge) {
        if (done >= budget) break;
        examined++;
        if (whyKeep(tab, now, cfg) !== null) continue;
        try {
          await gBrowser.prepareDiscardBrowser(tab);
          if (retired || (!manual && !bool("enabled", false))) break;
          const latest = sweepConfig();
          if (manual) latest.idleSec = 0;
          if ((scope && (!scope.isConnected || !scope.contains(tab))) || whyKeep(tab, Date.now(), latest) !== null) continue;
          const currentFloor = num("keep-loaded", 0);
          if (currentFloor > 0 && loadedCount() <= currentFloor) break;
          if (gBrowser.discardBrowser(tab)) { done++; note(`unloaded: ${tab.label}`); }
        }
        catch (e) { note(`failed on ${tab.label}: ${e}`); }
      }

      if (done >= budget && examined < byAge.length) {
        note(`throttled at ${budget} (cap ${cap || "none"}, floor ${floor || "none"}) ` +
          `-- raise 'Unload at most' to go faster`);
      }
      note(`sweep: unloaded ${done}, examined ${examined} of ${byAge.length} candidates, ` +
        `${tabs.length} tabs total`);
    } finally { sweeping = false; }
    return done;
  }

  const FIRST_SWEEP_MS = 15000;
  function reschedule(firstDelay = 500) {
    clearTimeout(deferredTimer); deferredTimer = null; deferredSince = 0;
    if (timer) { clearInterval(timer); timer = null; }
    if (kick) { clearTimeout(kick); kick = null; }
    if (!bool("enabled", false)) { note("disabled"); return; }
    const every = Math.max(2, span("check-seconds", 60));
    timer = setInterval(sweep, every * 1000);
    note(`running every ${every}s, idle threshold ${Math.max(5, span("idle-seconds", 1800))}s, ` +
      `cap ${num("max-per-sweep", 5)}/sweep, floor ${num("keep-loaded", 0)}`);
    kick = setTimeout(() => { kick = null; sweep(); }, Math.max(0, firstDelay));
  }

  const ARC = [["arc-tab-auto-unload", "0"], ["arc-tab-auto-unload-pinned", false],
               ["arc-tab-auto-clean", "0"], ["arc-tab-auto-clean-pinned", false]];
  const ARC_SAVED = "zzunload-saved.arc";
  function syncArc(release = false) {
    if (!release && Services.wm.getMostRecentWindow("navigator:browser") !== window) return;
    const S = Services.prefs, on = !release && bool("enabled", false) && bool("other.arc", true);
    const get = name => {
      const t = S.getPrefType(name);
      return t === S.PREF_BOOL ? S.getBoolPref(name) : t === S.PREF_STRING ? S.getStringPref(name) : undefined;
    };
    const set = (name, v) => typeof v === "boolean" ? S.setBoolPref(name, v) : S.setStringPref(name, v);
    let saved = {};
    try { saved = JSON.parse(S.getStringPref(ARC_SAVED, "{}")) || {}; } catch (error) { warnOnce("reading the saved Arc settings", error); }
    for (const [name, value] of ARC) {
      const now = get(name), was = saved[name];
      try {
        if (on) {
          if (was || now === undefined || now === value) continue;
          saved[name] = { had: S.prefHasUserValue(name), v: now, applied: value };
          set(name, value);
        } else if (was) {
          if (now === was.applied) was.had ? set(name, was.v) : S.clearUserPref(name);
          delete saved[name];
        }
      } catch (e) { note(`arc ${name}: ${e}`); }
    }
    try { S.setStringPref(ARC_SAVED, JSON.stringify(saved)); } catch {}
  }

  const observer = {
    observe(_s, _t, data) {
      delete lists[data.slice(P.length)];
      if (data === P + "enabled" || data === P + "check-seconds") reschedule();
      if (data === P + "enabled" || data === P + "other.arc") syncArc();
      if (data.startsWith(P + "key.")) bindKeys();
      updateFolderMenu();
    },
  };

  const liveFolder = group => !retired && !!group?.isConnected && group.matches?.("tab-group:not([split-view-group]), zen-folder") && !group.closest("zen-library, [zen-library-copy]");
  function canUnloadFolder(group) {
    const floor = num("keep-loaded", 0);
    if (!liveFolder(group) || sweeping || (floor > 0 && loadedCount() <= floor)) return false;
    const cfg = sweepConfig(); cfg.idleSec = 0;
    return [...group.tabs].some(tab => whyKeep(tab, Date.now(), cfg) === null);
  }
  const folderItems = new Set();
  const FOLDER_EVENTS = ["TabClose", "TabSelect", "TabAttrModified", "TabBrowserDiscarded"];
  let folderPopup = null;
  function watchFolderMenu(popup) {
    const method = popup ? "addEventListener" : "removeEventListener";
    for (const type of FOLDER_EVENTS) window[method](type, updateFolderMenu, true);
    folderPopup?.removeEventListener("popuphidden", folderMenuHidden);
    popup?.addEventListener("popuphidden", folderMenuHidden);
    folderPopup = popup;
  }
  const folderMenuHidden = event => { if (event.target === folderPopup) watchFolderMenu(null); };
  function updateFolderMenu() {
    for (const item of folderItems) {
      if (!item.isConnected || item.zzunloadEligible()) continue;
      const popup = item.closest("menupopup, panel"), focused = document.activeElement === item;
      item.remove(); folderItems.delete(item);
      if (focused) ([...popup.querySelectorAll("menuitem, toolbarbutton")].find(n => !n.hidden && !n.disabled) || popup.anchorNode)?.focus();
    }
  }
  function folderMenu(event) {
    const popup = event.target, panel = popup.matches?.(".tab-group-editor-panel");
    if (!panel && popup.id !== "zenFolderActions") return;
    for (const node of folderItems) node.remove(); folderItems.clear(); watchFolderMenu(null);
    if (!panel) separateItems(popup);
    const group = panel ? gBrowser.tabGroupMenu.activeGroup : popup.triggerNode?.closest?.("zen-folder, tab-group");
    if (!liveFolder(group)) return;
    const parent = panel ? popup.querySelector(".tab-group-edit-actions") : popup;
    if (!parent) return;
    const add = (order, id, label, eligible, action) => {
      if (!eligible()) return;
      const item = document.createXULElement(panel ? "toolbarbutton" : "menuitem");
      item.zzunloadEligible = eligible;
      item.setAttribute("data-zz-action", "tab-unloader--" + id);
      item.setAttribute("label", label); if (panel) item.setAttribute("class", "subviewbutton");
      item.addEventListener("command", () => { if (eligible()) action(); });
      if (panel) parent.appendChild(item); else placeItem(parent, item, order);
      folderItems.add(item);
    };
    const n = window.Groupflow?.folderStatus?.(group);
    if (n) add(105, "folder-status", `${n.loaded}/${n.total} loaded · ${n.playing} playing`, () => liveFolder(group), () => {
      const current = window.Groupflow?.folderStatus?.(group);
      if (current) Services.prompt.alert(window, "Folder status", `${current.loaded}/${current.total} loaded · ${current.playing} playing`);
    });
    add(207, "unload-folder", "Unload eligible tabs in folder", () => canUnloadFolder(group), () => sweep(group));
    if (!panel && folderItems.size) {
      for (const order of [100, 200]) {
        const line = document.createXULElement("menuseparator");
        line.zzunloadEligible = () => liveFolder(group);
        placeItem(parent, line, order); folderItems.add(line);
      }
      separateItems(parent);
    }
    if (folderItems.size) watchFolderMenu(popup);
  }
  function placeItem(menu, node, order) {
    node.setAttribute("data-zz-order", order);
    menu.insertBefore(node, [...menu.children].find(n => n !== node && Number(n.getAttribute("data-zz-order")) > order) || null);
    return node;
  }
  function separateItems(menu) {
    const seen = new Set();
    for (const node of menu.children) if (node.localName === "menuseparator" && node.hasAttribute("data-zz-order")) {
      const order = node.getAttribute("data-zz-order"); node.hidden = seen.has(order); seen.add(order);
    }
  }
  const KEEP = "zzunload-keep";
  let keepItem = null;
  const menuTabs = () => {
    const tab = window.TabContextMenu?.contextTab;
    if (!tab) return [];
    return tab.multiselected ? gBrowser.selectedTabs : [tab];
  };
  const kept = tab => tab.hasAttribute(KEEP) && tab.undiscardable;
  let siteItem = null;
  const siteEntry = tab => {
    try {
      const uri = tab.linkedBrowser.currentURI;
      return /^https?$/.test(uri.scheme) ? `//${uri.hostPort}/` : null;
    } catch { return null; }
  };
  const excludeList = () => str("exclude-urls", "").split(",").map(s => s.trim()).filter(Boolean);
  function siteState(tabs) {
    const entries = [...new Set(tabs.map(siteEntry).filter(Boolean))], list = excludeList();
    const own = entries.filter(e => list.includes(e));
    const typed = tabs.filter(t => siteEntry(t)).filter(t => {
      const url = t.linkedBrowser.currentURI.spec;
      return list.some(f => f !== siteEntry(t) && url.includes(f));
    });
    return { entries, list, on: !!entries.length && own.length === entries.length,
      typed: !own.length && !!entries.length && typed.length === tabs.filter(t => siteEntry(t)).length };
  }
  function siteMenu(tabs) {
    if (!siteItem) return;
    const { entries, on, typed } = siteState(tabs);
    siteItem.hidden = !entries.length;
    if (!entries.length) return;
    const name = entries.length === 1 ? entries[0].slice(2, -1) : `these ${entries.length} sites`;
    siteItem.setAttribute("label", `Never unload ${name}` + (typed ? " (set in settings)" : ""));
    siteItem.setAttribute("checked", String(on || typed));
    siteItem.disabled = typed;
  }
  function toggleSite() {
    const { entries, list, on } = siteState(menuTabs().filter(t => !t.closing));
    if (!entries.length) return;
    const next = on ? list.filter(e => !entries.includes(e)) : [...list, ...entries.filter(e => !list.includes(e))];
    Services.prefs.setStringPref(P + "exclude-urls", next.join(", "));
    note(`${on ? "no longer excluding" : "never unloading"}: ${entries.join(", ")}`);
  }
  let keepLine = null;
  function placeKeepItems(menu) {
    placeItem(menu, keepLine, 100); placeItem(menu, keepItem, 110); placeItem(menu, siteItem, 120);
  }
  function keepMenu(event) {
    if (event.target.id !== "tabContextMenu" || !keepItem) return;
    const tabs = menuTabs().filter(t => !t.closing);
    placeKeepItems(event.target);
    keepLine.hidden = keepItem.hidden = !tabs.length;
    siteMenu(tabs);
    separateItems(event.target);
    if (!tabs.length) return;
    const on = tabs.every(kept), some = !on && tabs.some(kept);
    keepItem.setAttribute("checked", String(on));
    keepItem.setAttribute("label", some ? "Keep loaded (some tabs)" : "Keep loaded");
    keepItem.disabled = tabs.every(t => t.undiscardable && !t.hasAttribute(KEEP));
  }
  function toggleKeep(chosen = menuTabs()) {
    const tabs = chosen.filter(t => !t.closing && !(t.undiscardable && !t.hasAttribute(KEEP)));
    const on = !tabs.every(kept);
    for (const tab of tabs) {
      tab.toggleAttribute(KEEP, on);
      tab.undiscardable = on;
      note(`${on ? "keeping" : "no longer keeping"} loaded: ${tab.label}`);
    }
  }
  function addKeepItem() {
    const menu = document.getElementById("tabContextMenu");
    if (!menu || keepItem) return;
    keepItem = document.createXULElement("menuitem");
    keepItem.id = "zzunload-keep-loaded";
    keepItem.setAttribute("type", "checkbox");
    keepItem.setAttribute("label", "Keep loaded");
    keepItem.setAttribute("data-zz-action", "tab-unloader--keep-loaded");
    keepItem.addEventListener("command", () => toggleKeep());
    keepLine = document.createXULElement("menuseparator");
    siteItem = document.createXULElement("menuitem");
    siteItem.id = "zzunload-never-site";
    siteItem.setAttribute("type", "checkbox");
    siteItem.setAttribute("data-zz-action", "tab-unloader--never-site");
    siteItem.addEventListener("command", toggleSite);
    placeKeepItems(menu);
    menu.addEventListener("popupshowing", keepMenu);
  }
  function removeKeepItem(release) {
    document.getElementById("tabContextMenu")?.removeEventListener("popupshowing", keepMenu);
    keepItem?.remove(); keepItem = null;
    siteItem?.remove(); siteItem = null;
    keepLine?.remove(); keepLine = null;
    if (!release) return;
    for (const tab of allTabs()) if (tab.hasAttribute(KEEP)) { tab.removeAttribute(KEEP); tab.undiscardable = false; }
  }

  const SHORTCUTS = [
    ["unload-now", () => sweep(document.documentElement)],
    ["unload-folder", () => { const group = gBrowser.selectedTab.group; if (group && canUnloadFolder(group)) sweep(group); }],
    ["keep-loaded", () => toggleKeep([gBrowser.selectedTab])],
  ];
  const MODIFIERS = { ctrl: "control", control: "control", alt: "alt", shift: "shift", meta: "meta", cmd: "meta", accel: "accel" };
  function binding(text) {
    const parts = text.split("+").map(s => s.trim()).filter(Boolean);
    const key = parts.pop() ?? "", held = parts.map(p => MODIFIERS[p.toLowerCase()]);
    const fkey = /^f([1-9]|1\d|2[0-4])$/i.test(key);
    if (held.includes(undefined) || !(fkey || key.length === 1) || (!fkey && !held.some(m => m !== "shift"))) return null;
    return { modifiers: held.join(","), ...(fkey ? { keycode: "VK_" + key.toUpperCase() } : { key: key.toUpperCase() }) };
  }
  let keyset = null;
  function bindKeys() {
    keyset?.remove();
    keyset = document.createXULElement("keyset");
    for (const [id, action] of SHORTCUTS) {
      const bound = binding(str("key." + id, ""));
      if (!bound) continue;
      const key = document.createXULElement("key");
      key.id = "zzunload-key-" + id;
      for (const [name, value] of Object.entries(bound)) key.setAttribute(name, value);
      key.addEventListener("command", () => { if (!retired) action(); });
      keyset.append(key);
    }
    if (keyset.childElementCount) document.documentElement.append(keyset);
  }

  function start() {
    window.addEventListener("popupshowing", folderMenu);
    try { bindKeys(); } catch (e) { note(`shortcuts failed: ${e}`); }
    try { addKeepItem(); } catch (e) { note(`keep-loaded menu failed: ${e}`); }
    Services.prefs.addObserver(P, observer);
    try { syncArc(); } catch (e) { note(`arc sync failed: ${e}`); }
    try { if (gBrowser.selectedTab) onTabSelect({ target: gBrowser.selectedTab }); } catch {}
    gBrowser.tabContainer.addEventListener("TabSelect", onTabSelect);
    gBrowser.tabContainer.addEventListener("TabClose", onTabClose);
    reschedule(FIRST_SWEEP_MS);

    window.TabUnloader = {
      sweepNow: () => sweep(),
      unloadFolder: group => canUnloadFolder(group) ? sweep(group) : Promise.resolve(0),
      status() {
        const now = Date.now();
        const cfg = sweepConfig();
        return allTabs().map(t => ({
          title: t.label,
          idleSec: Math.round((now - (t.lastAccessed || now)) / 1000),
          verdict: whyKeep(t, now, cfg) ?? "ELIGIBLE",
        }));
      },
      anchors: () => Object.fromEntries(
        [...anchors].map(([ws, t]) => [ws, t?.label ?? "(gone)"])),
      settings: () => ({
        enabled: bool("enabled", false),
        idleSeconds: span("idle-seconds", 1800),
        checkSeconds: span("check-seconds", 60),
        maxPerSweep: num("max-per-sweep", 5),
        keepLoaded: num("keep-loaded", 0),
        sessionStore: !!sessionStore(),
        running: !!timer,
      }),
      log: () => log.slice(),
    };
    note("loaded");

    const cleanup = () => {
      if (retired) return;
      retired = true;
      clearTimeout(deferredTimer); deferredTimer = null;
      window.removeEventListener("popupshowing", folderMenu);
      keyset?.remove(); keyset = null;
      try { removeKeepItem(false); } catch {}
      watchFolderMenu(null);
      for (const item of folderItems) item.remove(); folderItems.clear();
      window.removeEventListener("unload", cleanup);
      try { delete window.TabUnloader; } catch {}
      try { Services.prefs.removeObserver(P, observer); } catch {}
      try { gBrowser.tabContainer.removeEventListener("TabSelect", onTabSelect); } catch {}
      try { gBrowser.tabContainer.removeEventListener("TabClose", onTabClose); } catch {}
      try { clearInterval(timer); timer = null; } catch {}
      try { clearTimeout(kick); kick = null; } catch {}
    };
    window.addEventListener("unload", cleanup, { once: true });
    try { window.addUnloadListener?.(() => { cleanup(); if (!window.__zzSineWindowClosing && window.__zzSineUnloadReasons?.get("zz-tab-unloader") === "release") { try { syncArc(true); } catch {} try { removeKeepItem(true); } catch {} } }); } catch {}
    instance.retire = cleanup;
  }


  const MOD_ID = "zz-tab-unloader";
  async function seedDefaults() {
    let declared;
    try {
      const res = await fetch(`chrome://sine/content/${MOD_ID}/preferences.json`);
      const json = await res.json();
      declared = Array.isArray(json) ? json : (json.preferences ?? []);
    } catch { return false; }

    const S = Services.prefs;
    for (const pref of declared) {
      const name = pref?.property;
      const value = pref?.defaultValue;
      if (!name || !name.startsWith(P) || value === undefined || value === null) continue;
      try {
        if (S.getPrefType(name) !== S.PREF_INVALID) continue;
        if (typeof value === "boolean") S.setBoolPref(name, value);
        else if (typeof value === "number") S.setIntPref(name, value);
        else if (typeof value === "string") S.setStringPref(name, value);
      } catch {}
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

  seedDefaults().catch(() => {});

  const startOnce = () => {
    if (started || window[INSTANCE_KEY] !== instance) return;
    started = true;
    stopWaiting();
    try { start(); } catch (e) {
      console.error("[TabUnloader] failed to start:", e);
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

    const deadline = Date.now() + 60000;
    waitTimer = setInterval(() => {
      if (windowReady()) startOnce();
      else if (Date.now() > deadline) stopWaiting();
    }, 500);
  }
})();
