(async () => {
  const report = { probe: "peekflow-click 1", at: new Date().toISOString(), steps: {} };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const { gBrowser, document: doc } = win;
  const t0 = Date.now(), stamp = () => Date.now() - t0;
  const describe = el => !el ? null : (el.id ? "#" + el.id : el.localName + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""));
  const errors = [], seen = [];
  const consoleListener = { observe(msg) {
    try { msg.QueryInterface(Ci.nsIScriptError); } catch { return; }
    const text = `${(msg.sourceName || "").replace(/^.*\//, "")}:${msg.lineNumber} ${msg.errorMessage}`;
    if (/peekflow|groupflow|zz-|sine/i.test(text)) errors.push([stamp(), text.slice(0, 300)]);
  } };
  const note = e => seen.push([stamp(), e.type, e.eventPhase, describe(e.originalTarget?.nodeType === 1 ? e.originalTarget : e.originalTarget?.parentElement),
    e.isTrusted, e.defaultPrevented, e.button, e.shiftKey || e.altKey || e.ctrlKey ? [e.shiftKey, e.altKey, e.ctrlKey] : 0]);
  const TYPES = ["pointerdown", "mousedown", "mouseup", "click"];
  const pref = name => { try { const t = Services.prefs.getPrefType(name); return t === 128 ? Services.prefs.getBoolPref(name) : t === 64 ? Services.prefs.getIntPref(name) : t === 32 ? Services.prefs.getStringPref(name) : null; } catch { return "?"; } };
  let target = null, original = gBrowser.selectedTab, loadedByUs = false;
  const overlay = () => doc.querySelector(".zzpeek-switch");
  function layers() {
    const el = overlay();
    if (!el) return { overlay: false };
    const r = el.getBoundingClientRect(), cs = win.getComputedStyle(el), out = {
      parent: describe(el.parentElement), z: cs.zIndex, pointerEvents: cs.pointerEvents, cursor: cs.cursor, classes: el.className,
      rect: [r.left, r.top, r.width, r.height].map(Math.round), panels: (() => { const p = gBrowser.tabpanels.getBoundingClientRect(); return [p.left, p.top, p.width, p.height].map(Math.round); })(),
      points: {},
    };
    for (const [name, fx, fy] of [["middle", 0.5, 0.5], ["topLeft", 0.15, 0.15], ["bottomRight", 0.85, 0.85]]) {
      const x = r.left + r.width * fx, y = r.top + r.height * fy;
      out.points[name] = doc.elementsFromPoint(x, y).slice(0, 5).map(e => describe(e) + (el.contains(e) ? " (picture)" : "") + " z:" + win.getComputedStyle(e).zIndex);
    }
    return out;
  }
  async function nativeClick() {
    const el = overlay(), r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const scale = win.devicePixelRatio, sx = (win.mozInnerScreenX + x) * scale, sy = (win.mozInnerScreenY + y) * scale;
    const U = win.windowUtils, I = Ci.nsIDOMWindowUtils, before = [win.screenX, win.screenY];
    const send = m => new Promise(res => { U.sendNativeMouseEvent(sx, sy, m, 0, 0, doc.documentElement, { observe: () => res() }); setTimeout(res, 1500); });
    await send(I.NATIVE_MOUSE_MESSAGE_MOVE); await wait(150);
    await send(I.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN); await wait(80);
    await send(I.NATIVE_MOUSE_MESSAGE_BUTTON_UP); await wait(2500);
    return { at: [Math.round(sx), Math.round(sy)], windowMoved: win.screenX !== before[0] || win.screenY !== before[1] };
  }
  const state = () => ({ selected: target?.selected, unloaded: target?.hasAttribute("pending") || target?.hasAttribute("discarded"),
    overlay: !!overlay(), loading: !!overlay()?.classList.contains("zzpeek-loading"), lastReplay: win.Peekflow?.lastReplay?.() ?? null });
  async function putBack() {
    win.Peekflow?.endPreview?.();
    if (target?.selected && original?.isConnected) { gBrowser.selectedTab = original; await wait(300); }
    if (target?.isConnected && !target.hasAttribute("pending") && loadedByUs) { try { await gBrowser.explicitUnloadTabs([target]); } catch (e) { report.steps.unloadError = e.name; } await wait(800); }
  }
  try {
    Services.console.registerListener(consoleListener);
    for (const t of TYPES) { win.addEventListener(t, note, true); win.addEventListener(t, note, false); }
    let mods = null;
    try { mods = await IOUtils.readJSON(PathUtils.join(PathUtils.profileDir, "chrome", "sine-mods", "mods.json")); } catch (e) { report.modsError = String(e).slice(0, 120); }
    report.env = {
      platform: AppConstants.platform, os: Services.sysinfo.getProperty("version"), zen: Services.appinfo.version, dpr: win.devicePixelRatio,
      mods: mods && Object.fromEntries(Object.entries(mods).filter(([id]) => /^zz-/.test(id)).map(([id, m]) => [id, (m.version || "?") + (m.enabled === false ? " off" : "")])),
      peekflowApi: Object.keys(win.Peekflow || {}),
      root: Object.fromEntries(["zen-single-toolbar", "zen-compact-mode", "zen-sidebar-expanded"].map(a => [a, doc.documentElement.getAttribute(a)])),
      prefs: Object.fromEntries(["widget.windows.mica", "browser.tabs.allow_transparent_browser", "zen.view.use-single-toolbar", "zen.view.compact.should-enable-at-startup",
        "zen.glance.activation-method", "zzpeek.switch-preview", "zzpeek.keep-views", "zzgroup.wheel-switch-key", "zzrouter.switch-to-open"].map(k => [k, pref(k)])),
    };
    target = gBrowser.visibleTabs.find(t => !t.selected && !t.pinned && !t.hasAttribute("zen-essential") && (t.hasAttribute("pending") || t.hasAttribute("discarded")));
    if (!target) { report.error = "No unloaded tab is shown in this window. Unload one (right-click a tab, Unload Tab) and run this again."; return; }
    report.target = { label: (target.label || "").slice(0, 40), hasView: null };
    report.steps.shown = !!win.Peekflow?.previewSwitch?.(target);
    await wait(900);
    if (!overlay() && !state().unloaded) { loadedByUs = true; report.steps.loadedInstead = true; }
    report.steps.layers = layers();
    seen.length = 0;
    if (overlay()) {
      report.steps.native = await nativeClick();
      report.steps.nativeEvents = seen.splice(0);
      report.steps.nativeAfter = state();
      loadedByUs = !state().unloaded;
    }
    await putBack();
    if (win.Peekflow?.previewSwitch?.(target)) {
      await wait(700);
      const label = overlay()?.querySelector(".zzpeek-switch-label");
      if (label) { label.textContent = "Probe: click anywhere on this picture (15 s)"; label.style.animation = "none"; label.style.opacity = "1"; }
      console.log("Peekflow probe: click anywhere on the picture now (15 s)…");
      seen.length = 0;
      const until = Date.now() + 15000;
      while (Date.now() < until && !seen.some(s => s[1] === "mousedown" || s[1] === "pointerdown")) await wait(100);
      await wait(2500);
      report.steps.realEvents = seen.splice(0);
      report.steps.realAfter = state();
      loadedByUs = loadedByUs || !state().unloaded;
    } else report.steps.secondPreview = false;
  } catch (e) {
    report.error = String(e).slice(0, 300);
  } finally {
    for (const t of TYPES) { win.removeEventListener(t, note, true); win.removeEventListener(t, note, false); }
    try { await putBack(); } catch (e) { report.steps.putBackError = e.name; }
    try { Services.console.unregisterListener(consoleListener); } catch (e) { report.steps.listenerError = e.name; }
    report.errors = errors.slice(0, 30);
    const text = JSON.stringify(report);
    try { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text); } catch (e) { console.warn("Not copied to the clipboard:", e); }
    console.log(text);
    console.log("Copied");
  }
})();
