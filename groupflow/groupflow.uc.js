// ==UserScript==
// @name           Groupflow
// @description    Persists nested groups, supplies native group controls, and folds subgroups at startup.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Groupflow] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzgroupInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch (error) { warnOnce("retiring the old copy", error); }
  const instance = {
    generation: (previous?.generation | 0) + 1,
    startupFolded: previous?.startupFolded ?? !!previous,
    retire: () => {},
  };
  window[INSTANCE_KEY] = instance;

  const PREFIX = "zzgroup.";
  const bool = (k, d) => { try { return Services.prefs.getBoolPref(PREFIX + k, d); } catch { return d; } };
  const str  = (k, d) => { try { return Services.prefs.getStringPref(PREFIX + k, d); } catch { return d; } };
  const num  = (k, d) => { try { return Services.prefs.getIntPref(PREFIX + k, d); } catch { return d; } };
  const HTML = "http://www.w3.org/1999/xhtml";
  function injectPrefVars() {
    let names = [];
    try { names = Services.prefs.getBranch(PREFIX).getChildList(""); } catch { return; }
    const root = document.documentElement;
    for (const leaf of names) {
      const full = PREFIX + leaf;
      const value = readPrefValue(full);
      if (value === null) continue;
      try { root.style.setProperty("--" + full.replace(/\./g, "-"), value); } catch {}
    }
  }

  function readPrefValue(full) {
    const P = Services.prefs;
    try {
      if (P.getPrefType(full) !== P.PREF_STRING) return null;
      const v = P.getStringPref(full);
      return v === "" ? null : v;
    } catch { return null; }
  }


  const prefVarObserver = {
    observe(_s, _t, data) {
      if (!data || !data.startsWith(PREFIX)) return;
      if (data === PREFIX + "icon-rules") iconRules = null;
      if (["favicons", "icon-rules", "section-icons", "icon-shape", "color-source", "subfolder.include-folders"].some(k => data === PREFIX + k)) schedule();
      if (data === PREFIX + "hover-count") countsDirty = true;
      if (["folder-height", "folder-rows", "parent-folder-rows", "connector-scroll", "hover-count", "scroll-glow", "glow-follows"].some(k => data === PREFIX + k)) fitSoon();
      const name = "--" + data.replace(/\./g, "-");
      const value = readPrefValue(data);
      try {
        if (value === null) document.documentElement.style.removeProperty(name);
        else document.documentElement.style.setProperty(name, value);
      } catch {}
    },
  };


  function hostOf(tab) {
    try {
      const uri = tab.linkedBrowser?.currentURI;
      if (uri && /^https?$/.test(uri.scheme)) { savedURLs.delete(tab); return uri.host; }
    } catch {}
    if (!tab.hasAttribute?.("pending")) return null;
    try {
      const url = new URL(savedURL(tab));
      return /^https?:$/.test(url.protocol) ? url.host : null;
    } catch { return null; }
  }
  const savedURLs = new WeakMap();
  function savedURL(tab) {
    if (savedURLs.has(tab)) return savedURLs.get(tab);
    let url = "";
    try { url = window.TabRouter?.tabURL?.(tab) || ""; } catch (error) { warnOnce("reading a tab's address", error); }
    if (!/^https?:/i.test(url)) {
      try {
        const state = JSON.parse(SessionStore.getTabState(tab));
        url = state.entries?.[(state.index || state.entries.length) - 1]?.url || "";
      } catch { url = ""; }
    }
    if (url) savedURLs.set(tab, url);
    return url;
  }

  let iconRules = null;

  const normName = (s) => s.trim().toLowerCase().replace(/\s*\/\s*/g, "/");

  function parseIconRules() {
    if (iconRules) return iconRules;
    iconRules = [];
    for (const line of str("icon-rules", "").split(/[\n;]/)) {
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const name = normName(line.slice(0, eq));
      const value = line.slice(eq + 1).trim();
      if (!name || !value || /["'()\\]/.test(value)) continue;
      iconRules.push([name, /^[a-z][a-z0-9+.\-]*:/i.test(value)
        ? value
        : `page-icon:https://${value.replace(/^\/+|\/+$/g, "")}/`]);
    }
    return iconRules;
  }

  function pathOf(g) {
    const out = [];
    for (let cur = g; cur?.tagName === "tab-group";
         cur = cur.parentElement?.closest("tab-group") ?? null) {
      out.unshift((cur.label ?? "").trim());
    }
    return out;
  }

  function ruledIcon(g) {
    const rules = parseIconRules();
    if (!rules.length) return null;
    const path = pathOf(g);
    if (!path.length) return null;
    const full = normName(path.join("/"));
    const leaf = normName(path.at(-1));
    for (const [name, url] of rules) if (name === full || name === leaf) return url;
    return null;
  }

  function stampedIcon(g) {
    const v = g.getAttribute("data-zzrouter-icon");
    return v && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : null;
  }

  const SHAPES = ["", "circle", "rounded", "squircle", "square", "folder"];
  let savedGroupIcons = null;
  let savedGroupColors = null;

  function customIcon(g) {
    const value = savedGroupIcons?.[g.id];
    if (typeof value !== "string" || !value) return null;
    if (/^[a-z][a-z0-9+.\-]*:/i.test(value)) {
      return /^(?:chrome|resource|file|https?|page-icon|moz-anno):|^data:image\//i.test(value) &&
        !/["'()\\]/.test(value) ? value : null;
    }
    const text = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return "data:image/svg+xml," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text x="0" y="28" font-size="28">${text}</text></svg>`);
  }

  function setShape(g, picture) {
    const mode = num("icon-shape", 0);
    const shape = SHAPES[mode] ||
      (picture && g.getAttribute("data-zzrouter-icon-shape") !== "square" ? "circle" : "rounded");
    if (g.getAttribute("zzgf-shape") !== shape) g.setAttribute("zzgf-shape", shape);
    if (g.hasAttribute("zzgf-picture") !== !!picture) g.toggleAttribute("zzgf-picture", !!picture);
  }

  function headerGradient(value) {
    if (typeof value !== "string" || !value.includes("var(--zen-gradient-")) return value;
    const images = [];
    let depth = 0, start = 0, image = "";
    for (let i = 0; i <= value.length; i++) {
      const c = value[i];
      if (c === "(") depth++;
      else if (c === ")" && !--depth && !image) image = value.slice(start, i + 1).trim();
      else if ((c === "," && !depth) || i === value.length) {
        if (!/^linear-gradient\(/.test(image)) return "";
        images.push(image); image = ""; start = i + 1;
      }
    }
    const base = images.pop().replace("var(--zen-gradient-base-angle)", "90deg").replace(
      /calc\(var\(--zen-gradient-base-start\) \+ ([\d.e+-]+) \* var\(--zen-gradient-base-span\)\)/g,
      (_match, position) => `${+(position * 100).toFixed(3)}%`);
    const result = [images[images.length >> 1], base].filter(Boolean).join(", ");
    return !result.includes("var(") && CSS.supports("background-image", result) ? result : "";
  }

  function tintGradient(background) {
    return background.replace(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/gi,
      color => `rgb(from ${color} r g b / calc(alpha * var(--zzgf-saved-tint-factor, 100%) * var(--zzgf-saved-weight, 1)))`);
  }

  function setSavedBackground(g, background) {
    const header = g.labelContainerElement;
    if (g.style.getPropertyValue("--zzgf-saved-background") === background &&
        (!background || header?.style.getPropertyValue("--zzgf-saved-tint-background"))) return;
    if (background) g.style.setProperty("--zzgf-saved-background", background);
    else g.style.removeProperty("--zzgf-saved-background");
    g.toggleAttribute("zzgf-saved-gradient", !!background);
    header?.style.removeProperty("--zzgf-saved-tint-background");
    if (header) header.style.setProperty("--zzgf-saved-available", background ? "1" : "0");
    if (!background || !header) return;
    const probe = document.createElementNS(HTML, "span");
    probe.style.display = "none";
    probe.style.backgroundImage = background;
    header.appendChild(probe);
    try {
      const adjusted = tintGradient(getComputedStyle(probe).backgroundImage);
      if (CSS.supports("background-image", adjusted)) {
        header.style.setProperty("--zzgf-saved-tint-background", adjusted);
      }
    } finally { probe.remove(); }
  }

  function decorSpan(header, className) {
    const span = document.createElementNS(HTML, "span");
    span.className = className;
    span.setAttribute("aria-hidden", "true");
    return header.appendChild(span);
  }

  function dressCopy(copy) {
    const header = copy.labelContainerElement;
    if (!plainShape(copy) || !header || header.querySelector(".zzgf-rim")) return;
    decorSpan(header, "zzgf-rim");
    if (!window.advancedTabGroups) decorSpan(header, "zzgf-control zzgf-icon");
    const real = document.getElementById(copy.id.replace(/-copy$/, ""));
    const tint = real?.labelContainerElement?.style.getPropertyValue("--zzgf-saved-tint-background");
    if (tint) { header.style.setProperty("--zzgf-saved-tint-background", tint); header.style.setProperty("--zzgf-saved-available", "1"); }
  }
  const dressCopies = event => { if (isCopy(event.target)) dressCopy(event.target); };

  function refreshGroup(g) {
    const header = g.labelContainerElement;
    if (header && !header.querySelector(".zzgf-rim")) decorSpan(header, "zzgf-rim");
    let groupColor = getComputedStyle(g).getPropertyValue("--tab-group-color").trim();
    if (window.advancedTabGroups) {
      const background = groupColor.includes("gradient(") && !/url\s*\(/i.test(groupColor) &&
        CSS.supports("background-image", groupColor) ? groupColor : "";
      setSavedBackground(g, background);
    }
    if (!CSS.supports("color", groupColor)) {
      const saved = window.advancedTabGroups?.savedColors?.[g.id] ?? savedGroupColors?.[g.id];
      groupColor = "";
      for (const stop of Array.isArray(saved?.gradientColors) ? saved.gradientColors : []) {
        const color = Array.isArray(stop?.c) && stop.c.length === 3 && stop.c.every(Number.isFinite)
          ? `rgb(${stop.c.join(" ")})` : stop?.c;
        if (typeof color === "string" && CSS.supports("color", color)) { groupColor = color; break; }
      }
    }
    if (g.style.getPropertyValue("--zzgf-group-color") !== groupColor) {
      if (groupColor) g.style.setProperty("--zzgf-group-color", groupColor);
      else g.style.removeProperty("--zzgf-group-color");
    }
    if (num("color-source", 0) === 3) {
      const counts = new Map();
      let dominant = null, most = 0;
      for (const tab of g.tabs ?? []) {
        if (tab.closing || tab.hasAttribute("zen-empty-tab")) continue;
        const id = tab.getAttribute("usercontextid") || "0";
        const entry = counts.get(id) || { tab, count: 0 };
        entry.count++;
        counts.set(id, entry);
      }
      for (const { tab, count } of counts.values()) {
        if (count > most) { dominant = tab; most = count; }
      }
      const style = Number(dominant?.getAttribute("usercontextid")) > 0 ? getComputedStyle(dominant) : null;
      const token = style?.getPropertyValue("--identity-tab-color").trim();
      const color = token?.toLowerCase() === "currentcolor" ? style.color : token;
      const value = color && CSS.supports("color", color) ? color : "";
      if (g.style.getPropertyValue("--zzgf-container-color") !== value) {
        if (value) g.style.setProperty("--zzgf-container-color", value);
        else g.style.removeProperty("--zzgf-container-color");
      }
    }
    if (g.isZenFolder) return;
    const rule = ruledIcon(g) ?? customIcon(g);
    const picture = !rule && bool("section-icons", true) ? stampedIcon(g) : null;
    setShape(g, picture);
    const ruled = rule ?? picture;
    if (ruled) { setIcon(g, `url("${ruled}")`); return; }
    if (!bool("favicons", true)) {
      setIcon(g, 'url("chrome://browser/skin/zen-icons/folder.svg")'); return;
    }
    const counts = new Map(), icons = new Map();
    const count = tab => {
      const h = hostOf(tab);
      if (!h) return;
      counts.set(h, (counts.get(h) || 0) + 1);
      const icon = gBrowser.getIcon(tab) || tab.getAttribute("image");
      if (icon && !/["'()\\]/.test(icon)) icons.set(h, icon);
    };
    for (const el of g.groupContainer?.children ?? []) {
      if (!el.matches?.("tab")) continue;
      count(el);
    }
    if (!counts.size) {
      for (const el of g.groupContainer?.children ?? []) {
        if (!gBrowser.isTabGroup(el)) continue;
        for (const t of el.tabs ?? []) count(t);
        if (counts.size) break;
      }
    }
    if (!counts.size) { setIcon(g, 'url("chrome://browser/skin/zen-icons/folder.svg")'); return; }
    let host, most = 0;
    for (const [candidate, count] of counts) {
      if (count > most) { host = candidate; most = count; }
    }
    setIcon(g, `url("${icons.get(host) ?? `page-icon:https://${host}/`}")`);
  }

  function setIcon(g, value) {
    if (g.style.getPropertyValue("--zzgf-icon") !== value) g.style.setProperty("--zzgf-icon", value);
  }

  function refreshAll() {
    for (const g of plainGroups()) refreshGroup(g);
    refreshFolders();
  }

  function refreshFolders() {
    if (bool("subfolder.include-folders", false)) {
      for (const g of document.querySelectorAll("zen-folder")) refreshGroup(g);
    }
  }

  let timer = null;
  const dirty = new Set();
  let everything = false;
  const schedule = (event) => {
    const t = event?.target;
    if (isCopy(t)) return;
    if (t?.tagName === "tab" && t.group) {
      for (let g = t.group; g; g = g.parentElement?.closest("tab-group, zen-folder") ?? null) dirty.add(g);
    } else {
      everything = true;
    }
    if (timer === null) timer = setTimeout(refreshDirty, 0);
  };
  function refreshDirty() {
    timer = null;
    if (everything) { everything = false; dirty.clear(); refreshAll(); return; }
    for (const g of dirty) {
      if (g.isConnected && !g.hasAttribute("split-view-group") &&
          (plainGroup(g) || bool("subfolder.include-folders", false))) refreshGroup(g);
    }
    dirty.clear();
  }

  const EVENTS = ["TabGroupCreate", "TabGrouped", "TabUngrouped",
                  "TabGroupRemoved", "TabGroupRemovedFromDOM", "TabGroupUpdate",
                  "FolderGrouped", "FolderUngrouped",
                  "SSTabRestored", "ZenTabIconChanged"];

  const isCopy = el => !!el?.closest?.("zen-library, [zen-library-copy]");
  const storedTabs = () => window.gZenWorkspaces?.allStoredTabs ?? gBrowser.tabs;
  const plainShape = g => g?.tagName === "tab-group" && !g.isZenFolder && !g.hasAttribute("split-view-group");
  const plainGroup = g => plainShape(g) && !isCopy(g);
  const plainGroups = () => [...document.querySelectorAll("tab-group")].filter(plainGroup);
  const workspaceOf = g => g.closest("zen-workspace")?.id || g.getAttribute("zen-workspace-id");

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
  function groupMenu(popup) {
    const panel = popup.matches?.(".tab-group-editor-panel");
    if (!panel && popup.id !== "zenFolderActions") return null;
    return { panel, group: panel ? gBrowser.tabGroupMenu.activeGroup : popup.triggerNode?.closest?.("tab-group, zen-folder"),
      parent: panel ? popup.querySelector(".tab-group-edit-actions") : popup };
  }
  function menuItem(parent, panel, id, label, command) {
    const item = document.createXULElement(panel ? "toolbarbutton" : "menuitem");
    item.setAttribute("label", label); if (panel) item.setAttribute("class", "subviewbutton"); item.setAttribute("data-zz-action", "groupflow--" + id);
    item.addEventListener("command", command);
    return parent.appendChild(item);
  }
  function folderLook(parent) {
    let menu = [...parent.children].find(n => n.getAttribute("data-zz-action") === "groupflow--folder-look");
    if (!menu) {
      menu = document.createXULElement("menu");
      menu.setAttribute("label", "Look"); menu.setAttribute("data-zz-action", "groupflow--folder-look");
      menu.appendChild(document.createXULElement("menupopup"));
      menu.addEventListener("click", click => {
        const first = menu.querySelector(':scope > menupopup > [data-zz-action="groupflow--edit-gradient"]');
        if (click.target === menu && click.button === 0 && first) parent.activateItem(first);
      });
      placeItem(parent, menu, 210);
    }
    return menu.querySelector(":scope > menupopup");
  }
  function pruneFolderLook(parent) {
    for (const menu of [...parent.children]) {
      if (menu.getAttribute("data-zz-action") === "groupflow--folder-look" && !menu.querySelector(":scope > menupopup").children.length) menu.remove();
      else if (!menu.querySelector('[data-zz-action="groupflow--edit-gradient"]')) menu.removeAttribute("data-zz-split");
    }
  }

  function readGroupData(key) {
    try {
      const data = JSON.parse(SessionStore.getCustomWindowValue(window, key) || "{}");
      if (data && typeof data === "object" && !Array.isArray(data)) return Object.assign(Object.create(null), data);
      throw new Error("Expected an object");
    } catch (error) {
      console.error(`[Groupflow] Cannot read ${key}:`, error);
      return null;
    }
  }

  function writeGroupData(key, data) {
    if (!data) return;
    const value = JSON.stringify(data);
    if (SessionStore.getCustomWindowValue(window, key) !== value) {
      SessionStore.setCustomWindowValue(window, key, value);
    }
  }

  function trackGroupDetails() {
    const data = readGroupData("groupflowGroups");
    let timer = null, closed = false;
    const restored = new WeakSet();
    function save() {
      if (!data || closed) return;
      let changed = false;
      for (const group of document.querySelectorAll("tab-group:not([split-view-group]), zen-folder")) {
        if (isCopy(group)) continue;
        if (!restored.has(group)) {
          restoreParents(null, [group], data);
          if (data[group.id]?.routerLocked) group.setAttribute("data-zzrouter-locked", "");
          restored.add(group);
        }
        const next = {
        routerLocked: group.hasAttribute("data-zzrouter-locked"),
        label: group.label, color: group.color, workspace: workspaceOf(group),
        ...(group.hasAttribute("data-zzrouter-subject") || group.hasAttribute("data-zzrouter-picture") ? { router: {
          ...(group.hasAttribute("data-zzrouter-subject") ? { subject: group.getAttribute("data-zzrouter-subject") } : {}),
          context: group.getAttribute("data-zzrouter-context"),
          picture: group.getAttribute("data-zzrouter-picture"),
        } } : {}),
      };
        const old = data[group.id];
        if (!old || ["label", "color", "workspace", "routerLocked"].some(k => old[k] !== next[k]) ||
            ["subject", "context", "picture"].some(k => old.router?.[k] !== next.router?.[k])) {
          data[group.id] = next; changed = true;
        }
      }
      if (changed) writeGroupData("groupflowGroups", data);
    }
    function changed(event) { if (timer === null && !isCopy(event?.target)) timer = setTimeout(() => { timer = null; save(); }, 0); }
    function closing() { save(); closed = true; }
    const events = ["TabGroupCreate", "TabGroupUpdate", "FolderGrouped", "FolderUngrouped"];
    for (const event of events) window.addEventListener(event, changed, true);
    window.addEventListener("SSWindowClosing", closing, true);
    return { data, save, retire() {
      save(); clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, changed, true);
      window.removeEventListener("SSWindowClosing", closing, true);
    } };
  }

  function restoreParents(parents, candidates = plainGroups(), details = null) {
    const restoreRouter = group => {
      if (!plainGroup(group)) return;
      if (details?.[group.id]?.routerLocked) group.setAttribute("data-zzrouter-locked", "");
      const saved = details?.[group.id]?.router;
      if (!saved || !/^\d+$/.test(saved.context) || typeof saved.picture !== "string" ||
          (saved.picture !== "" && !/^https:\/\//.test(saved.picture))) return;
      for (const key of ["context", "picture"]) group.setAttribute(`data-zzrouter-${key}`, saved[key]);
      if (typeof saved.subject === "string" && /^https:\/\//.test(saved.subject))
        group.setAttribute("data-zzrouter-subject", saved.subject);
    };
    for (const group of candidates) restoreRouter(group);
    if (!parents) return;
    for (const group of candidates) {
      if (!plainGroup(group)) continue;
      const seen = new Set([group.id]), chain = [];
      let id = parents[group.id];
      while (typeof id === "string" && id && !seen.has(id)) { seen.add(id); chain.push(id); id = parents[id]; }
      if (id) continue;
      let child = group;
      for (const parentId of chain) {
        let parent = document.getElementById(parentId);
        if (!parent) {
          const saved = details?.[parentId];
          if (!saved || saved.workspace !== workspaceOf(child) || typeof saved.label !== "string") break;
          parent = document.createXULElement("tab-group");
          parent.id = parentId; parent.label = saved.label; parent.color = saved.color;
          child.before(parent);
        }
        restoreRouter(parent);
        if (!plainGroup(parent) || child.contains(parent) || workspaceOf(child) !== workspaceOf(parent)) break;
        if (child.group !== parent) parent.groupContainer.appendChild(child);
        child = parent;
      }
    }
  }

  function startStandaloneGroups(details) {
    const parents = readGroupData("tabGroupParents");
    const icons = readGroupData("tabGroupIcons");
    const colors = readGroupData("tabGroupColors");
    savedGroupIcons = icons || {};
    savedGroupColors = colors;
    const decorated = new WeakSet(), appliedColors = new WeakMap(), colorCache = new Map();
    let known = new Set(), pending = null, retired = false, closing = false, pruneNeeded = true;
    const nativeRestore = gBrowser.createTabsForSessionRestore;
    function restoreTabs(...args) {
      const groups = [...args[3]], included = new Set(groups.map(group => group.id));
      for (const { groupId } of args[2]) {
        const saved = details?.[groupId];
        if (included.has(groupId) || !saved) continue;
        const seen = new Set([groupId]);
        let parent = parents?.[groupId];
        while (parent && !included.has(parent) && !seen.has(parent)) { seen.add(parent); parent = parents?.[parent]; }
        if (!included.has(parent)) continue;
        groups.push({ id: groupId, name: saved.label, color: saved.color, collapsed: false });
        included.add(groupId);
      }
      args[3] = groups;
      return nativeRestore.apply(this, args);
    }
    gBrowser.createTabsForSessionRestore = restoreTabs;
    const root = document.documentElement;
    root.setAttribute("zzgf-standalone", "");
    if (!Services.prefs.prefHasUserValue("browser.tabs.groups.enabled")) {
      Services.prefs.setBoolPref("browser.tabs.groups.enabled", true);
      Services.prefs.setBoolPref(PREFIX + "set-groups-enabled", true);
    }

    function applyColor(group) {
      if (appliedColors.has(group) && appliedColors.get(group) === group.color) return;
      const saved = colors?.[group.id];
      setSavedBackground(group, "");
      if (!saved || !String(group.color || "").startsWith(group.id)) { appliedColors.set(group, group.color); return; }
      let value = colorCache.get(group.id);
      if (!value) {
        if (typeof saved === "string") value = saved;
        else if (typeof saved.favicon === "string") value = saved.favicon;
        else if (Array.isArray(saved.gradientColors)) {
          const picker = window.gZenThemePicker;
          const opacity = picker.currentOpacity, algorithm = picker.useAlgo;
          try {
            picker.currentOpacity = saved.opacity ?? 1;
            value = headerGradient(picker.getGradient(saved.gradientColors));
          } finally {
            picker.currentOpacity = opacity;
            const theme = gZenWorkspaces.getWorkspaceFromId(gZenWorkspaces.activeWorkspace)?.theme;
            picker.getGradient(theme?.gradientColors || []);
            picker.useAlgo = algorithm;
          }
        }
        if (typeof value !== "string") return;
        colorCache.set(group.id, value);
      }
      if (CSS.supports("color", value)) {
        group.style.setProperty(`--tab-group-${group.color}`, value);
        group.style.setProperty(`--tab-group-${group.color}-invert`, value);
        group.style.setProperty("--tab-group-color", value);
        group.style.setProperty("--tab-group-color-invert", value);
      } else if (value.includes("gradient(") && !/url\s*\(/i.test(value) && CSS.supports("background-image", value)) {
        setSavedBackground(group, value);
      }
      appliedColors.set(group, group.color);
    }

    const editors = new Set();
    const live = group => !retired && group?.isConnected && !isCopy(group) && !group.closing &&
      !group.hasAttribute("split-view-group") && (plainGroup(group) || group.isZenFolder);
    const leafTabs = group => live(group) && !group.isLiveFolder && !group.group && !group.groupContainer?.querySelector("tab-group, zen-folder, tab-split-view-wrapper") &&
      [...group.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab") && !tab.closing);
    function saveColor(group, value) {
      if (!live(group) || !colors) return false;
      colors[group.id] = value;
      writeGroupData("tabGroupColors", colors);
      colorCache.delete(group.id); appliedColors.delete(group);
      group.color = group.id;
      applyColor(group); refreshGroup(group);
      document.querySelector("zen-library-spaces-section")?.refreshStripsNow();
      return true;
    }
    function editGradient(group) {
      if (!live(group) || !colors) return;
      const html = (tag, parent, attrs = {}) => {
        const node = document.createElementNS(HTML, tag);
        for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
        parent?.appendChild(node); return node;
      };
      const dialog = html("dialog", document.documentElement, { class: "zzgf-gradient-editor", "aria-label": "Group gradient" });
      editors.add(dialog);
      const title = html("h3", dialog); title.textContent = "Gradient · " + group.label;
      const preview = html("div", dialog, { class: "zzgf-gradient-preview", "aria-hidden": "true" });
      const form = html("form", dialog), label = html("label", form);
      label.textContent = "Gradient";
      const input = html("textarea", label, { rows: 4, required: "", "aria-label": "Gradient" });
      input.value = group.style.getPropertyValue("--zzgf-saved-background") || "linear-gradient(90deg, #7c8cf8, transparent)";
      const controls = html("div", form), a = html("input", controls, { type: "color", value: "#7c8cf8", "aria-label": "Start colour" });
      const b = html("input", controls, { type: "color", value: "#1b1b2b", "aria-label": "End colour" });
      const angle = html("input", controls, { type: "number", value: "90", min: "0", max: "360", "aria-label": "Direction in degrees" });
      const build = html("button", controls, { type: "button" }); build.setAttribute("data-zz-action", "groupflow--use-colours"); build.textContent = "Use these two colours";
      const valid = () => /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(input.value.trim()) &&
        !/url\s*\(/i.test(input.value) && CSS.supports("background-image", input.value);
      const update = () => {
        input.setCustomValidity(valid() ? "" : "Enter a valid CSS gradient.");
        if (valid()) preview.style.backgroundImage = input.value;
      };
      build.addEventListener("click", () => { input.value = `linear-gradient(${Number(angle.value) || 0}deg, ${a.value}, ${b.value})`; update(); });
      input.addEventListener("input", update); update();
      const save = html("button", form, { type: "submit" }); save.setAttribute("data-zz-action", "groupflow--save-gradient"); save.textContent = "Save gradient";
      const cancel = html("button", form, { type: "button" }); cancel.setAttribute("data-zz-action", "groupflow--cancel-gradient"); cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => dialog.close());
      form.addEventListener("submit", event => {
        event.preventDefault(); update();
        if (input.reportValidity() && saveColor(group, input.value.trim())) dialog.close();
      });
      dialog.addEventListener("close", () => { editors.delete(dialog); dialog.remove(); }, { once: true });
      dialog.showModal(); input.focus();
    }
    async function resampleColor(group) {
      if (!live(group) || !colors) return false;
      const before = group.color, saved = JSON.stringify(colors[group.id]);
      const sources = [...new Set(group.tabs.map(tab => tab.getAttribute("image")).filter(Boolean))];
      const canvas = document.createElementNS(HTML, "canvas");
      canvas.width = canvas.height = 16;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const sum = [0, 0, 0]; let weight = 0;
      for (const src of sources) {
        if (!live(group)) return false;
        try {
          const image = new Image(); image.src = src; await image.decode();
          if (!live(group)) return false;
          ctx.clearRect(0, 0, 16, 16); ctx.drawImage(image, 0, 0, 16, 16);
          const pixels = ctx.getImageData(0, 0, 16, 16).data;
          for (let i = 0; i < pixels.length; i += 4) {
            const alpha = pixels[i + 3] / 255; weight += alpha;
            for (let c = 0; c < 3; c++) sum[c] += pixels[i + c] * alpha;
          }
        } catch (error) { warnOnce("reading the colour of a folder icon", error); }
      }
      return weight > 0 && live(group) && group.color === before && JSON.stringify(colors[group.id]) === saved &&
        saveColor(group, { favicon: `rgb(${sum.map(value => Math.round(value / weight)).join(" ")})` });
    }
    function convert(group) {
      const tabs = leafTabs(group);
      if (!tabs?.length) return null;
      const fromFolder = group.isZenFolder, label = group.label, workspaceId = workspaceOf(group);
      const color = colors?.[group.id], icon = icons?.[group.id], collapsed = group.collapsed;
      const selected = gBrowser.selectedTab;
      let target;
      if (fromFolder) {
        for (const tab of tabs) gBrowser.unpinTab(tab);
        target = gBrowser.addTabGroup(tabs, { label, insertBefore: tabs[0] });
      } else target = gZenFolders.createFolder(tabs, { label, workspaceId, renameFolder: false });
      if (!target) return null;
      target.setAttribute("zen-workspace-id", workspaceId);
      for (const tab of tabs) {
        for (const animation of tab.getAnimations()) animation.cancel();
        for (const prop of ["opacity", "height", "min-height", "margin-top", "--zen-folder-indent"]) tab.style.removeProperty(prop);
        tab.removeAttribute("folder-active");
      }
      if (color) saveColor(target, color);
      if (icon && icons) { icons[target.id] = icon; writeGroupData("tabGroupIcons", icons); }
      target.collapsed = collapsed;
      if (selected?.isConnected && !selected.closing) gBrowser.selectedTab = selected;
      if (group.isConnected && !group.tabs.some(tab => !tab.hasAttribute("zen-empty-tab"))) {
        if (fromFolder) group.delete(); else gBrowser.removeTabGroup(group);
      }
      changed();
      return target;
    }
    const actionItems = new Set();
    function addActions(parent, group, panel = false) {
      const actions = [
        ["edit-gradient", "Edit gradient…", () => !!colors, () => editGradient(group)],
        ["resample-favicon-colour", "Resample favicon colour", () => !!colors && group.tabs.some(tab => tab.hasAttribute("image")), () => resampleColor(group)],
        [group.isZenFolder ? "convert-to-tab-group" : "convert-to-folder", group.isZenFolder ? "Convert to tab group" : "Convert to folder", () => !!leafTabs(group)?.length, () => convert(group)],
        ["new-subfolder", "New subfolder", () => !group.isZenFolder, () => {
          const tab = gBrowser.addTab(window.BROWSER_NEW_TAB_URL || "about:newtab", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), tabGroup: group });
          if (tab && tab.group !== group) { try { group.addTabs([tab]); } catch (error) { warnOnce("adding the new tab to the folder", error); } }
          if (tab) { newSubfolder([tab], group); gBrowser.selectedTab = tab; }
        }],
      ];
      for (const [id, label, eligible, action] of actions) {
        if (!live(group) || !eligible()) continue;
        const own = !panel && id === "new-subfolder";
        const item = menuItem(panel || own ? parent : folderLook(parent), panel, id, label, () => {
          if (live(group) && eligible()) Promise.resolve(action()).catch(error => console.error("[Groupflow] Action failed:", error));
        });
        if (own) placeItem(parent, item, 205);
        else if (!panel && id === "edit-gradient") item.closest("menu").setAttribute("data-zz-split", "true");
        actionItems.add(item);
      }
    }
    function actionsMenu(event) {
      const menu = groupMenu(event.target);
      if (!menu) return;
      for (const item of actionItems) item.remove(); actionItems.clear();
      if (menu.parent && !menu.panel) pruneFolderLook(menu.parent);
      if (menu.parent && live(menu.group)) addActions(menu.parent, menu.group, menu.panel);
    }
    let libraryMenu = null;
    function libraryContext(event) {
      const copy = event.target.closest?.("tab-group, zen-folder");
      if (!isCopy(copy)) return;
      const group = document.getElementById(copy.id.replace(/-copy$/, ""));
      if (!live(group)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!libraryMenu) {
        libraryMenu = document.createXULElement("menupopup");
        libraryMenu.id = "zzgf-library-actions";
        document.getElementById("mainPopupSet").appendChild(libraryMenu);
      }
      for (const item of actionItems) item.remove(); actionItems.clear();
      libraryMenu.replaceChildren();
      addActions(libraryMenu, group);
      libraryMenu.openPopupAtScreen(event.screenX, event.screenY, true);
    }
    window.addEventListener("popupshowing", actionsMenu);
    window.addEventListener("contextmenu", libraryContext, true);
    if (window.Groupflow) Object.assign(window.Groupflow, { editGradient, resampleColor, convert });

    function decorate(group) {
      const header = group.labelContainerElement;
      if (!header) return;
      if (!decorated.has(group)) {
        decorated.add(group);
        header.classList.add("zen-drop-target");
        decorSpan(header, "zzgf-control zzgf-icon");
        const close = document.createElementNS(HTML, "button");
        close.className = "zzgf-control zzgf-close tab-close-button";
        close.type = "button";
        close.setAttribute("aria-label", "Close group");
        close.title = "Close group";
        header.appendChild(close);
      }
      const ws = workspaceOf(group);
      if (ws && group.getAttribute("zen-workspace-id") !== ws) group.setAttribute("zen-workspace-id", ws);
      try { applyColor(group); } catch (error) { console.error("[Groupflow] Cannot restore group colour:", error); }
      refreshGroup(group);
    }

    function updateParents(groups) {
      if (!parents) return false;
      let changed = false;
      for (const group of groups) {
        const parent = group.parentElement?.closest("tab-group");
        const id = plainGroup(parent) ? parent.id : undefined;
        if (parents[group.id] === id) continue;
        if (id) parents[group.id] = id;
        else delete parents[group.id];
        changed = true;
      }
      return changed;
    }
    function saveParents() {
      if (updateParents(plainGroups())) writeGroupData("tabGroupParents", parents);
    }

    function pruneClosedState() {
      const scope = { sourceWindow: window, closedTabsFromAllWindows: false, closedTabsFromClosedWindows: false };
      const closed = [...SessionStore.getClosedTabGroups(scope), ...SessionStore.getSavedTabGroups()];
      const closedTabs = SessionStore.getClosedTabData(scope);
      if (!Array.isArray(closedTabs) || closed.some(g => !g || typeof g.id !== "string" || !Array.isArray(g.tabs)) ||
          closedTabs.some(t => !t || !t.state)) throw new Error("Unavailable closed history");
      const retained = new Set(closed.map(group => group.id));
      for (const group of closed) for (const tab of group.tabs) if (tab.state?.groupId) retained.add(tab.state.groupId);
      for (const tab of closedTabs) if (tab.state?.groupId) retained.add(tab.state.groupId);
      let size;
      do {
        size = retained.size;
        for (const [child, parent] of Object.entries(parents || {})) if (retained.has(parent)) retained.add(child);
      } while (size !== retained.size);
      for (const group of document.querySelectorAll("tab-group, zen-folder")) if (!isCopy(group)) retained.add(group.id);
      do {
        size = retained.size;
        for (const [child, parent] of Object.entries(parents || {})) if (retained.has(child)) retained.add(parent);
      } while (size !== retained.size);
      for (const [key, data] of [["tabGroupParents", parents], ["tabGroupIcons", icons],
        ["tabGroupColors", colors], ["groupflowGroups", details], [PAGE_KEY, savedPages]]) {
        if (!data) continue;
        let changed = false;
        for (const id of Object.keys(data)) if (!retained.has(id)) { delete data[id]; colorCache.delete(id); changed = true; }
        if (changed) writeGroupData(key, data);
      }
    }

    function sync() {
      pending = null;
      if (retired) return;
      let groups = plainGroups();
      const added = groups.filter(group => !known.has(group));
      if (parents && added.length) {
        restoreParents(parents, added, details);
        groups = plainGroups();
      }
      known = new Set(groups);
      for (const group of groups) decorate(group);
      refreshFolders();
      if (updateParents(groups)) writeGroupData("tabGroupParents", parents);
      if (pruneNeeded) { pruneNeeded = false; prune(); }
    }
    function changed(event) {
      if (isCopy(event?.target)) return;
      if (event?.type === "TabGroupRemoved" || event?.type === "TabGroupRemovedFromDOM") pruneNeeded = true;
      if (pending === null) pending = setTimeout(sync, 0);
    }
    let pruneTimer = null;
    function prune() {
      clearTimeout(pruneTimer); pruneTimer = null;
      if (closing) return;
      try { pruneClosedState(); } catch (error) {
        console.error("[Groupflow] Retaining closed group data:", error);
      }
    }
    const historyChanged = () => { pruneTimer ??= setTimeout(prune, 1000); };
    Services.obs.addObserver(historyChanged, "sessionstore-closed-objects-changed");

    async function click(event) {
      const button = event.target.closest?.(".zzgf-close");
      const group = button?.closest("tab-group");
      if (!plainGroup(group)) return;
      event.preventDefault(); event.stopPropagation();
      try {
        await gBrowser.removeTabGroup(group);
      } catch (error) {
        console.error("[Groupflow] Group close failed:", error);
      }
    }

    function edit(event) {
      const header = event.target.closest?.(".tab-group-label-container");
      const group = header?.parentElement;
      if (!plainGroup(group)) return;
      event.preventDefault(); event.stopPropagation();
      gBrowser.tabGroupMenu.openEditModal(group);
    }

    function ungroup(event) {
      const group = gBrowser.tabGroupMenu.activeGroup;
      if (event.target.id !== "tabGroupEditor_ungroupTabs" || !plainGroup(group)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      gBrowser.tabGroupMenu.close();
      for (const item of [...group.groupContainer.children]) {
        if (gBrowser.isTab(item) || gBrowser.isTabGroup(item) || gBrowser.isSplitViewWrapper(item)) {
          gBrowser.moveTabBefore(item, group);
        }
      }
    }

    function drag(event) {
      const header = event.target.closest?.(".tab-group-label-container");
      if (!plainGroup(header?.parentElement)) return;
      const rect = header.getBoundingClientRect();
      const threshold = Math.max(0, Math.min(45,
        Services.prefs.getIntPref("zen.tabs.folder-dragover-threshold-percent", 20))) / 100;
      const fraction = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;
      header.classList.toggle("zen-drop-target", fraction >= threshold && fraction <= 1 - threshold);
    }
    function resetDrag() {
      for (const group of plainGroups()) group.labelContainerElement?.classList.add("zen-drop-target");
    }
    function beforeClose() { saveParents(); closing = true; }
    const events = ["TabGroupCreate", "TabGroupUpdate", "TabGroupRemoved", "TabGroupRemovedFromDOM",
      "TabGrouped", "TabUngrouped", "FolderGrouped", "FolderUngrouped"];
    for (const event of events) window.addEventListener(event, changed, true);
    window.addEventListener("click", click, true);
    window.addEventListener("contextmenu", edit, true);
    window.addEventListener("command", ungroup, true);
    window.addEventListener("dragover", drag, true);
    window.addEventListener("dragend", resetDrag, true);
    window.addEventListener("drop", resetDrag, true);
    window.addEventListener("SSWindowClosing", beforeClose, true);
    for (const folder of document.querySelectorAll("zen-folder")) if (!isCopy(folder)) applyColor(folder);
    sync();
    return () => {
      retired = true;
      for (const dialog of editors) { dialog.close(); dialog.remove(); }
      for (const item of actionItems) item.remove();
      libraryMenu?.remove();
      window.removeEventListener("popupshowing", actionsMenu);
      window.removeEventListener("contextmenu", libraryContext, true);
      if (gBrowser.createTabsForSessionRestore === restoreTabs) gBrowser.createTabsForSessionRestore = nativeRestore;
      if (!closing) saveParents();
      clearTimeout(pending); clearTimeout(pruneTimer);
      Services.obs.removeObserver(historyChanged, "sessionstore-closed-objects-changed");
      for (const event of events) window.removeEventListener(event, changed, true);
      for (const [event, fn] of [["click", click], ["contextmenu", edit], ["command", ungroup], ["dragover", drag],
        ["dragend", resetDrag], ["drop", resetDrag], ["SSWindowClosing", beforeClose]]) {
        window.removeEventListener(event, fn, true);
      }
      for (const group of plainGroups()) group.labelContainerElement?.classList.remove("zen-drop-target");
      root.removeAttribute("zzgf-standalone");
      savedGroupIcons = null;
      savedGroupColors = null;
    };
  }

  const PAGE_KEY = "groupflowPages", PAGE_OF = "zzgfPageOf";
  let pageHeaderClick = null, savedPages = null;
  const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi)$/i;
  const YOUTUBE_NOISE = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi|t|start|feature|pp)$/i;
  function pageKey(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      let host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^(www|m)\./, ""), path = u.pathname.replace(/%[0-9a-f]{2}/gi, e => e.toUpperCase());
      let drop = TRACKING;
      if (host === "youtu.be") { host = "youtube.com"; const id = path.slice(1); path = "/watch"; if (id) u.searchParams.set("v", id); }
      if (host === "youtube.com" || host === "music.youtube.com") drop = YOUTUBE_NOISE;
      const query = [...u.searchParams].filter(([k]) => !drop.test(k)).sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0);
      const search = query.length ? "?" + new URLSearchParams(query).toString() : "";
      const route = /^#!?\//.test(u.hash) ? u.hash : "";
      return host + (u.port ? ":" + u.port : "") + (path.replace(/\/+$/, "") || "") + search + route;
    } catch { return null; }
  }
  function startFolderPages() {
    const enabled = () => bool("folder-pages", true);
    const saved = savedPages = readGroupData(PAGE_KEY);
    const pages = saved || Object.create(null);
    const groupSelector = "tab-group:not([split-view-group]), zen-folder";
    const live = g => g?.isConnected && !isCopy(g) && g.matches?.(groupSelector);
    const urlOf = tab => { try { return window.TabRouter?.tabURL?.(tab) || tab.linkedBrowser?.currentURI?.spec || ""; } catch { return ""; } };
    const ctxOf = tab => parseInt(tab?.getAttribute("usercontextid") || "0", 10);
    let retired = false, frame = 0, lastSignature = "";
    const save = () => { if (saved !== null) writeGroupData(PAGE_KEY, pages); };
    function pageOf(group) {
      if (!enabled() || !live(group)) return null;
      if (group.id in pages) return pageKey(pages[group.id]) ? pages[group.id] : null;
      const routed = group.getAttribute("data-zzrouter-page");
      if (routed && pageKey(routed)) { pages[group.id] = routed; save(); return routed; }
      return null;
    }
    const markedFor = tab => tab.getAttribute("zzgf-page-of") ||
      (() => { try { return SessionStore.getCustomTabValue(tab, PAGE_OF) || ""; } catch { return ""; } })();
    function mark(tab, group) {
      tab.setAttribute("zzgf-page-of", group.id);
      try { SessionStore.setCustomTabValue(tab, PAGE_OF, group.id); } catch (error) { warnOnce("storing a tab's page mark", error); }
      if (!tab.hasAttribute("zzgf-page-tab") && pageOf(group)) {
        tab.setAttribute("zzgf-page-tab", "");
        window.dispatchEvent(new CustomEvent("GroupflowPageTabs"));
      }
    }
    function unmark(tab) {
      tab.removeAttribute("zzgf-page-of");
      try { SessionStore.deleteCustomTabValue(tab, PAGE_OF); } catch (error) { warnOnce("clearing a tab's page mark", error); }
    }
    const folderTabs = group => group.tabs.filter(t => !t.closing && !t.hasAttribute("zen-empty-tab"));
    const members = group => folderTabs(group).filter(t => t.group === group);
    function folderContext(group) {
      const tabs = folderTabs(group);
      return ctxOf(tabs.find(t => t.getAttribute("zzgf-page-of") !== group.id) || tabs[0]);
    }
    const strayPage = (group, tab) => !!tab && ctxOf(tab) !== folderContext(group) &&
      !folderTabs(group).some(t => t !== tab && ctxOf(t) === ctxOf(tab));
    function pageTab(group, page = pageOf(group)) {
      if (!page) return null;
      const key = pageKey(page), own = members(group);
      return own.find(t => markedFor(t) === group.id) ||
        own.find(t => pageKey(urlOf(t)) === key) || null;
    }
    function refresh() {
      frame = 0;
      if (retired) return;
      let signature = "";
      for (const group of document.querySelectorAll(groupSelector)) {
        if (isCopy(group)) continue;
        const page = pageOf(group), tab = page ? pageTab(group, page) : null;
        if (page) signature += `${group.id}=${page}\n`;
        if (tab && tab.getAttribute("zzgf-page-of") !== group.id) mark(tab, group);
        group.toggleAttribute("zzgf-has-page", !!page);
      }
      let pageTabsChanged = signature !== lastSignature;
      lastSignature = signature;
      for (const tab of storedTabs()) {
        const owner = tab.getAttribute("zzgf-page-of");
        const group = owner && tab.group?.id === owner ? tab.group : null;
        const isPage = !!group && !!pageOf(group);
        if (tab.hasAttribute("zzgf-page-tab") !== isPage) { tab.toggleAttribute("zzgf-page-tab", isPage); pageTabsChanged = true; }
        if (owner && !group && !tab.closing) unmark(tab);
      }
      if (pageTabsChanged) window.dispatchEvent(new CustomEvent("GroupflowPageTabs"));
    }
    const soon = () => { if (!retired) frame ||= requestAnimationFrame(refresh); };
    function stageHome(tab, page) {
      try {
        const state = JSON.parse(SessionStore.getTabState(tab));
        if (!Array.isArray(state.entries) || !state.entries.length) return false;
        const { E10SUtils } = ChromeUtils.importESModule("resource://gre/modules/E10SUtils.sys.mjs");
        const principal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(page), { userContextId: ctxOf(tab) });
        state.entries.push({ url: page, triggeringPrincipal_base64: E10SUtils.serializePrincipal(principal) });
        state.index = state.entries.length;
        SessionStore.setTabState(tab, JSON.stringify(state));
        window.TabRouter?.forgetURL?.(tab);
        const saved = JSON.parse(SessionStore.getTabState(tab));
        return tab.hasAttribute("pending") && pageKey(saved.entries?.[(saved.index || saved.entries.length) - 1]?.url) === pageKey(page);
      } catch (error) { console.error("[Groupflow] Cannot stage folder page:", error); return false; }
    }
    function awayFromHome(tab, page) {
      const url = urlOf(tab);
      return url && url !== "about:blank" && pageKey(url) !== pageKey(page);
    }
    function open(group, select = true) {
      const page = pageOf(group);
      if (!page) return false;
      const ctx = folderContext(group);
      let tab = pageTab(group, page);
      const stray = strayPage(group, tab) ? tab : null;
      if (stray) tab = null;
      if (tab) {
        let restore = select && awayFromHome(tab, page);
        if (restore && tab.hasAttribute("pending") && stageHome(tab, page)) restore = false;
        if (select) gBrowser.selectedTab = tab;
        if (restore) {
          try {
            tab.linkedBrowser.loadURI(Services.io.newURI(page), {
              triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
            });
          } catch (error) { console.error("[Groupflow] Cannot restore folder page:", error); return false; }
        }
        soon();
        return tab;
      }
      const router = window.TabRouter?.openPage;
      if (router) tab = router(page, group, ctx, select);
      else {
        try {
          tab = gBrowser.addTab(page, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
            userContextId: ctx, tabGroup: group });
        } catch (error) { console.error("[Groupflow] Cannot open folder page:", error); return false; }
        if (tab && tab.group !== group) { try { group.addTabs([tab]); } catch (error) { warnOnce("adding the folder page to the folder", error); } }
        if (tab && select) gBrowser.selectedTab = tab;
      }
      if (!tab) return false;
      if (tab.group === group) {
        mark(tab, group);
        if (stray && stray !== tab) {
          unmark(stray);
          stray.removeAttribute("zzgf-page-tab");
          gBrowser.removeTab(stray, { animate: false });
        }
      }
      soon();
      return tab;
    }
    function headerClick(event) {
      if (event.button !== 0 || event.defaultPrevented || !enabled()) return false;
      const header = event.target.closest?.(".tab-group-label-container");
      const group = header?.parentElement;
      if (!live(group) || !pageOf(group)) return false;
      if (event.target.closest(".zzgf-close, .tab-close-button, .tab-reset-button, button, input, [editing]")) return false;
      const iconNode = header.querySelector(":scope > :is(.zzgf-icon, .tab-group-folder-icon)");
      const icon = iconNode?.getBoundingClientRect();
      const onIcon = !!event.target.closest(".zzgf-icon, .tab-group-folder-icon") || (!!icon?.width &&
        event.clientX >= icon.left && event.clientX <= icon.right && event.clientY >= icon.top && event.clientY <= icon.bottom);
      if (!onIcon) return false;
      const tab = pageTab(group);
      if (tab?.selected && !strayPage(group, tab) && !awayFromHome(tab, pageOf(group))) return false;
      if (!open(group)) return false;
      event.preventDefault(); event.stopImmediatePropagation();
      return true;
    }
    pageHeaderClick = headerClick;
    const progress = {
      onLocationChange(browser, webProgress) {
        if (!webProgress?.isTopLevel || retired) return;
        if (gBrowser.getTabForBrowser(browser)?.group) soon();
      },
    };
    function setPage(group, url) {
      for (const t of members(group)) if (markedFor(t) === group.id) unmark(t);
      pages[group.id] = url; save();
      const tab = url && gBrowser.selectedTab;
      if (tab && tab.group === group && pageKey(urlOf(tab)) === pageKey(url)) mark(tab, group);
      soon();
    }
    const items = new Set();
    function menu(event) {
      const target = groupMenu(event.target);
      if (!target) return;
      for (const item of items) item.remove(); items.clear();
      const { group, parent, panel } = target;
      if (!enabled() || !live(group) || !parent) return;
      const selected = gBrowser.selectedTab, url = urlOf(selected);
      const usable = selected?.group === group && !!pageKey(url), set = !!pageOf(group);
      const add = (id, label, eligible, action) => {
        if (!eligible) return null;
        const item = menuItem(parent, panel, id, label, () => { if (!retired && live(group)) action(); });
        items.add(item);
        return item;
      };
      if (panel) {
        add("use-page", "Use selected tab as folder page", usable, () => setPage(group, url));
        add("clear-page", "Clear folder page", set, () => setPage(group, ""));
        return;
      }
      const toggle = add(set ? "clear-page" : "use-page", set ? "Folder page set" : "Use selected tab as folder page", set || usable, () => setPage(group, set ? "" : url));
      if (toggle) {
        placeItem(parent, toggle, 145);
        toggle.setAttribute("type", "checkbox");
        toggle.setAttribute("checked", String(set));
      }
      const replace = add("use-page", "Use selected tab as folder page", set && usable && pageOf(group) !== url, () => setPage(group, url));
      if (replace) placeItem(parent, replace, 146);
    }
    const removing = new WeakSet();
    const groupRemoving = event => removing.add(event.target);
    function keepAsPage(tab) {
      return enabled() && !retired && tab?.hasAttribute?.("zzgf-page-tab") && !tab.closing &&
        live(tab.group) && !removing.has(tab.group) && ![...ancestorsOfGroup(tab.group)].some(g => removing.has(g));
    }
    function* ancestorsOfGroup(group) { for (let g = group?.group; g; g = g.group) yield g; }
    async function unloadPage(tab) {
      if (tab.selected) {
        const next = gBrowser._findTabToBlurTo(tab) || gBrowser.visibleTabs.find(t => t !== tab && !t.closing);
        if (next) gBrowser.selectedTab = next;
      }
      if (!tab.selected && !tab.hasAttribute("pending")) {
        const browser = tab.linkedBrowser, group = tab.group;
        try {
          if (gBrowser.prepareDiscardBrowser) await gBrowser.prepareDiscardBrowser(tab);
          if (keepAsPage(tab) && tab.group === group && tab.linkedBrowser === browser &&
              !tab.selected && !tab.hasAttribute("pending")) gBrowser.discardBrowser(tab);
        } catch (error) { console.error("[Groupflow] Cannot unload folder page:", error); }
      }
      soon();
    }
    let bulk = null;
    const nothingElse = (group, tab) => !folderTabs(group).some(t => t !== tab && !t.closing &&
      !bulk?.has(t) && !t.hasAttribute("zzgf-page-tab"));
    const onlyPage = tab => (tab.selected || !!bulk) && nothingElse(tab.group, tab);
    function closeFolder(group) {
      removing.add(group);
      try {
        const done = group.isZenFolder && typeof group.delete === "function" ? group.delete() : gBrowser.removeTabGroup(group, { isUserTriggered: true });
        Promise.resolve(done).catch(error => { removing.delete(group); console.error("[Groupflow] Cannot close folder:", error); });
      } catch (error) { removing.delete(group); console.error("[Groupflow] Cannot close folder:", error); return false; }
      return true;
    }
    const nativeRemoveTab = gBrowser.removeTab, ownRemoveTab = Object.prototype.hasOwnProperty.call(gBrowser, "removeTab");
    const removeTab = function (tab, ...rest) {
      if (keepAsPage(tab)) {
        if (onlyPage(tab) && bulk) return nativeRemoveTab.call(this, tab, ...rest);
        if (onlyPage(tab) && closeFolder(tab.group)) return;
        unloadPage(tab); return;
      }
      return nativeRemoveTab.call(this, tab, ...rest);
    };
    gBrowser.removeTab = removeTab;
    const nativeRemoveTabs = gBrowser.removeTabs, ownRemoveTabs = Object.prototype.hasOwnProperty.call(gBrowser, "removeTabs");
    const removeTabs = function (tabs, ...rest) {
      if (!enabled() || retired || !Array.isArray(tabs)) return nativeRemoveTabs.apply(this, [tabs, ...rest]);
      const outer = bulk, folders = new Set();
      for (const t of tabs) for (let g = t.group; g; g = g.group) folders.add(g);
      bulk = new Set([...(outer || []), ...tabs]);
      try { return nativeRemoveTabs.apply(this, [tabs, ...rest]); }
      finally {
        bulk = outer;
        if (!bulk) for (const g of folders) if (live(g) && !g.isZenFolder && !removing.has(g) && !folderTabs(g).length) closeFolder(g);
      }
    };
    if (typeof nativeRemoveTabs === "function") gBrowser.removeTabs = removeTabs;
    const nativeBlurTo = gBrowser._findTabToBlurTo, ownBlurTo = Object.prototype.hasOwnProperty.call(gBrowser, "_findTabToBlurTo");
    function folderPageAfter(tab) {
      for (let g = tab.group; g && live(g); g = g.group) {
        if (!nothingElse(g, tab)) return null;
        const page = pageOf(g) ? pageTab(g) : null;
        if (page && page !== tab && !page.closing && !bulk?.has(page)) return page;
      }
      return null;
    }
    const blurTo = function (tab, exclude = [], ...rest) {
      if (!enabled() || retired || typeof nativeBlurTo !== "function") return nativeBlurTo?.call(this, tab, exclude, ...rest) ?? null;
      const page = tab?.selected ? folderPageAfter(tab) : null;
      if (page && !(exclude || []).includes(page)) return page;
      const pageTabs = gBrowser.tabs.filter(t => t !== tab && t.hasAttribute("zzgf-page-tab"));
      const found = pageTabs.length ? nativeBlurTo.call(this, tab, [...(exclude || []), ...pageTabs], ...rest) : null;
      return found || nativeBlurTo.call(this, tab, exclude, ...rest);
    };
    if (typeof nativeBlurTo === "function") gBrowser._findTabToBlurTo = blurTo;
    const events = ["TabOpen", "TabClose", "TabGrouped", "TabUngrouped",
      "TabGroupCreate", "TabGroupRemoved", "FolderGrouped", "FolderUngrouped", "SSTabRestored", "ZzRouterPagesChanged"];
    const onEvent = event => { if (!isCopy(event.target)) soon(); };
    window.addEventListener("TabGroupRemoveRequested", groupRemoving, true);
    for (const type of events) window.addEventListener(type, onEvent, true);
    window.addEventListener("popupshowing", menu);
    gBrowser.addTabsProgressListener(progress);
    const prefs = { observe: soon };
    Services.prefs.addObserver(PREFIX + "folder-pages", prefs);
    refresh();
    if (window.Groupflow) Object.assign(window.Groupflow, { folderPage: g => pageOf(g), openFolderPage: g => !!open(g), ensureFolderPage: g => open(g, false), setFolderPage: setPage, pageKey });
    return () => {
      retired = true;
      cancelAnimationFrame(frame);
      for (const type of events) window.removeEventListener(type, onEvent, true);
      window.removeEventListener("TabGroupRemoveRequested", groupRemoving, true);
      if (gBrowser.removeTab === removeTab) { if (ownRemoveTab) gBrowser.removeTab = nativeRemoveTab; else delete gBrowser.removeTab; }
      if (gBrowser._findTabToBlurTo === blurTo) { if (ownBlurTo) gBrowser._findTabToBlurTo = nativeBlurTo; else delete gBrowser._findTabToBlurTo; }
      if (gBrowser.removeTabs === removeTabs) { if (ownRemoveTabs) gBrowser.removeTabs = nativeRemoveTabs; else delete gBrowser.removeTabs; }
      if (pageHeaderClick === headerClick) pageHeaderClick = null;
      window.removeEventListener("popupshowing", menu);
      try { gBrowser.removeTabsProgressListener(progress); } catch {}
      try { Services.prefs.removeObserver(PREFIX + "folder-pages", prefs); } catch {}
      for (const item of items) item.remove();
      for (const el of document.querySelectorAll("[zzgf-has-page], [zzgf-page-tab], [zzgf-page-of]")) {
        for (const a of ["zzgf-has-page", "zzgf-page-tab", "zzgf-page-of"]) el.removeAttribute(a);
      }
    };
  }

  const IDLE_VALUE = "zzgfIdle", KEEP_VALUE = "zzgfKeep";
  function parseDuration(text) {
    const value = String(text ?? "").trim().toLowerCase();
    if (!value) return 864e5;
    if (/^0+(?:\.0+)?$|^off$/.test(value)) return 0;
    let total = 0, matched = "";
    for (const m of value.matchAll(/(\d+(?:\.\d+)?)\s*(d|days?|h|hours?|hrs?|m|mins?|minutes?)\b/g)) {
      total += Number(m[1]) * ({ d: 864e5, h: 36e5, m: 6e4 })[m[2][0]];
      matched += m[0];
    }
    if (!matched && /^\d+(?:\.\d+)?$/.test(value)) return Number(value) * 6e4;
    return total > 0 ? total : 864e5;
  }
  const lockPlacement = scope => { try { window.TabRouter?.setPlacementLock?.(scope, true); } catch (error) { warnOnce("locking the placement", error); } };
  function newSubfolder(tabs, parent) {
    tabs = tabs.filter(t => t?.isConnected && !t.closing && !t.pinned && !t.hasAttribute("zen-essential") && !t.hasAttribute("zzgf-page-tab") &&
      !t.splitview && !t.group?.hasAttribute("split-view-group"));
    if (!tabs.length) return null;
    parent = tabs[0].group ?? parent;
    const into = parent?.tagName === "tab-group" && !parent.isZenFolder && !parent.hasAttribute("split-view-group") && parent.isConnected ? parent : null;
    const box = into?.groupContainer, at = box ? [...box.children].indexOf(tabs[0]) : -1;
    let group = null;
    try { group = gBrowser.addTabGroup(tabs, { insertBefore: tabs[0], label: "New folder", color: into?.color }); }
    catch (error) { console.error("[Groupflow] Cannot make a subfolder:", error); return null; }
    if (!group) return null;
    if (box && group.parentElement !== box) box.insertBefore(group, box.children[Math.max(0, at)] ?? null);
    lockPlacement(group);
    group.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
    try { gBrowser.tabGroupMenu?.openEditModal?.(group); } catch (error) { warnOnce("opening the group editor", error); }
    return group;
  }
  function moveToFolder(tabs, group) {
    tabs = tabs.filter(t => t?.isConnected && !t.closing && !t.pinned && !t.hasAttribute("zen-essential") && !t.hasAttribute("zzgf-page-tab") && t.group !== group &&
      !t.splitview && !t.group?.hasAttribute("split-view-group"));
    if (!tabs.length || !group?.isConnected) return;
    try { group.addTabs(tabs); } catch (error) { console.error("[Groupflow] Cannot move tabs:", error); return; }
    for (const tab of tabs) lockPlacement(tab);
  }
  function folderRows(workspace) {
    return [...document.querySelectorAll("tab-group:not([split-view-group])")]
      .filter(g => !isCopy(g) && (!workspace || (g.closest("zen-workspace")?.id || g.getAttribute("zen-workspace-id")) === workspace))
      .map(g => { let depth = 0; for (let p = g.parentElement?.closest("tab-group"); p; p = p.parentElement?.closest("tab-group")) depth++; return { g, depth }; });
  }

  function startIdleTabs() {
    const recentLimit = () => num("idle-keep-recent", 5);
    const enabled = (limit = recentLimit()) => bool("idle-tabs", true) && limit !== -1;
    const flag = (tab, key) => { try { return SessionStore.getCustomTabValue(tab, key) === "1"; } catch { return false; } };
    const setFlag = (tab, key, on) => {
      try { if (on) SessionStore.setCustomTabValue(tab, key, "1"); else SessionStore.deleteCustomTabValue(tab, key); } catch (error) { warnOnce("storing a tab's mark", error); }
    };
    let retired = false, queued = false;
    const rows = new Map();
    function idleTabs(now, after, keep) {
      const idle = new Set(), folders = new Map();
      for (const tab of storedTabs()) {
        const group = tab.group;
        if (!group || group.isZenFolder || group.tagName !== "tab-group" || isCopy(tab) || group.hasAttribute("split-view-group") ||
            tab.closing || tab.hidden || tab.selected || tab.multiselected || tab.hasAttribute("zen-empty-tab") ||
            tab.hasAttribute("zzgf-page-tab") || flag(tab, KEEP_VALUE)) continue;
        if (flag(tab, IDLE_VALUE)) { idle.add(tab); continue; }
        if (!after || !(tab.hasAttribute("pending") || tab.hasAttribute("discarded"))) continue;
        if (!folders.has(group)) folders.set(group, []);
        folders.get(group).push(tab);
      }
      for (const tabs of folders.values()) {
        if (tabs.length <= keep) continue;
        if (keep) tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
        for (let i = keep; i < tabs.length; i++)
          if (now - (tabs[i].lastAccessed || 0) >= after) idle.add(tabs[i]);
      }
      return idle;
    }
    function row(group) {
      let el = rows.get(group);
      if (!el) {
        el = document.createElementNS(HTML, "div");
        el.className = "zzgf-idle-row";
        el.setAttribute("role", "button");
        el.tabIndex = 0;
        const toggle = event => {
          if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault(); event.stopPropagation();
          group.toggleAttribute("zzgf-show-idle");
          soon();
        };
        el.addEventListener("click", toggle);
        el.addEventListener("keydown", toggle);
        el.addEventListener("mousedown", event => event.stopPropagation());
        rows.set(group, el);
      }
      return el;
    }
    function sync() {
      queued = false;
      if (retired) return;
      const limit = recentLimit(), on = enabled(limit);
      const idle = on && idleTabs(Date.now(), parseDuration(str("idle-after", "1d")), Math.max(0, limit));
      let layoutChanged = false;
      const counts = new Map();
      for (const tab of storedTabs()) {
        const isIdle = on && idle.has(tab);
        const hide = isIdle && !tab.group.hasAttribute("zzgf-show-idle");
        if (tab.hasAttribute("zzgf-idle") !== isIdle) tab.toggleAttribute("zzgf-idle", isIdle);
        if (tab.hasAttribute("zzgf-idle-hidden") !== hide) {
          tab.toggleAttribute("zzgf-idle-hidden", hide);
          layoutChanged = true;
        }
        if (isIdle) counts.set(tab.group, (counts.get(tab.group) || 0) + 1);
      }
      for (const [group, el] of rows) {
        if (counts.has(group) && group.isConnected) continue;
        layoutChanged = true;
        el.remove(); rows.delete(group); group.removeAttribute("zzgf-show-idle");
      }
      for (const [group, n] of counts) {
        const box = group.groupContainer;
        if (!box) continue;
        const el = row(group), open = group.hasAttribute("zzgf-show-idle");
        const label = `${open ? "Hide" : "Show"} ${n} idle tab${n === 1 ? "" : "s"}`;
        const summary = `Idle · ${n}`;
        if (el.textContent !== summary) el.textContent = summary;
        el.setAttribute("aria-label", label);
        el.title = label;
        el.toggleAttribute("open", open);
        el.setAttribute("aria-expanded", String(open));
        if (el.parentElement !== box || box.lastElementChild !== el) {
          box.appendChild(el);
          layoutChanged = true;
        }
      }
      if (layoutChanged) {
        gBrowser.tabContainer._invalidateCachedVisibleTabs?.();
        fitSoon();
      }
    }
    const soon = () => { if (!queued && !retired) { queued = true; queueMicrotask(sync); } };
    const selected = event => { const tab = event.target; if (flag(tab, IDLE_VALUE)) setFlag(tab, IDLE_VALUE, false); soon(); };
    const events = ["TabOpen", "TabClose", "TabGrouped", "TabUngrouped", "FolderGrouped", "FolderUngrouped",
      "TabGroupRemovedFromDOM", "SSTabRestored", "TabMultiSelect"];
    for (const type of events) window.addEventListener(type, soon, true);
    gBrowser.tabContainer.addEventListener("TabSelect", selected);
    const watch = new MutationObserver(soon);
    watch.observe(gBrowser.tabContainer, { subtree: true, attributes: true, attributeFilter: ["pending", "discarded"] });
    const prefs = { observe: soon };
    for (const k of ["idle-tabs", "idle-after", "idle-keep-recent"]) Services.prefs.addObserver(PREFIX + k, prefs);
    const tick = setInterval(soon, 60000);
    sync();
    const tabsOf = tabs => tabs.filter(t => t?.isConnected && !t.closing && t.group?.tagName === "tab-group" && !t.group.isZenFolder && !t.group.hasAttribute("split-view-group"));
    const api = {
      sendToIdle(tabs) {
        if (!enabled()) return;
        tabs = tabsOf(tabs);
        if (!tabs.length) return;
        for (const tab of tabs) { setFlag(tab, KEEP_VALUE, false); setFlag(tab, IDLE_VALUE, true); }
        if (tabs.includes(gBrowser.selectedTab)) {
          const next = gBrowser._findTabToBlurTo?.(gBrowser.selectedTab, tabs) || gBrowser.visibleTabs.find(t => !tabs.includes(t));
          if (next) gBrowser.selectedTab = next;
        }
        if (gBrowser.selectedTabs?.length > 1) gBrowser.clearMultiSelectedTabs?.();
        for (const tab of tabs) {
          if (tab.selected || tab.hasAttribute("pending")) continue;
          const discard = () => {
            if (retired || !tab.isConnected || tab.closing || tab.selected || tab.hasAttribute("pending")) return;
            try { gBrowser.discardBrowser(tab, true); } catch (error) { warnOnce("unloading a folded tab", error); }
            soon();
          };
          if (typeof gBrowser.prepareDiscardBrowser !== "function") { discard(); continue; }
          Promise.resolve(gBrowser.prepareDiscardBrowser(tab)).then(discard, error => {
            console.error("[Groupflow] Cannot prepare idle tab:", error);
          });
        }
        soon();
      },
      keepVisible(tabs, on) {
        if (!enabled()) return;
        for (const tab of tabsOf(tabs)) { setFlag(tab, KEEP_VALUE, on); if (on) setFlag(tab, IDLE_VALUE, false); }
        soon();
      },
      kept: tab => flag(tab, KEEP_VALUE),
      idle: tab => tab.hasAttribute("zzgf-idle"),
    };
    if (window.Groupflow) Object.assign(window.Groupflow, { sendToIdle: api.sendToIdle, keepVisible: api.keepVisible, newSubfolder, moveToFolder });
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
      keyset?.remove(); keyset = null;
      const bound = binding(str("key.send-to-idle", ""));
      if (!bound) return;
      keyset = document.createXULElement("keyset");
      const key = document.createXULElement("key");
      key.id = "zzgf-key-send-to-idle";
      for (const [name, value] of Object.entries(bound)) key.setAttribute(name, value);
      key.addEventListener("command", () => { if (!retired) api.sendToIdle([gBrowser.selectedTab]); });
      keyset.append(key);
      document.documentElement.append(keyset);
    }
    const keyPref = { observe: bindKeys };
    Services.prefs.addObserver(PREFIX + "key.send-to-idle", keyPref);
    bindKeys();
    const menuItems = new Set();
    function tabMenu(event) {
      const popup = event.target;
      if (popup.id !== "tabContextMenu") return;
      for (const el of menuItems) el.remove(); menuItems.clear();
      separateItems(popup);
      const context = window.TabContextMenu?.contextTab;
      if (!context?.isConnected || isCopy(context)) return;
      const tabs = (context.multiselected ? gBrowser.selectedTabs : [context]).filter(t => t.isConnected && !t.closing && !t.hasAttribute("zen-empty-tab"));
      const add = (el, order) => { placeItem(popup, el, order); menuItems.add(el); return el; };
      const item = (id, label, command, attrs = {}, parent = null) => {
        const el = document.createXULElement("menuitem");
        el.setAttribute("label", label); el.setAttribute("data-zz-action", "groupflow--" + id);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        el.addEventListener("command", () => { if (!retired) command(); });
        return parent ? parent.appendChild(el) : el;
      };
      const split = t => !!t.splitview || !!t.group?.hasAttribute("split-view-group");
      const inFolders = tabsOf(tabs).filter(t => !t.hasAttribute("zzgf-page-tab"));
      const movable = tabs.filter(t => !t.pinned && !t.hasAttribute("zen-essential") && !t.hasAttribute("zzgf-page-tab") && !split(t));
      if (!(enabled() && inFolders.length) && !movable.length) return;
      const many = tabs.length > 1 ? ` (${tabs.length})` : "";
      if (enabled() && inFolders.length) {
        const kept = inFolders.every(t => flag(t, KEEP_VALUE));
        const some = !kept && inFolders.some(t => flag(t, KEEP_VALUE));
        add(document.createXULElement("menuseparator"), 100);
        add(item("keep-visible", "Keep visible (never idle)" + (some ? " (some tabs)" : ""), () => api.keepVisible(inFolders, !kept), { type: "checkbox", checked: String(kept) }), 130);
      }
      const move = document.createXULElement("menu"), moves = document.createXULElement("menupopup");
      move.setAttribute("label", "Move to folder or idle" + many); move.setAttribute("data-zz-action", "groupflow--move");
      move.appendChild(moves);
      if (enabled() && inFolders.length) item("send-to-idle", "Send to idle tabs" + many, () => api.sendToIdle(inFolders), {}, moves);
      if (movable.length) {
        item("new-subfolder", "Move to new subfolder" + many, () => newSubfolder(movable, context.group), {}, moves);
        const menu = document.createXULElement("menu"), list = document.createXULElement("menupopup");
        menu.setAttribute("label", "Move to folder" + many); menu.setAttribute("data-zz-action", "groupflow--move-to-folder");
        menu.appendChild(list);
        const space = context.closest?.("zen-workspace")?.id || context.getAttribute("zen-workspace-id");
        for (const { g, depth } of folderRows(space)) {
          item("move-to-" + (g.id || "folder"), "\u2003".repeat(depth) + (g.label || "Unnamed folder"), () => moveToFolder(movable, g),
            movable.every(t => t.group === g) ? { disabled: "true" } : {}, list);
        }
        if (list.childElementCount) moves.appendChild(menu);
      }
      add(document.createXULElement("menuseparator"), 200);
      add(move, 210);
      separateItems(popup);
    }
    window.addEventListener("popupshowing", tabMenu);
    return { api, cleanup() {
      retired = true;
      window.removeEventListener("popupshowing", tabMenu);
      keyset?.remove(); keyset = null;
      try { Services.prefs.removeObserver(PREFIX + "key.send-to-idle", keyPref); } catch {}
      for (const el of menuItems) el.remove(); menuItems.clear();
      clearInterval(tick);
      for (const type of events) window.removeEventListener(type, soon, true);
      gBrowser.tabContainer.removeEventListener("TabSelect", selected);
      watch.disconnect();
      for (const k of ["idle-tabs", "idle-after", "idle-keep-recent"]) { try { Services.prefs.removeObserver(PREFIX + k, prefs); } catch {} }
      for (const el of rows.values()) el.remove();
      rows.clear();
      for (const el of document.querySelectorAll("[zzgf-idle], [zzgf-idle-hidden], [zzgf-show-idle]"))
        for (const a of ["zzgf-idle", "zzgf-idle-hidden", "zzgf-show-idle"]) el.removeAttribute(a);
      gBrowser.tabContainer._invalidateCachedVisibleTabs?.();
    } };
  }

  const UNSEEN_VALUE = "zzgfUnseen";
  function startTabOrder() {
    let retired = false;
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!retired) fn(); }, ms); timers.add(t); return t; };
    const cancel = t => { clearTimeout(t); timers.delete(t); };
    const value = (tab, key) => { try { return SessionStore.getCustomTabValue(tab, key) || ""; } catch { return ""; } };
    const setValue = (tab, key, on) => {
      try { if (on) SessionStore.setCustomTabValue(tab, key, "1"); else SessionStore.deleteCustomTabValue(tab, key); } catch (error) { warnOnce("storing a tab's mark", error); }
    };
    const others = () => [...Services.wm.getEnumerator("navigator:browser")].filter(w => w !== window && !w.closed && w.gBrowser);
    const twins = tab => !tab?.id ? [] : others().flatMap(w => { try { return w.gBrowser.tabs.filter(t => t.id === tab.id); } catch { return []; } });
    const inUse = () => Services.wm.getMostRecentWindow("navigator:browser") === window;

    const markable = tab => tab?.isConnected && !tab.closing && !isCopy(tab) && !tab.pinned && !tab.hasAttribute("zen-essential") &&
      !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") && !tab.hasAttribute("zzgf-page-tab");
    function mark(tab, on) {
      if (tab.hasAttribute("zzgf-unseen") !== on) {
        tab.toggleAttribute("zzgf-unseen", on);
        const w = tab.ownerDocument?.defaultView;
        if (w && w !== window) { try { w.dispatchEvent(new w.Event("ZzgfUnseenChanged")); } catch {} } else dotsSoon();
      }
      setValue(tab, UNSEEN_VALUE, on);
    }
    const FOLDERS = "tab-group:not([split-view-group]), zen-folder";
    let dotTimer = 0;
    function syncDots() {
      dotTimer = 0;
      const want = new Set();
      for (const tab of document.querySelectorAll("#navigator-toolbox .tabbrowser-tab[zzgf-unseen]")) {
        if (tab.closing) continue;
        for (let g = tab.closest(FOLDERS); g; g = g.parentElement?.closest(FOLDERS)) want.add(g);
      }
      for (const g of document.querySelectorAll("[zzgf-has-unseen]")) if (!want.has(g)) g.removeAttribute("zzgf-has-unseen");
      for (const g of want) if (!g.hasAttribute("zzgf-has-unseen")) g.setAttribute("zzgf-has-unseen", "");
    }
    const dotsSoon = () => { dotTimer ||= later(syncDots, 0); };
    function seen(tab) {
      if (!tab) return;
      for (const t of [tab, ...twins(tab)]) if (t.hasAttribute("zzgf-unseen") || value(t, UNSEEN_VALUE)) mark(t, false);
    }
    const restored = new WeakSet();
    const opened = event => {
      const tab = event.target;
      later(() => {
        if (restored.has(tab) || !markable(tab) || tab.selected || twins(tab).some(t => t.selected)) return;
        mark(tab, true);
      }, 0);
    };
    const restoring = event => {
      const tab = event.target;
      restored.add(tab);
      const keep = value(tab, UNSEEN_VALUE) === "1" && !tab.selected && markable(tab);
      if (tab.hasAttribute("zzgf-unseen") !== keep) { tab.toggleAttribute("zzgf-unseen", keep); dotsSoon(); }
    };
    for (const tab of storedTabs()) if (value(tab, UNSEEN_VALUE) === "1" && !tab.selected && markable(tab)) tab.setAttribute("zzgf-unseen", "");
    dotsSoon();
    const DOT_EVENTS = ["TabClose", "TabMove", "TabGrouped", "TabUngrouped", "ZzgfUnseenChanged"];

    const order = () => num("folder-order", 1);
    const plain = g => g?.tagName === "tab-group" && !g.isZenFolder && !g.hasAttribute("split-view-group") && g.isConnected && !isCopy(g);
    const unitOf = tab => tab?.group?.hasAttribute("split-view-group") ? tab.group : tab;
    const folderOf = el => { const g = unitOf(el)?.group; return plain(g) ? g : null; };
    const isUnit = el => (gBrowser.isTab(el) && !el.closing && !el.hasAttribute("zzgf-page-tab") && !el.hasAttribute("zen-empty-tab") &&
        !el.hasAttribute("zen-glance-tab")) ||
      (el.tagName === "tab-group" && el.hasAttribute("split-view-group"));
    const units = group => [...(group.groupContainer?.children || [])].filter(isUnit);
    const unitTabs = unit => unit.tagName === "tab-group" ? [...unit.tabs] : [unit];
    const loadedHere = t => !!t.linkedPanel && !t.hasAttribute("pending") && !t.hasAttribute("discarded");
    let loadedElsewhere = null;
    const elsewhere = () => {
      if (!loadedElsewhere) {
        loadedElsewhere = new Set();
        for (const w of others()) { try { for (const t of w.gBrowser.tabs) if (t.id && loadedHere(t)) loadedElsewhere.add(t.id); } catch (error) { warnOnce("reading tabs of another window", error); } }
        Promise.resolve().then(() => { loadedElsewhere = null; });
      }
      return loadedElsewhere;
    };
    const loaded = unit => unitTabs(unit).some(t => loadedHere(t) || (!!t.id && elsewhere().has(t.id)));
    const placed = new WeakMap();
    const fresh = unit => Date.now() - (placed.get(unit) || 0) < 3000;
    let arranging = false;
    const libraryOpen = () => {
      try { const L = customElements.get("zen-library"); return !!(L?.isLibraryOpen || L?.isLibrarySlightlyOpen); } catch { return false; }
    };
    function arrange(group, wanted) {
      const box = group.groupContainer, current = units(group);
      if (!box || wanted.length !== current.length || current.every((u, i) => u === wanted[i])) return false;
      if (libraryOpen()) { settleSoon(group); return false; }
      arranging = true;
      try {
        const members = new Set(wanted);
        let cursor = current[0];
        for (const el of wanted) {
          while (cursor && !members.has(cursor)) cursor = cursor.nextElementSibling;
          if (el === cursor) { cursor = cursor.nextElementSibling; continue; }
          try { gBrowser.zenHandleTabMove(el, () => box.insertBefore(el, cursor)); }
          catch (error) { console.error("[Groupflow] Cannot order tabs:", error); return false; }
        }
      } finally { arranging = false; }
      fitSoon();
      return true;
    }
    const without = (list, unit) => list.filter(u => u !== unit);
    function toTop(unit) {
      const group = folderOf(unit);
      if (group) arrange(group, [unit, ...without(units(group), unit)]);
    }
    function under(unit, anchor) {
      const group = folderOf(unit);
      if (!group || folderOf(anchor) !== group || unit === anchor) return;
      const rest = without(units(group), unit), at = rest.indexOf(anchor);
      if (at < 0) return;
      rest.splice(at + 1, 0, unit);
      arrange(group, rest);
    }
    function openFirst(group, moved = null) {
      const isOpen = u => loaded(u) || fresh(u);
      const all = units(group), open = all.filter(u => u !== moved && isOpen(u)), shut = all.filter(u => u !== moved && !isOpen(u));
      if (moved && all.includes(moved)) (loaded(moved) ? open.push(moved) : shut.unshift(moved));
      arrange(group, [...open, ...shut]);
    }
    const siteOf = unit => {
      const spec = unitTabs(unit)[0]?.linkedBrowser?.currentURI?.spec || "";
      try { const host = new URL(spec).hostname.replace(/^www\./, ""); try { return Services.eTLD.getBaseDomainFromHost(host) + " " + host; } catch { return host; } }
      catch { return "￿"; }
    };
    const titleOf = unit => (unitTabs(unit)[0]?.label || "").toLowerCase();
    function sorted(group) {
      const all = units(group), key = order() === 4 ? siteOf : titleOf;
      const keys = new Map(all.map(u => [u, key(u)]));
      arrange(group, all.slice().sort((a, b) => keys.get(a).localeCompare(keys.get(b)) || titleOf(a).localeCompare(titleOf(b))));
    }
    function settle(group) {
      if (!plain(group) || !inUse()) return;
      const mode = order();
      if (mode === 1) openFirst(group);
      else if (mode === 4 || mode === 5) sorted(group);
    }
    const dirty = new Set();
    let settleTimer = null;
    const settleSoon = group => {
      if (!plain(group)) return;
      dirty.add(group);
      if (settleTimer) return;
      settleTimer = later(() => {
        settleTimer = null;
        if (wheelBusy() || libraryOpen()) { settleSoon(group); return; }
        const groups = [...dirty]; dirty.clear();
        for (const g of groups) settle(g);
      }, libraryOpen() ? 1000 : 250);
    };
    const settleAll = () => { for (const g of plainGroups()) settleSoon(g); };

    const changes = new MutationObserver(records => {
      if (arranging || order() !== 1 || !inUse()) return;
      for (const r of records) {
        const tab = r.target;
        if (!gBrowser.isTab(tab)) continue;
        const unit = unitOf(tab), group = folderOf(unit);
        if (!group || fresh(unit)) continue;
        if (wheelBusy()) { settleSoon(group); continue; }
        later(() => { if (unit.isConnected && folderOf(unit) === group) openFirst(group, unit); }, 0);
      }
    });
    changes.observe(gBrowser.tabContainer, { subtree: true, attributes: true, attributeFilter: ["pending", "discarded"] });

    let pressed = null, pressedAt = 0;
    const press = event => {
      if (event.button !== 0) return;
      const tab = event.target?.closest?.(".tabbrowser-tab");
      if (tab && !isCopy(tab)) { pressed = tab; pressedAt = Date.now(); }
    };
    let useTimer = null;
    const selected = event => {
      const tab = event.target;
      seen(tab);
      const mode = order(), unit = unitOf(tab);
      if (!inUse() || !folderOf(unit) || !(mode === 2 || mode === 3)) return;
      const picked = tab === pressed && Date.now() - pressedAt < 1500;
      pressed = null;
      if (mode === 2 && !picked && !wheelBusy()) return;
      if (fresh(unit) && !picked) return;
      cancel(useTimer);
      useTimer = later(function moveIfSettled() {
        if (wheelBusy()) { useTimer = later(moveIfSettled, 300); return; }
        if (tab.selected && unit.isConnected) toTop(unit);
      }, picked ? 150 : 700);
    };
    const switchedTo = event => {
      const tab = event.target, from = event.detail?.from;
      if (!bool("links-under-source", true) || !gBrowser.isTab(tab) || !gBrowser.isTab(from)) return;
      const unit = unitOf(tab), anchor = unitOf(from);
      if (!folderOf(unit) || folderOf(unit) !== folderOf(anchor)) return;
      placed.set(unit, Date.now());
      under(unit, anchor);
    };
    const opening = event => {
      const tab = event.target;
      if (tab.owner || tab.openerTab) placed.set(unitOf(tab), Date.now());
      later(() => settleSoon(folderOf(tab)), 600);
    };
    const grouped = event => { if (!arranging) settleSoon(folderOf(event.target)); };
    let titleTimer = null;
    const retitled = event => {
      if (order() !== 4 && order() !== 5) return;
      if (!event.detail?.changed?.some(c => c === "label" || c === "image")) return;
      cancel(titleTimer);
      titleTimer = later(() => settleSoon(folderOf(event.target)), 800);
    };

    const wheelKey = () => ({ 1: "shiftKey", 2: "altKey" })[num("wheel-switch-key", 1)] || null;
    let wheelUntil = 0, wheelCarry = 0, keyHeld = false;
    const wheelBusy = () => keyHeld || Date.now() < wheelUntil;
    function wheel(event) {
      const key = wheelKey();
      if (!key || !event[key] || event.ctrlKey || event.metaKey || (key === "shiftKey" ? event.altKey : event.shiftKey)) return;
      const hit = event.originalTarget?.nodeType === 1 ? event.originalTarget : event.originalTarget?.parentElement;
      if (!gNavToolbox.contains(hit) || !hit.closest?.("#tabbrowser-tabs, zen-workspace, #zen-essentials") || isCopy(hit)) return;
      const delta = event.deltaY || event.deltaX;
      if (!delta) return;
      event.preventDefault(); event.stopPropagation();
      keyHeld = true; wheelUntil = Date.now() + 700;
      let steps = 0;
      if (event.deltaMode === event.DOM_DELTA_PIXEL) {
        wheelCarry += delta;
        steps = Math.trunc(wheelCarry / 48);
        wheelCarry -= steps * 48;
      } else steps = Math.sign(delta);
      if (!steps) return;
      const items = gBrowser.tabContainer.ariaFocusableItems?.filter(el => gBrowser.isTab(el)) ?? gBrowser.visibleTabs;
      const peek = window.Peekflow, from = peek?.previewing?.() ?? gBrowser.selectedTab;
      const at = items.indexOf(from);
      const next = items[Math.max(0, Math.min(items.length - 1, (at < 0 ? 0 : at) + steps))];
      if (!next || next === from) return;
      if (next === gBrowser.selectedTab) { peek?.endPreview?.(); return; }
      if (peek?.previewSwitch?.(next)) return;
      gBrowser.selectedTab = next;
    }
    const released = event => {
      const key = wheelKey();
      if (!keyHeld || (key === "shiftKey" ? event.key !== "Shift" : event.key !== "Alt")) return;
      keyHeld = false; wheelCarry = 0;
      if (key === "altKey") event.preventDefault();
    };
    const blurred = () => { keyHeld = false; wheelCarry = 0; };

    const prefs = { observe: settleAll };
    Services.prefs.addObserver(PREFIX + "folder-order", prefs);
    window.addEventListener("TabOpen", opened, true);
    window.addEventListener("TabOpen", opening, true);
    window.addEventListener("SSTabRestoring", restoring, true);
    window.addEventListener("TabGrouped", grouped, true);
    window.addEventListener("TabAttrModified", retitled, true);
    window.addEventListener("ZzRouterSwitchedTo", switchedTo, true);
    for (const type of DOT_EVENTS) window.addEventListener(type, dotsSoon, true);
    gBrowser.tabContainer.addEventListener("TabSelect", selected);
    gNavToolbox.addEventListener("mousedown", press, true);
    window.addEventListener("wheel", wheel, { capture: true, passive: false });
    window.addEventListener("keyup", released, true);
    window.addEventListener("blur", blurred);
    seen(gBrowser.selectedTab);
    settleAll();
    return { cleanup() {
      retired = true;
      for (const t of timers) clearTimeout(t); timers.clear();
      changes.disconnect();
      try { Services.prefs.removeObserver(PREFIX + "folder-order", prefs); } catch {}
      window.removeEventListener("TabOpen", opened, true);
      window.removeEventListener("TabOpen", opening, true);
      window.removeEventListener("SSTabRestoring", restoring, true);
      window.removeEventListener("TabGrouped", grouped, true);
      window.removeEventListener("TabAttrModified", retitled, true);
      window.removeEventListener("ZzRouterSwitchedTo", switchedTo, true);
      for (const type of DOT_EVENTS) window.removeEventListener(type, dotsSoon, true);
      gBrowser.tabContainer.removeEventListener("TabSelect", selected);
      gNavToolbox.removeEventListener("mousedown", press, true);
      window.removeEventListener("wheel", wheel, true);
      window.removeEventListener("keyup", released, true);
      window.removeEventListener("blur", blurred);
      for (const el of document.querySelectorAll("[zzgf-unseen], [zzgf-has-unseen]")) { el.removeAttribute("zzgf-unseen"); el.removeAttribute("zzgf-has-unseen"); }
    } };
  }

  function startCollapsedVisibility() {
    const groupsSelector = "tab-group:not([split-view-group]), zen-folder";
    const collapsedSelector = "tab-group[collapsed]:not([split-view-group]), zen-folder[collapsed]";
    const tabSelector = ".tabbrowser-tab:not(zen-library *)";
    const marker = "zzgf-visible";
    const lastTabs = new WeakMap();
    const opened = new WeakMap();
    let openOrder = 0;
    const open = tab => tab.isOpen && !tab.hasAttribute("zen-empty-tab");
    let queued = false, retired = false, membershipDirty = true, allDirty = true;
    let members = new Map();
    const affected = new Set();
    const stayed = new WeakSet();

    const prototypes = [customElements.get("tabbrowser-tab").prototype,
      customElements.get("tab-group").prototype];
    const originals = prototypes.map(proto => Object.getOwnPropertyDescriptor(proto, "visible"));
    const getters = prototypes.map((_proto, index) => function() {
      if (!index && this.hasAttribute("zzgf-idle-hidden") && !this.selected && !this.multiselected) return false;
      const parent = index ? this.parentElement : this;
      if (!parent?.closest(collapsedSelector)) return originals[index].get.call(this);
      if (!index && (!open(this) || this.hidden)) return false;
      if (!index && (this.selected || this.multiselected)) return true;
      const pins = gZenWorkspaces.activeWorkspaceElement;
      if (this.pinned && pins?.hasCollapsedPinnedTabs && (index ||
          (!this.hasAttribute("zen-essential") && !pins.collapsiblePins.activeTabs?.includes(this)))) return false;
      return index ? !!this.querySelector(`${tabSelector}[${marker}]`) : this.hasAttribute(marker);
    });
    prototypes.forEach((proto, i) => Object.defineProperty(proto, "visible", { ...originals[i], get: getters[i] }));

    function sync() {
      if (membershipDirty) {
        members = new Map([...document.querySelectorAll(groupsSelector)].filter(g => !isCopy(g))
          .map(g => [g, g.tabs.filter(open)]));
        membershipDirty = false;
      }
      const targets = new Set(allDirty ? document.querySelectorAll(tabSelector) : affected);
      for (const tab of targets) for (const peer of tab.splitview?.tabs ||
        (tab.group?.hasAttribute("split-view-group") ? tab.group.tabs : [])) targets.add(peer);
      const chains = list => [...new Set(list.flatMap(tab => {
        const chain = []; for (let g = tab.group; g; g = g.group) chain.push(g); return chain;
      }))];
      let tabs = [...targets];
      const retained = new Set();
      let groups = allDirty ? [...members.keys()] : chains(tabs);
      const limit = Math.max(0, num("collapse-loaded-limit", 3));
      if (limit && !allDirty) {
        for (const group of groups) if (group.collapsed) for (const tab of members.get(group) || []) targets.add(tab);
        tabs = [...targets];
        groups = chains(tabs);
      }
      const keepLast = bool("collapse-keep-last-used", true);
      const seen = new Map();
      const seenAt = tab => { if (!seen.has(tab)) seen.set(tab, tab.lastSeenActive); return seen.get(tab); };
      for (const group of groups) {
        const groupTabs = members.get(group) || [];
        let last = lastTabs.get(group);
        if (!groupTabs.includes(last)) last = null;
        if (allDirty || !last) for (const tab of groupTabs) {
          if (!last || tab.selected || (!last.selected && seenAt(tab) > seenAt(last))) last = tab;
        }
        lastTabs.set(group, last);
        if (last && keepLast) retained.add(last);
      }
      const kept = tab => retained.has(tab) || tab.selected || tab.multiselected;
      const shown = new Set(tabs.filter(tab => open(tab) && !tab.hidden && tab.group &&
        (!tab.hasAttribute("zzgf-idle-hidden") || tab.selected || tab.multiselected) &&
        (kept(tab) || (!tab.hasAttribute("pending") && !tab.hasAttribute("discarded")) ||
          stayed.has(tab))));
      if (limit) {
        const byFolder = new Map();
        for (const tab of shown) {
          const folder = tab.closest(collapsedSelector);
          if (!folder || tab.hasAttribute("zzgf-page-tab")) continue;
          if (!byFolder.has(folder)) byFolder.set(folder, new Map());
          const rows = byFolder.get(folder);
          const key = tab.splitview || (tab.group.hasAttribute("split-view-group") ? tab.group : tab);
          if (!rows.has(key)) rows.set(key, { tabs: [], forced: false, time: 0, order: 0 });
          const row = rows.get(key), added = opened.get(tab);
          row.tabs.push(tab);
          row.forced ||= kept(tab);
          row.time = Math.max(row.time, seenAt(tab), added?.time ?? 0);
          row.order = Math.max(row.order, added?.order ?? 0);
        }
        for (const rows of byFolder.values()) {
          if (rows.size <= limit) continue;
          const rest = [...rows.values()].filter(row => !row.forced);
          const slots = Math.max(0, limit - (rows.size - rest.length));
          rest.sort((a, b) => b.time - a.time || b.order - a.order);
          for (const row of rest.slice(slots)) for (const tab of row.tabs) shown.delete(tab);
        }
      }
      for (const tab of shown) {
        if (tab.group.hasAttribute("split-view-group")) {
          for (const peer of tab.group.tabs) if (open(peer) && !peer.hidden) shown.add(peer);
        }
      }
      for (const tab of tabs) {
        const show = shown.has(tab), wasShown = tab.hasAttribute(marker);
        if (show !== wasShown) tab.toggleAttribute(marker, show);
        if (tab.closest(collapsedSelector) || wasShown) {
          const target = tab.splitview ?? tab;
          const accessible = tab.splitview ? tab.splitview.tabs.some(peer => shown.has(peer)) : show;
          if (accessible || !tab.closest(collapsedSelector)) target.removeAttribute("aria-hidden");
          else target.setAttribute("aria-hidden", "true");
        }
      }
      affected.clear(); allDirty = false;
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
    }
    function changed(event) {
      if (isCopy(event?.target)) return;
      if (event?.type === "TabOpen") opened.set(event.target, { time: Date.now(), order: ++openOrder });
      if (event?.type === "TabSelect" || event?.type === "SSTabRestoring" || event?.type === "SSTabRestored") opened.delete(event.target);
      if (event?.type === "TabSelect") {
        for (const tab of [event.target, event.detail?.previousTab]) {
          if (!tab) continue;
          affected.add(tab);
          for (let group = tab.group; group; group = group.group) {
            const previous = lastTabs.get(group);
            if (previous) affected.add(previous);
            if (tab === event.target && !group.hasAttribute("split-view-group")) lastTabs.set(group, tab);
          }
        }
      } else if (event?.type !== "rows") {
        if (event?.type === "TabGroupCollapse" && event.target?.tabs) for (const tab of event.target.tabs) stayed.delete(tab);
        allDirty = true;
        if (!event || ["TabOpen", "TabClose", "TabGrouped", "TabUngrouped", "FolderGrouped", "FolderUngrouped",
          "TabGroupRemovedFromDOM"].includes(event.type)) membershipDirty = true;
      }
      if (queued || retired) return;
      queued = true;
      queueMicrotask(() => { queued = false; if (!retired) sync(); });
    }
    const events = ["TabOpen", "TabSelect", "TabGroupCollapse", "TabGroupExpand", "TabGrouped", "TabUngrouped",
      "TabGroupRemovedFromDOM", "FolderGrouped", "FolderUngrouped",
      "TabClose", "SSTabRestoring", "SSTabRestored"];
    for (const event of events) window.addEventListener(event, changed, true);
    const keepLastPref = PREFIX + "collapse-keep-last-used";
    const keepLastChanged = () => { for (const tab of document.querySelectorAll(tabSelector)) stayed.delete(tab); changed(); };
    Services.prefs.addObserver(keepLastPref, keepLastChanged);
    const limitPref = PREFIX + "collapse-loaded-limit", limitChanged = () => { allDirty = true; changed(); };
    Services.prefs.addObserver(limitPref, limitChanged);
    const observer = new MutationObserver(records => {
      for (const { attributeName, target } of records) {
        if (attributeName !== "aria-hidden" || target.getAttribute("aria-hidden") !== "true" ||
            !target.closest(collapsedSelector)) continue;
        const rows = target.matches(tabSelector) ? [target] : target.matches("tab-split-view-wrapper") ? target.tabs : null;
        if (rows && [...rows].some(tab => tab.hasAttribute(marker) && tab.visible)) target.removeAttribute("aria-hidden");
      }
      const relevant = records.filter(record => record.attributeName !== "aria-hidden" && record.target.matches(tabSelector));
      if (!relevant.length) return;
      for (const record of relevant) {
        const tab = record.target;
        affected.add(tab);
        if (!record.attributeName || record.attributeName === "pending" || record.attributeName === "discarded") {
          const unloaded = tab.hasAttribute("pending") || tab.hasAttribute("discarded");
          if (unloaded && tab.hasAttribute(marker)) stayed.add(tab); else if (!unloaded) stayed.delete(tab);
        }
      }
      changed({ type: "rows" });
    });
    observer.observe(gBrowser.tabContainer, { subtree: true, attributes: true,
      attributeFilter: ["pending", "discarded", "hidden", "multiselected", "zzgf-idle-hidden", "zzgf-page-tab", "aria-hidden"] });

    const groupProto = customElements.get("tab-group").prototype;
    const nativeCollapsed = Object.getOwnPropertyDescriptor(groupProto, "collapsed");
    let automatic = 0;
    const keptFolded = new WeakSet();
    const keepFolded = { ...nativeCollapsed, set(value) {
      if (!value && automatic && this.collapsed && !this.hasAttribute("split-view-group")) {
        keptFolded.add(this);
        changed({ type: "state" });
        return;
      }
      nativeCollapsed.set.call(this, value);
    } };
    const holds = !!(nativeCollapsed?.configurable && nativeCollapsed.set);
    if (holds) Object.defineProperty(groupProto, "collapsed", keepFolded);
    const unwraps = [];
    const wrap = (owner, name, after = result => result) => {
      if (!holds || typeof owner?.[name] !== "function") return;
      const own = Object.prototype.hasOwnProperty.call(owner, name), original = owner[name];
      const wrapper = function (...args) {
        automatic++;
        try { return after(original.apply(this, args), args); } finally { automatic--; }
      };
      owner[name] = wrapper;
      unwraps.push(() => {
        if (owner[name] !== wrapper) return;
        if (own) owner[name] = original; else delete owner[name];
      });
    };
    wrap(gBrowser, "addTab");
    wrap(window.gZenFolders, "on_TabGrouped");
    wrap(window.gZenFolders, "animateSelect", (result, [group]) => {
      if (!keptFolded.has(group)) return result;
      keptFolded.delete(group);
      return Promise.resolve(false);
    });

    sync();
    return () => {
      retired = true;
      for (const unwrap of unwraps) unwrap();
      if (Object.getOwnPropertyDescriptor(groupProto, "collapsed")?.set === keepFolded.set) {
        Object.defineProperty(groupProto, "collapsed", nativeCollapsed);
      }
      observer.disconnect();
      try { Services.prefs.removeObserver(keepLastPref, keepLastChanged); } catch {}
      try { Services.prefs.removeObserver(limitPref, limitChanged); } catch {}
      for (const event of events) window.removeEventListener(event, changed, true);
      prototypes.forEach((proto, i) => {
        if (Object.getOwnPropertyDescriptor(proto, "visible").get === getters[i]) {
          Object.defineProperty(proto, "visible", originals[i]);
        }
      });
      for (const tab of document.querySelectorAll(`${tabSelector}[${marker}]`)) {
        tab.removeAttribute(marker);
        const target = tab.splitview ?? tab;
        if (tab.group?.collapsed && !(tab.splitview?.tabs ?? [tab]).some(t => t.selected)) {
          target.setAttribute("aria-hidden", "true");
        }
      }
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
    };
  }

  function toggleSubgroups(event) {
    if (pageHeaderClick?.(event)) return;
    if (event.button !== 0 || event.defaultPrevented || event.target.closest?.(
      "button, toolbarbutton, input, textarea, a, [contenteditable], .tab-close-button, .tab-reset-button, .tab-group-folder-button, .group-marker")) return;
    const group = event.target.closest?.(".tab-group-label-container")?.parentElement;
    const selector = "tab-group, zen-folder";
    if (!group?.matches(selector) || group.hasAttribute("split-view-group") ||
        group.parentElement?.closest(selector) || isCopy(group)) return;
    const children = [...group.querySelectorAll(selector)].filter(child => !child.hasAttribute("split-view-group") &&
      child.parentElement?.closest(selector) === group);
    if (!children.length) return;
    event.preventDefault();
    event.stopPropagation();
    const collapse = children.some(child => !child.collapsed);
    for (const child of children.reverse()) child.collapsed = collapse;
    group.collapsed = false;
    gBrowser.tabGroupMenu.close();
  }

  const gutterOf = el => el?.classList?.contains("tab-group-container") &&
    el.parentElement?.matches("tab-group:not([split-view-group]), zen-folder") ? el : null;
  function folderBox(gutter) {
    let g = gutter.parentElement;
    for (let up; (up = g.parentElement?.closest("tab-group")); ) g = up;
    return g.tagName === "tab-group" && !g.hasAttribute("split-view-group")
      ? g.querySelector(":scope > .tab-group-container") : null;
  }
  const currentTab = () => window.Peekflow?.previewing?.() ?? gBrowser.selectedTab;
  const CURRENT = ".tabbrowser-tab:is([selected]:not([zzpeek-away]), [visuallyselected])";
  function boxRows(box, selector) {
    const rows = new Set();
    for (const el of box.querySelectorAll(selector)) rows.add(el.closest?.("tab-group[split-view-group]") ?? el);
    return rows;
  }
  function rowStops(box) {
    const top = box.getBoundingClientRect().top - box.scrollTop;
    const stops = new Set([0]);
    for (const row of boxRows(box, ".tabbrowser-tab, .tab-group-label-container, .zzgf-idle-row")) {
      const r = row.getBoundingClientRect();
      if (r.height) stops.add(Math.round(restTop(row, r) - top - (parseFloat(getComputedStyle(row).marginTop) || 0)));
    }
    return [...stops].sort((a, b) => a - b);
  }
  function restTop(row, r) {
    const held = row.matches?.(".tabbrowser-tab[split-view]") ? row.closest("tab-group[split-view-group]") : row;
    if (!held?.matches?.(`${CURRENT}, tab-group[split-view-group]`) ||
        getComputedStyle(held).position !== "sticky") return r.top;
    const px = (el, side) => parseFloat(getComputedStyle(el)[side]) || 0;
    const inside = held === row ? 0 : r.top - held.getBoundingClientRect().top;
    for (let prev = held.previousElementSibling; prev; prev = prev.previousElementSibling) {
      const p = prev.getBoundingClientRect();
      if (p.height) return p.bottom + px(prev, "marginBottom") + px(held, "marginTop") + inside;
    }
    const parent = held.parentElement;
    return parent ? parent.getBoundingClientRect().top + px(parent, "paddingTop") + px(parent, "borderTopWidth") + px(held, "marginTop") + inside : r.top;
  }
  const shares = new WeakMap();
  const prefCap = box => parseFloat(getComputedStyle(box).getPropertyValue("--zzgf-box-cap")) || Infinity;
  function rowsCap(box, ends) {
    const parent = box.querySelector(":scope > :is(tab-group, zen-folder):not([split-view-group])");
    const limit = parent ? num("parent-folder-rows", 0) : num("folder-rows", 5);
    return limit > 0 && limit < ends.length ? ends[limit] : Infinity;
  }
  function measureBox(box) {
    const end = box.scrollHeight;
    const stops = rowStops(box), ends = [...stops, end];
    const cap = Math.max(Math.min(shares.get(box) ?? prefCap(box), rowsCap(box, ends)), ends[Math.min(3, ends.length - 1)]);
    if (end <= cap) return null;
    const last = stops.find(y => end - y <= cap) ?? end - cap;
    const positions = stops.filter(y => y < last).concat(last);
    const fitAt = y => ends.filter(e => e > y && e - y <= cap).reduce((a, e) => Math.max(a, e - y), 0);
    return { positions, fitAt };
  }
  function releaseBox(box) {
    for (const v of ["fit", "scroll"]) box.style.removeProperty("--zzgf-box-" + v);
    markEdges(box, false);
  }
  const measures = new Map();
  let measureTimer = null;
  const forgetMeasures = () => { measures.clear(); clearTimeout(measureTimer); measureTimer = null; };
  function gestureMeasure(box) {
    clearTimeout(measureTimer);
    measureTimer = setTimeout(forgetMeasures, 400);
    if (!measures.has(box)) measures.set(box, measureBox(box));
    return measures.get(box);
  }
  function shareList(host) {
    const port = host.scrollbox, boxes = topBoxes(host);
    if (!port || !boxes.length) return;
    const pad = parseFloat(getComputedStyle(port).paddingTop) || 0;
    const top = port.getBoundingClientRect().top - port.scrollTop + pad;
    let end = top;
    for (const row of host.querySelectorAll(":scope > * > :not(tab-group), :scope > * > tab-group > *")) {
      const r = row.getBoundingClientRect();
      if (r.height) end = Math.max(end, r.bottom);
    }
    const used = boxes.reduce((a, b) => a + b.getBoundingClientRect().height, 0);
    const empty = host.parentElement?.querySelector(":scope > .zen-workspace-empty-space");
    const strip = Services.prefs.getBoolPref("zen.view.draggable-sidebar", false)
      ? parseFloat(getComputedStyle(host).getPropertyValue("--tab-min-height")) || 36 : 0;
    let room = port.clientHeight + (empty?.getBoundingClientRect().height || 0) - pad - strip - 1 - (end - top - used);
    const want = boxes.map(b => Math.min(b.scrollHeight, prefCap(b), rowsCap(b, [...rowStops(b), b.scrollHeight])));
    const order = boxes.map((_, i) => i).sort((a, b) => want[a] - want[b]);
    order.forEach((i, k) => {
      const share = Math.max(0, Math.min(want[i], room / (order.length - k)));
      shares.set(boxes[i], share);
      room -= share;
    });
  }
  const nearest = (list, y) => list.reduce((a, b) => Math.abs(b - y) < Math.abs(a - y) ? b : a);
  const glides = new Map();
  const setTops = new WeakMap();
  let motionQuery = null;
  const reducedMotion = () => (motionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)")).matches;
  function scrollBox(box, to, instant, measured) {
    instant ||= reducedMotion();
    if (!instant && glides.get(box)?.to === to) return;
    if (!instant && !glides.has(box) &&
        Math.abs(Math.max(0, Math.min(to, box.scrollHeight - box.clientHeight)) - box.scrollTop) < 0.5) instant = true;
    cancelAnimationFrame(glides.get(box)?.raf);
    glides.delete(box);
    if (measured) box.style.setProperty("--zzgf-box-fit", measured.fitAt(to) + "px");
    let max;
    const set = y => {
      box.scrollTop = y;
      const top = box.scrollTop;
      setTops.set(box, top);
      box.style.setProperty("--zzgf-box-scroll", top + "px");
      markEdges(box, true, max);
    };
    if (instant) { set(to); return; }
    max = box.scrollHeight - box.clientHeight;
    const from = box.scrollTop, start = performance.now(), ms = 240;
    const step = now => {
      const k = Math.min(1, (now - start) / ms);
      set(from + (to - from) * (1 - (1 - k) ** 3));
      if (k < 1) glides.set(box, { to, raf: requestAnimationFrame(step) }); else glides.delete(box);
    };
    glides.set(box, { to, raf: requestAnimationFrame(step) });
  }
  function markEdges(box, scrolls, max) {
    if (scrollItems.size) pruneScrollItems();
    if (scrolls) max ??= box.scrollHeight - box.clientHeight;
    scrolls &&= max > 0.5;
    const y = scrolls ? box.scrollTop : 0;
    box.toggleAttribute("zzgf-more-above", scrolls && y > 0.5);
    box.toggleAttribute("zzgf-more-below", scrolls && y < max - 0.5);
    box.toggleAttribute("zzgf-glow", scrolls);
    lightSoon();
    outSoon(box);
  }
  const outBoxes = new Set();
  let outTimer = null;
  function outSoon(box) {
    outBoxes.add(box);
    clearTimeout(outTimer);
    outTimer = setTimeout(() => { outTimer = null; for (const b of outBoxes) markOut(b); outBoxes.clear(); }, 90);
  }
  function markOut(box) {
    const header = box.parentElement?.querySelector?.(":scope > .tab-group-label-container");
    if (!header?.matches?.(".tab-group-label-container")) return;
    let chip = header.querySelector(":scope > .zzgf-out");
    const drop = () => { chip?.remove(); header.style.removeProperty("--zzgf-out-room"); };
    if (!box.isConnected || !header || !box.hasAttribute("zzgf-glow") || box.parentElement.collapsed) { drop(); return; }
    const view = box.getBoundingClientRect();
    let above = 0, below = 0;
    for (const row of boxRows(box, ".tabbrowser-tab, .tab-group-label-container")) {
      const r = row.getBoundingClientRect();
      if (!r.height) continue;
      if (row.matches(CURRENT) || row.querySelector?.(`:scope > .tab-group-container > ${CURRENT}`)) continue;
      if (r.bottom <= view.top + 1) above++; else if (r.top >= view.bottom - 1) below++;
    }
    if (!above && !below) { drop(); return; }
    if (!chip) {
      chip = document.createElementNS(HTML, "span");
      chip.className = "zzgf-out";
      let pressed = null;
      chip.addEventListener("mousedown", event => { event.stopPropagation(); pressed = event.target.closest?.("button")?.dataset.dir ?? null; });
      chip.addEventListener("click", event => {
        event.preventDefault(); event.stopPropagation();
        const dir = pressed ?? event.target.closest?.("button")?.dataset.dir;
        pressed = null;
        if (dir) pageFolder(box, dir);
      });
      for (const dir of ["up", "down"]) {
        const b = document.createElementNS(HTML, "button");
        b.type = "button"; b.className = "zzgf-out-" + dir; b.dataset.dir = dir; b.tabIndex = -1;
        chip.appendChild(b);
      }
      header.appendChild(chip);
    }
    const [up, down] = chip.children;
    const set = (b, n, arrow, where) => {
      const text = n ? arrow + n : "";
      if (b.textContent !== text) b.textContent = text;
      b.hidden = !n;
      b.title = n ? `${n} more ${where}` : "";
    };
    set(up, above, "\u2191", "above"); set(down, below, "\u2193", "below");
    const room = Math.ceil(chip.getBoundingClientRect().width) + 6 + "px";
    if (header.style.getPropertyValue("--zzgf-out-room") !== room) header.style.setProperty("--zzgf-out-room", room);
  }

  function canScroll(box, dir) {
    return !!box?.isConnected && !isCopy(box) && bool("connector-scroll", true) &&
      !box.parentElement.collapsed && (dir === "up" ? box.scrollTop > 0.5 : box.scrollTop < box.scrollHeight - box.clientHeight - 0.5);
  }
  function pageFolder(box, dir) {
    if (!canScroll(box, dir)) return;
    const measured = measureBox(box);
    if (!measured) { releaseBox(box); return; }
    showWhere(box, true);
    const from = glides.get(box)?.to ?? box.scrollTop, down = dir === "down";
    const ahead = measured.positions.filter(y => down ? y > from + 0.5 : y < from - 0.5);
    if (ahead.length) scrollBox(box, nearest(ahead, from + (down ? 1 : -1) * box.clientHeight), false, measured);
  }
  const scrollItems = new Set();
  function pruneScrollItems() {
    for (const item of scrollItems) {
      if (!item.isConnected || item.zzgfEligible()) continue;
      const popup = item.closest("menupopup, panel"), focused = document.activeElement === item;
      item.remove(); scrollItems.delete(item);
      if (focused) ([...popup.querySelectorAll("menuitem, toolbarbutton")].find(n => !n.hidden && !n.disabled) || popup.anchorNode)?.focus();
    }
  }
  function scrollMenu(event) {
    const menu = groupMenu(event.target);
    if (!menu) return;
    for (const item of scrollItems) item.remove(); scrollItems.clear();
    const { group, parent, panel } = menu;
    if (parent && !panel) pruneFolderLook(parent);
    if (!group?.isConnected || isCopy(group) || !parent) return;
    const box = group.querySelector(":scope > .tab-group-container");
    for (const dir of ["up", "down"]) {
      if (!canScroll(box, dir)) continue;
      const item = menuItem(panel ? parent : folderLook(parent), panel, "scroll-folder-" + dir, "Scroll folder " + dir, () => { if (item.zzgfEligible()) pageFolder(box, dir); });
      item.zzgfEligible = () => group.isConnected && group.contains(box) && canScroll(box, dir);
      scrollItems.add(item);
    }
  }

  const LOADED = ".tabbrowser-tab:not([pending], [discarded], [zen-empty-tab])";
  const listPorts = new Set();
  let listFrame = 0;
  const through = (top, height, vt, vh) => Math.min(1, Math.max(0, height > vh
    ? (vt - top) / (height - vh)
    : (vt + vh - top - height) / Math.max(vh - height, 1)));
  const past = (r, v) => r.height > v.height ? through(r.top, r.height, v.top, v.height) * r.height
    : Math.min(r.height, Math.max(0, v.top - r.top));
  const scrolled = new WeakSet();
  const roams = box => scrolled.has(box);
  function showWhere(box, where) {
    if (!box || scrolled.has(box) === where) return;
    if (where) scrolled.add(box); else scrolled.delete(box);
    lightSoon();
  }
  function asTab(hit) {
    if (hit?.closest?.(".tabbrowser-tab")) return true;
    const body = hit?.closest?.(bodySelector), box = body && folderBox(body);
    return !!box && hit.closest("tab-group, zen-folder") !== box.parentElement;
  }
  let pointFrame = 0, pointEvent = null, pointX = NaN, pointY = NaN;
  let pointTab = null, startTab = null;
  function pointAt(event) {
    if (event.screenX === pointX && event.screenY === pointY) return;
    pointX = event.screenX; pointY = event.screenY;
    const tab = event.target.closest?.(".tabbrowser-tab") ?? null;
    if (tab !== pointTab) startTab = pointTab = tab;
    pointEvent = event;
    pointFrame ||= requestAnimationFrame(() => {
      pointFrame = 0;
      const ev = pointEvent, hit = ev.target;
      if (!hit?.closest || !gBrowser.tabContainer.contains(hit)) return;
      const body = hit.closest(bodySelector);
      if (body && asTab(hit)) showWhere(folderBox(body), false);
      else if (!hit.closest(".tab-group-label-container, toolbarbutton, button")) showWhere(boxAt(ev, hit), true);
    });
  }
  let tabFacts = new WeakMap();
  function recentTab(group) {
    if (tabFacts.has(group)) return tabFacts.get(group);
    let best = null;
    for (const t of group.querySelectorAll(LOADED)) if (!best || t.lastAccessed > best.lastAccessed) best = t;
    tabFacts.set(group, best);
    return best;
  }
  const gliding = new Set();
  let glideTimer = null;
  const endGlides = () => { for (const c of gliding) c.toggleAttribute("zzgf-glide", false); gliding.clear(); };
  function placeOf(container, tab) {
    const folded = container.parentElement?.hasAttribute("collapsed");
    const rows = [...container.children].filter(n => n.matches?.(".tabbrowser-tab, tab-group, zen-folder") && !n.hidden &&
      (!folded || n.hasAttribute("zzgf-visible") || !!n.querySelector?.("[zzgf-visible]")));
    const i = rows.findIndex(n => n === tab || n.contains(tab));
    return i < 0 ? null : rows.length > 1 ? i / (rows.length - 1) : 0;
  }
  function lightLists() {
    listFrame = 0;
    const glow = bool("scroll-glow", true);
    const sel = glow && num("glow-follows", 1) === 1 ? currentTab() : null;
    const lit = [];
    const shown = document.querySelectorAll("zen-workspace[active] arrowscrollbox");
    for (const host of shown.length ? shown : document.querySelectorAll("zen-workspace arrowscrollbox")) {
      const port = host.scrollbox;
      if (!port) continue;
      const view = port.getBoundingClientRect();
      for (const box of topBoxes(host)) {
        const b = box.getBoundingClientRect(), on = glow && b.height > 0, rails = [];
        if (on) {
          const own = box.hasAttribute("zzgf-glow"), roam = roams(box);
          const max = box.scrollHeight - box.clientHeight, holds = sel && box.contains(sel);
          const t = own ? !roam && holds && sel : holds ? sel : sel && recentTab(box.parentElement);
          rails.push({ c: box, r: b, v: own ? b : view, roam, place: t ? placeOf(box, t) : null,
            own: own ? box.scrollTop / max * box.clientHeight : null });
          for (const c of box.querySelectorAll(bodySelector)) {
            const g = c.parentElement, t = sel && (g.contains(sel) ? sel : recentTab(g));
            rails.push({ c, r: c.getBoundingClientRect(), v: own ? b : view, sub: true, place: t ? placeOf(c, t) : null });
          }
        }
        lit.push([box, on, rails]);
      }
    }
    for (const [box, on, rails] of lit) {
      box.toggleAttribute("zzgf-list-glow", on);
      for (const { c, r, v, sub, roam, place, own } of rails) {
        const at = place != null ? place * r.height
          : sub ? (sel ? 0 : past(r, v))
          : own != null ? own
          : !sel && (roam || recentTab(c.parentElement)) ? through(r.top, r.height, v.top, v.height) * r.height : 0;
        const px = at + "px", was = parseFloat(c.style.getPropertyValue("--zzgf-glow"));
        if (c.style.getPropertyValue("--zzgf-glow") === px) continue;
        if (!reducedMotion() && Math.abs(at - was) > 12) { c.toggleAttribute("zzgf-glide", true); gliding.add(c); clearTimeout(glideTimer); glideTimer = setTimeout(endGlides, 320); }
        c.style.setProperty("--zzgf-glow", px);
      }
    }
  }
  const lightSoon = () => { listFrame ||= requestAnimationFrame(lightLists); };
  const onListScroll = () => { if (num("glow-follows", 1) !== 1) lightSoon(); };
  function watchLists() {
    for (const host of document.querySelectorAll("zen-workspace arrowscrollbox")) {
      const port = host.scrollbox;
      if (!port || listPorts.has(port)) continue;
      port.addEventListener("scroll", onListScroll, { passive: true });
      listPorts.add(port);
    }
    lightSoon();
  }
  let countsDirty = true;
  const folderStatus = new WeakMap();
  function countTabs() {
    if (!countsDirty) return;
    countsDirty = false;
    const groups = [...document.querySelectorAll("tab-group:not([split-view-group]), zen-folder")].filter(g => !isCopy(g));
    const totals = new Map(groups.map(g => [g, { loaded: 0, total: 0, playing: 0 }]));
    for (const tab of document.querySelectorAll(".tabbrowser-tab:not(zen-library *)")) {
      if (tab.closing || tab.hasAttribute("zen-empty-tab")) continue;
      for (let g = tab.group; g; g = g.parentElement?.closest("tab-group, zen-folder")) {
        const n = totals.get(g);
        if (!n) continue;
        n.total++;
        if (!tab.hasAttribute("pending") && !tab.hasAttribute("discarded")) n.loaded++;
        if (tab.hasAttribute("soundplaying")) n.playing++;
      }
    }
    const on = bool("hover-count", true);
    for (const [g, n] of totals) {
      folderStatus.set(g, n);
      const header = g.labelContainerElement;
      if (!header) continue;
      const text = `${n.loaded}/${n.total} loaded${n.playing ? ` · ${n.playing} playing` : ""}`;
      const put = (el, name) => { if (el && el.getAttribute(name) !== text) el.setAttribute(name, text); };
      put(header, "tooltiptext"); put(header, "aria-description"); put(g.labelElement, "aria-description");
      let badge = header.querySelector(":scope > .zzgf-count");
      if (!on || g.isZenFolder) { badge?.remove(); continue; }
      badge ??= decorSpan(header, "zzgf-count");
      const figures = `${n.loaded}/${n.total}`;
      if (badge.textContent !== figures) {
        badge.textContent = figures;
        header.style.setProperty("--zzgf-count-len", figures.length);
      }
    }
  }
  let countTimer = null;
  function onStatusEvent(event) {
    const changed = event.detail?.changed;
    if (changed?.some(name => name === "pending" || name === "discarded")) { countsDirty = true; fitSoon(); }
    else if (changed?.includes("soundplaying")) {
      countsDirty = true;
      countTimer ??= setTimeout(() => { countTimer = null; countTabs(); }, 150);
    }
  }
  const settles = new Map();
  const stopScrolling = (boxes = new Set([...glides.keys(), ...settles.keys()])) => {
    for (const box of boxes) {
      cancelAnimationFrame(glides.get(box)?.raf);
      clearTimeout(settles.get(box));
      glides.delete(box); settles.delete(box);
    }
  };
  const topBoxes = (root = document) => [...root.querySelectorAll("tab-group:not([split-view-group]) > .tab-group-container")]
    .filter(box => !box.parentElement.parentElement?.closest("tab-group") && !isCopy(box));
  const hitOf = event => document.elementFromPoint(event.clientX, event.clientY);
  const bodySelector = "tab-group:not([split-view-group]) > .tab-group-container";
  function boxAt(event, hit = hitOf(event)) {
    const body = gutterOf(hit) || hit?.closest?.(bodySelector);
    if (body) return folderBox(body);
    if (hit?.closest?.(".tabbrowser-tab, .tab-group-label-container, toolbarbutton, button")) return null;
    const workspace = hit?.closest?.("zen-workspace");
    if (!workspace) return null;
    for (const box of topBoxes(workspace)) {
      const r = box.getBoundingClientRect();
      if (event.clientY >= r.top && event.clientY < r.bottom &&
          event.clientX < r.left + (parseFloat(getComputedStyle(box).paddingLeft) || 0)) return box;
    }
    return null;
  }
  function scrollFolder(event, hit) {
    const box = boxAt(event, hit);
    if (!box || box.scrollHeight <= box.clientHeight) return false;
    const measured = gestureMeasure(box);
    if (!measured) { releaseBox(box); return false; }
    const { positions } = measured;
    const from = glides.get(box)?.to ?? box.scrollTop;
    if (event.deltaY > 0 ? from >= positions.at(-1) - 0.5 : from <= 0.5) return false;
    event.preventDefault();
    event.stopPropagation();
    showWhere(box, true);
    if (event.deltaMode === event.DOM_DELTA_PIXEL) {
      scrollBox(box, Math.max(0, Math.min(positions.at(-1), box.scrollTop + event.deltaY)), true);
      clearTimeout(settles.get(box));
      settles.set(box, setTimeout(() => { settles.delete(box); scrollBox(box, nearest(positions, box.scrollTop), false, measured); }, 180));
      return true;
    }
    const line = Math.round(parseFloat(getComputedStyle(box).fontSize) * 1.2) || 17;
    const step = event.deltaMode === event.DOM_DELTA_PAGE ? box.clientHeight : line;
    const target = from + event.deltaY * step;
    const ahead = positions.filter(y => event.deltaY > 0 ? y > from + 0.5 : y < from - 0.5);
    scrollBox(box, ahead.length ? nearest(ahead, target) : from, false, measured);
    return true;
  }
  const scrollerOf = el => {
    for (let n = el; n?.nodeType === 1; n = n.parentElement) {
      const s = n.localName === "arrowscrollbox" ? n.scrollbox : n;
      if (s && s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY)) return s;
    }
    return null;
  };
  function scrollHovered(event, hit) {
    let to = scrollerOf(hit);
    const list = document.querySelector("zen-workspace[active] arrowscrollbox")?.scrollbox;
    if (!to && list && event.clientY >= list.getBoundingClientRect().bottom) to = scrollerOf(list);
    if (to === scrollerOf(event.target)) return;
    event.preventDefault();
    if (!to) return;
    const line = Math.round(parseFloat(getComputedStyle(to).fontSize) * 1.2) || 17;
    const unit = event.deltaMode === event.DOM_DELTA_PIXEL ? 1 : event.deltaMode === event.DOM_DELTA_PAGE ? to.clientHeight : line;
    to.scrollBy({ top: event.deltaY * unit, behavior: reducedMotion() || event.deltaMode === event.DOM_DELTA_PIXEL ? "instant" : "smooth" });
  }
  const switching = () => Services.prefs.getBoolPref("toolkit.tabbox.switchByScrolling", false);
  function onWheel(event) {
    if (!event.deltaY || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    const hit = hitOf(event);
    if (!hit || !gNavToolbox.contains(hit)) return;
    if (switching() && asTab(hit)) {
      const start = startTab, overTab = hit.closest(".tabbrowser-tab");
      startTab = null;
      if (overTab && start === overTab && overTab !== gBrowser.selectedTab) {
        event.preventDefault();
        event.stopPropagation();
        gBrowser.selectedTab = overTab;
      }
      return;
    }
    if (bool("connector-scroll", true) && scrollFolder(event, hit)) return;
    if (bool("hover-scroll", true)) scrollHovered(event, hit);
  }
  function planFit(box, keep) {
    const measured = measureBox(box);
    if (!measured) return null;
    const y = box.scrollTop;
    let choices = measured.positions;
    const selected = box.querySelector(".tabbrowser-tab[zzpeek-previewing]") ?? box.querySelector(".tabbrowser-tab[selected]:not([zzpeek-away])");
    const r = selected?.getBoundingClientRect();
    if (r?.height && !keep) {
      const top = restTop(selected, r) - box.getBoundingClientRect().top + y, bottom = top + r.height;
      const showing = choices.filter(p => top >= p && bottom <= p + measured.fitAt(p));
      if (showing.length) choices = showing;
    }
    return { measured, to: nearest(choices, y) };
  }
  function fitBox(box, keep, glide = false) {
    if (glides.has(box) && !glide) return;
    const plan = planFit(box, keep);
    if (plan) scrollBox(box, plan.to, !glide, plan.measured);
    else releaseBox(box);
  }
  function revealSelected(event) {
    if (!event.target.closest?.('.zen-workspace-scroll-to-tab') ||
        !Services.prefs.getBoolPref('zen.view.show-scroll-to-selected-tab', true) ||
        !bool('connector-scroll', true)) return;
    const box = topBoxes().find(body => body.contains(gBrowser.selectedTab));
    if (!box) return;
    stopScrolling([box]);
    fitBox(box, false);
  }
  let fitTimer = null, showSelected = false;
  function fitAll(keep = true) {
    watchLists();
    if (!bool("connector-scroll", true)) {
      stopScrolling();
      for (const box of topBoxes()) releaseBox(box);
      return;
    }
    const spaces = document.querySelectorAll("zen-workspace[active]");
    const roots = spaces.length ? [...spaces] : [document];
    for (const root of roots) for (const host of root.querySelectorAll("arrowscrollbox")) shareList(host);
    const plans = roots.flatMap(root => topBoxes(root)).filter(box => !glides.has(box))
      .map(box => [box, planFit(box, keep)]);
    for (const [box, plan] of plans) {
      if (plan) box.style.setProperty("--zzgf-box-fit", plan.measured.fitAt(plan.to) + "px");
      else for (const v of ["fit", "scroll"]) box.style.removeProperty("--zzgf-box-" + v);
    }
    for (const [box, plan] of plans) if (plan) { box.scrollTop = plan.to; setTops.set(box, box.scrollTop); }
    for (const [box, plan] of plans) if (plan) box.style.setProperty("--zzgf-box-scroll", setTops.get(box) + "px");
    const maxes = plans.map(([box]) => box.scrollHeight - box.clientHeight);
    plans.forEach(([box, plan], i) => markEdges(box, !!plan, maxes[i]));
  }
  const fitSoon = (select = false) => {
    forgetMeasures();
    showSelected ||= select === true;
    if (fitTimer === null) fitTimer = setTimeout(() => { fitTimer = null; const keep = !showSelected; showSelected = false; countTabs(); fitAll(keep); }, 150);
  };
  const onFitEvent = event => {
    if (isCopy(event.target)) return;
    const shown = event.type === "ZzPeekPreview";
    const select = event.type === "TabSelect" || shown;
    const now = shown ? currentTab() : event.target;
    const box = select && topBoxes().find(b => b.contains(now));
    if (event.type === "TabSelect") {
      for (const tab of [event.target, event.detail?.previousTab])
        for (let g = tab?.group; g; g = g.group) tabFacts.delete(g);
    } else if (!shown) {
      tabFacts = new WeakMap();
      if (!["TabGroupCollapse", "TabGroupExpand"].includes(event.type)) countsDirty = true;
    }
    if (box) {
      showWhere(box, false);
      if (bool("connector-scroll", true)) fitBox(box, false, true);
    }
    lightSoon();
    fitSoon(select);
  };
  const FIT_EVENTS = ["TabSelect", "ZzPeekPreview", "TabOpen", "TabClose", "TabGroupCollapse", "TabGroupExpand",
                      "TabGrouped", "TabUngrouped", "FolderGrouped", "FolderUngrouped", "TabGroupCreate", "TabGroupRemoved", "TabMove", "TabPinned", "TabUnpinned",
                      "TabBrowserDiscarded", "SSTabRestoring", "SSTabRestored"];
  function holdRail(event) {
    const box = event.target;
    if (box.classList?.contains("tab-group-container") && !glides.has(box)) {
      box.style.setProperty("--zzgf-box-scroll", box.scrollTop + "px");
      if (box.scrollTop !== setTops.get(box)) fitSoon();
    }
  }
  function scrollOnConnectors(event) {
    const hit = hitOf(event);
    if (bool("connector-scroll", true) && !asTab(hit) && (gutterOf(hit) || boxAt(event, hit))) event.stopPropagation();
  }

  function foldStartupGroups() {
    if (instance.startupFolded) return;
    const atg = window.advancedTabGroups;
    atg?.applySavedParents?.();
    const selector = "tab-group, zen-folder";
    for (const group of [...document.querySelectorAll(selector)].reverse()) {
      if (group.hasAttribute("split-view-group")) continue;
      group.collapsed = !!group.parentElement?.closest(selector);
      if (group.tagName === "tab-group") atg?.saveGroupCollapsedState?.(group.id, group.collapsed);
    }
    instance.startupFolded = true;
  }

  function start() {
    const atg = window.advancedTabGroups;
    const arcMode = atg?.isArcMode;
    const allowCollapse = () => false;
    if (typeof arcMode === "function") atg.isArcMode = allowCollapse;
    Services.prefs.addObserver(PREFIX, prefVarObserver);
    const iconEvents = atg ? EVENTS : ["SSTabRestored", "ZenTabIconChanged"];
    for (const ev of iconEvents) window.addEventListener(ev, schedule, true);
    window.addEventListener("click", toggleSubgroups, true);
    window.addEventListener("click", revealSelected, true);
    window.addEventListener("TabGroupCreate", dressCopies, true);
    const strip = gBrowser.tabContainer;
    window.addEventListener("popupshowing", scrollMenu);
    strip.addEventListener("DOMMouseScroll", scrollOnConnectors, { capture: true, passive: true });
    gNavToolbox.addEventListener("wheel", onWheel, { capture: true, passive: false });
    gNavToolbox.addEventListener("mousemove", pointAt, { passive: true });
    strip.addEventListener("scroll", holdRail, { capture: true, passive: true });
    for (const ev of FIT_EVENTS) window.addEventListener(ev, onFitEvent, true);
    window.addEventListener("TabAttrModified", onStatusEvent, true);
    const resized = () => fitSoon();
    const tabArea = new ResizeObserver(resized);
    const wrapper = document.getElementById("zen-tabs-wrapper");
    if (wrapper) tabArea.observe(wrapper);
    else window.addEventListener("resize", resized);
    const spaceShown = new MutationObserver(records => {
      if (records.some(r => r.target.localName === "zen-workspace" && r.target.hasAttribute("active"))) { lightSoon(); fitSoon(); }
    });
    spaceShown.observe(strip, { subtree: true, attributes: true, attributeFilter: ["active"] });
    const identityChanged = () => { if (num("color-source", 0) === 3) schedule(); };
    try { Services.obs.addObserver(identityChanged, "contextual-identity-updated"); } catch {}

    window.Groupflow = {
      automaticPictureAllowed: group => plainGroup(group) && !ruledIcon(group) && !customIcon(group) && bool("section-icons", true),
      pictureForSearch: group => group && !ruledIcon(group) && !customIcon(group) && bool("section-icons", true) ? stampedIcon(group) : null,
      folderStatus(group) { countTabs(); return folderStatus.get(group) || { loaded: 0, total: 0, playing: 0 }; },
      refresh(defer = false, targets = null) {
        if (targets) {
          for (const group of targets) dirty.add(group);
          if (defer) { if (timer === null) timer = setTimeout(refreshDirty, 0); }
          else { clearTimeout(timer); refreshDirty(); }
          return;
        }
        if (defer) { schedule(); return; }
        clearTimeout(timer); timer = null; dirty.clear(); everything = false;
        refreshAll();
      },
      explain() {
        const out = [];
        for (const g of document.querySelectorAll("tab-group")) {
          if (g.isZenFolder || g.hasAttribute("split-view-group")) continue;
          out.push({
            group: (g.label ?? "").trim(),
            icon: (g.style.getPropertyValue("--zzgf-icon") || "(none)").slice(0, 60),
            from: ruledIcon(g) ? "icon rule" : customIcon(g) ? "saved group icon" :
              (bool("section-icons", true) && stampedIcon(g)) ? "Tab Router section icon" : "favicon",
          });
        }
        console.log(out);
        return out;
      },
    };
    refreshAll();
    let foldTimer = null;
    let cleanupGroups = null;
    let cleanupVisibility = null;
    let cleanupPages = null;
    let idleTabs = null;
    let tabOrder = null;
    let groupDetails = null;

    let retired = false;
    const cleanup = () => {
      if (retired) return;
      retired = true;
      if (atg?.isArcMode === allowCollapse) atg.isArcMode = arcMode;
      try { delete window.Groupflow; } catch {}
      for (const ev of iconEvents) window.removeEventListener(ev, schedule, true);
      window.removeEventListener("click", toggleSubgroups, true);
      window.removeEventListener("click", revealSelected, true);
      stopScrolling(); forgetMeasures();
      for (const port of listPorts) port.removeEventListener("scroll", onListScroll);
      cancelAnimationFrame(listFrame);
      for (const box of document.querySelectorAll(".tab-group-container")) {
        for (const name of ["zzgf-glow", "zzgf-more-above", "zzgf-more-below", "zzgf-list-glow"]) box.removeAttribute(name);
        for (const name of ["--zzgf-glow", "--zzgf-box-fit", "--zzgf-box-scroll"]) box.style.removeProperty(name);
      }
      window.removeEventListener("TabGroupCreate", dressCopies, true);
      window.removeEventListener("popupshowing", scrollMenu);
      for (const item of scrollItems) item.remove(); scrollItems.clear();
      strip.removeEventListener("DOMMouseScroll", scrollOnConnectors, true);
      gNavToolbox.removeEventListener("wheel", onWheel, true);
      gNavToolbox.removeEventListener("mousemove", pointAt);
      cancelAnimationFrame(pointFrame);
      clearTimeout(glideTimer);
      endGlides();
      strip.removeEventListener("scroll", holdRail, true);
      for (const ev of FIT_EVENTS) window.removeEventListener(ev, onFitEvent, true);
      window.removeEventListener("TabAttrModified", onStatusEvent, true);
      tabArea.disconnect();
      window.removeEventListener("resize", resized);
      spaceShown.disconnect();
      clearTimeout(fitTimer); clearTimeout(countTimer); clearTimeout(outTimer);
      try { Services.obs.removeObserver(identityChanged, "contextual-identity-updated"); } catch {}
      try { Services.prefs.removeObserver(PREFIX, prefVarObserver); } catch {}
      clearTimeout(timer);
      clearTimeout(foldTimer);
      cleanupGroups?.();
      cleanupVisibility?.();
      cleanupPages?.();
      idleTabs?.cleanup();
      tabOrder?.cleanup();
      groupDetails?.retire();
      for (const group of document.querySelectorAll("tab-group, zen-folder")) {
        for (const name of ["--zzgf-icon", "--zzgf-group-color", "--zzgf-container-color", "--zzgf-saved-background"]) group.style.removeProperty(name);
        for (const name of ["zzgf-shape", "zzgf-picture", "zzgf-saved-gradient"]) group.removeAttribute(name);
        const header = group.labelContainerElement;
        if (!header) continue;
        for (const child of header.querySelectorAll(":scope > :is(.zzgf-count, .zzgf-rim, .zzgf-control, .zzgf-out)")) child.remove();
        for (const name of ["tooltiptext", "aria-description"]) header.removeAttribute(name);
        for (const name of ["--zzgf-saved-tint-background", "--zzgf-saved-available", "--zzgf-out-room", "--zzgf-count-len"]) header.style.removeProperty(name);
      }
      window.removeEventListener("unload", cleanup);
      dirty.clear();
    };
    window.addEventListener("unload", cleanup, { once: true });
    try {
      window.addUnloadListener?.(() => {
        cleanup();
        if (window.__zzSineWindowClosing || window.__zzSineUnloadReasons?.get("zz-groupflow") !== "release") return;
        const others = [...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && !w.closed && w.Groupflow);
        if (others || !Services.prefs.getBoolPref(PREFIX + "set-groups-enabled", false)) return;
        try { if (Services.prefs.getBoolPref("browser.tabs.groups.enabled", false)) Services.prefs.clearUserPref("browser.tabs.groups.enabled"); } catch {}
        try { Services.prefs.clearUserPref(PREFIX + "set-groups-enabled"); } catch {}
      });
    } catch (error) { warnOnce("registering the unload handler", error); }
    instance.retire = cleanup;

    window.gZenStartup.promiseInitialized.then(() => {
      if (retired) return;
      foldTimer = setTimeout(() => {
        if (retired) return;
        groupDetails = trackGroupDetails();
        if (!atg) cleanupGroups = startStandaloneGroups(groupDetails.data);
        else restoreParents(readGroupData("tabGroupParents"), plainGroups(), groupDetails.data);
        cleanupVisibility = startCollapsedVisibility();
        try { cleanupPages = startFolderPages(); } catch (error) { console.error("[Groupflow] folder pages failed to start:", error); }
        try { idleTabs = startIdleTabs(); } catch (error) { console.error("[Groupflow] idle tabs failed to start:", error); }
        try { tabOrder = startTabOrder(); } catch (error) { console.error("[Groupflow] tab order failed to start:", error); }
        foldStartupGroups();
        groupDetails.save();
        refreshAll();
        window.dispatchEvent(new CustomEvent("GroupflowReady"));
        fitSoon();
      }, 0);
    }).catch(e => console.error("[Groupflow] startup folding failed:", e));
  }

  const MOD_ID = "zz-groupflow";
  async function seedDefaults() {
    let declared;
    try {
      const res = await fetch(`chrome://sine/content/${MOD_ID}/preferences.json`);
      const json = await res.json();
      declared = json;
    } catch { return false; }

    const S = Services.prefs;
    let wrote = false;
    for (const pref of declared) {
      const name = pref?.property;
      const value = pref?.defaultValue;
      if (!name || !name.startsWith(PREFIX) || value === undefined || value === null) continue;
      try {
        if (S.getPrefType(name) !== S.PREF_INVALID) continue;
        if (typeof value === "boolean") S.setBoolPref(name, value);
        else if (typeof value === "number") S.setIntPref(name, value);
        else if (typeof value === "string") S.setStringPref(name, value);
        else continue;
        wrote = true;
      } catch {}
    }
    return wrote;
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
    if (document.documentElement.hasAttribute("zen-little-window")) return;
    try { start(); } catch (e) {
      console.error("[Groupflow] failed to start:", e);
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
