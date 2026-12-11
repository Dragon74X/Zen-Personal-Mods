// Peekflow: the page side of a tab's last view.
//
// "capture", right before the tab unloads: what is on screen and can be used.
//   links    http(s) links: address, boxes, whether they open their own tab.
//   items    controls (buttons, fields, sliders, other clickable things) and
//            media: box, how to find it again (a selector, its tag and label),
//            the pointer it shows, and for media its time, length and state.
// Only the top document, only what is on screen and not covered, bounded in
// count and size, boxes as fractions of the window. Nothing leaves the
// browser.
//
// "painted", for a page coming back under its picture: once it has drawn.
//
// "replay", once the page is back after a click on its picture: media go back
// to where they were (unless the site already resumed them within a moment of
// it), a paused one stays paused, then the click, scroll and keys you gave the
// picture happen here, as real input at the same place, and only on the same
// control (found again by selector, tag and label).
import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const MAX_LINKS = 400, MAX_ITEMS = 500, MAX_MEDIA = 8, MAX_RECTS = 6, MAX_HREF = 2048;
const ITEM_SELECTOR = [
  "button", "input:not([type=hidden])", "select", "textarea", "summary", "video", "audio",
  "[role=button]", "[role=checkbox]", "[role=radio]", "[role=tab]", "[role=menuitem]", "[role=switch]",
  "[role=slider]", "[role=option]", "[role=combobox]", "[role=textbox]", "[role=searchbox]", "[role=link]",
  "[contenteditable='']", "[contenteditable=true]", "[onclick]", "[tabindex]:not([tabindex='-1'])", "a[href]",
].join(",");
const round = v => Math.round(v * 10000) / 10000;
const clean = text => String(text ?? "").slice(0, 400).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class ZzPeekPageChild extends JSWindowActorChild {
  async receiveMessage(message) {
    try {
      if (message.name === "capture") return this.capture();
      if (message.name === "replay") return await this.replay(message.data || {});
      if (message.name === "painted") return await this.painted();
    } catch (e) { return { error: String(e).slice(0, 200) }; }
    return null;
  }

  // ---- painted ---------------------------------------------------------------
  // Asked of a page coming back under its last view: answered once the page
  // has its content and has drawn it (two frames on), however long the rest
  // of its load takes.
  async painted() {
    const win = this.contentWindow, doc = this.document;
    if (!win || !doc) return { painted: false };
    if (doc.readyState === "loading") {
      await new Promise(resolve => { doc.addEventListener("DOMContentLoaded", resolve, { once: true }); setTimeout(resolve, 8000); });
    }
    await new Promise(resolve => {
      let done = false;
      const end = () => { if (!done) { done = true; resolve(); } };
      try { win.requestAnimationFrame(() => win.requestAnimationFrame(end)); } catch {}
      setTimeout(end, 1000);
    });
    return { painted: true };
  }

  // ---- capture ---------------------------------------------------------------
  view() {
    const win = this.contentWindow, doc = this.document;
    return win && doc && win.innerWidth && win.innerHeight ? { win, doc, W: win.innerWidth, H: win.innerHeight } : null;
  }
  box(r, W, H) {
    if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0 || r.left >= W || r.top >= H) return null;
    return [round(Math.max(0, r.left) / W), round(Math.max(0, r.top) / H), round(Math.min(W, r.right) / W), round(Math.min(H, r.bottom) / H)];
  }
  // On top at its middle: not under a dialog, a banner or another element.
  onTop(doc, el, b, W, H) {
    const top = doc.elementFromPoint((b[0] + b[2]) / 2 * W, (b[1] + b[3]) / 2 * H);
    return !top || top === el || el.contains(top) || top.contains(el);
  }
  labelOf(el) {
    const tag = el.localName;
    const value = (tag === "input" && /^(button|submit|reset)$/i.test(el.type)) ? el.value : "";
    // A field is named by its label, never by what was typed in it (which
    // changes, and is the user's own text).
    if (this.kindOf(el) === "field") return clean(el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("name"));
    return clean(el.getAttribute("aria-label") || el.getAttribute("title") || value || (tag === "video" || tag === "audio" ? "" : el.textContent));
  }
  selectorOf(doc, el) {
    const unique = node => node.id && /^[A-Za-z][\w-]*$/.test(node.id) && doc.querySelectorAll("#" + node.id).length === 1;
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== doc.documentElement && parts.length < 16; node = node.parentElement) {
      if (unique(node)) { parts.unshift("#" + node.id); break; }
      let i = 1;
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === node.localName) i++;
      parts.unshift(`${node.localName}:nth-of-type(${i})`);
    }
    return parts.join(" > ").slice(0, 1000);
  }
  kindOf(el) {
    const tag = el.localName, role = (el.getAttribute("role") || "").toLowerCase(), type = (el.type || "").toLowerCase();
    if (tag === "video" || tag === "audio") return "media";
    if (role === "slider" || (tag === "input" && type === "range")) return "slider";
    if (tag === "textarea" || el.isContentEditable || role === "textbox" || role === "searchbox" ||
        (tag === "input" && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/.test(type))) return "field";
    return "control";
  }
  // A link to another page. Same-page anchors (href="#..."), links acting as
  // buttons and downloads are controls: pressed on the page, not followed.
  pageLink(doc, el, baseTarget = "") {
    if (el.localName !== "a" || el.hasAttribute("download") || (el.getAttribute("role") || "").toLowerCase() === "button") return null;
    const target = (el.getAttribute("target") || baseTarget || "_self").toLowerCase();
    if (!["_self", "_top", "_parent", "_blank"].includes(target) ||
        el.hasAttribute("ping") || el.relList?.contains("opener")) return null;
    const href = el.href;
    if (typeof href !== "string" || !/^https?:\/\//i.test(href)) return null;
    const raw = el.getAttribute("href") || "";
    if (raw.startsWith("#")) return null;
    try { if (href.split("#")[0] === doc.documentURI.split("#")[0] && href.includes("#")) return null; } catch {}
    return href;
  }
  capture() {
    const v = this.view();
    if (!v) return { links: [], items: [] };
    const { win, doc, W, H } = v, links = [], items = [];
    const baseTarget = doc.querySelector("base[target]")?.target || "";
    let media = 0;
    for (const el of doc.querySelectorAll(ITEM_SELECTOR)) {
      if (links.length >= MAX_LINKS && items.length >= MAX_ITEMS) break;
      const tag = el.localName, href = this.pageLink(doc, el, baseTarget);
      if (href) {
        if (links.length >= MAX_LINKS || href.length > MAX_HREF) continue;
        const rects = [];
        for (const r of el.getClientRects()) { const b = this.box(r, W, H); if (b) rects.push(b); if (rects.length >= MAX_RECTS) break; }
        if (!rects.length || !this.onTop(doc, el, rects[0], W, H)) continue;
        const info = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
        info.initWithElement(el);
        links.push({ href, rects, blank: (el.getAttribute("target") || baseTarget).toLowerCase() === "_blank",
          policy: info.referrerPolicy, noreferrer: !info.sendReferrer || el.relList.contains("noreferrer"),
          cursor: win.getComputedStyle(el).cursor });
        continue;
      }
      if (items.length >= MAX_ITEMS) continue;
      const kind = this.kindOf(el);
      const b = this.box(el.getBoundingClientRect(), W, H);
      if (!b) continue;
      const item = { kind, rect: b, path: this.selectorOf(doc, el), tag, label: this.labelOf(el), cursor: win.getComputedStyle(el).cursor };
      if (kind === "media") {
        // A player's own controls usually sit over its video: media count
        // even when covered. Live streams have no time to go back to.
        if (media >= MAX_MEDIA || !(el.duration > 0) || !Number.isFinite(el.duration)) continue;
        media++;
        item.media = { time: el.currentTime, duration: el.duration, paused: el.paused };
      } else if (!this.onTop(doc, el, b, W, H)) continue;
      items.push(item);
    }
    // Controls inside a player change their labels with its state (Play,
    // Pause): found again by place instead.
    const players = items.filter(i => i.kind === "media").map(i => i.rect);
    for (const i of items) {
      const cx = (i.rect[0] + i.rect[2]) / 2, cy = (i.rect[1] + i.rect[3]) / 2;
      i.loose = i.kind === "media" || players.some(r => cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]);
    }
    // The page's own referrer policy, so a page that sends none sends none.
    const policy = (doc.querySelector('meta[name="referrer" i]')?.getAttribute("content") || "").trim().toLowerCase().slice(0, 40);
    return { links, items, policy };
  }

  // ---- replay ----------------------------------------------------------------
  find(doc, item, W, H) {
    const near = el => {
      const r = el.getBoundingClientRect(), cx = (r.left + r.right) / 2 / W, cy = (r.top + r.bottom) / 2 / H;
      return Math.hypot(cx - (item.rect[0] + item.rect[2]) / 2, cy - (item.rect[1] + item.rect[3]) / 2);
    };
    // A player's controls change their labels with its state (Play/Pause):
    // inside media, being in the same place is enough.
    const fits = el => el && el.localName === item.tag && (item.loose ? near(el) < 0.08 : near(el) < 0.2 && this.labelOf(el) === item.label);
    let el = null;
    try { el = doc.querySelector(item.path); } catch {}
    if (fits(el)) return el;
    let best = null, distance = Infinity;
    for (const candidate of doc.getElementsByTagName(item.tag)) {
      if (!fits(candidate)) continue;
      const d = near(candidate);
      if (d < distance) { best = candidate; distance = d; }
    }
    return best;
  }
  async settleMedia(doc, wanted) {
    const deadline = Date.now() + 6000, ready = () => [...doc.querySelectorAll("video, audio")].filter(m => m.readyState >= 1 && m.duration > 0);
    let found = ready();
    while (found.length < wanted && Date.now() < deadline) { await sleep(150); found = ready(); }
    // The site may still be putting the player where it wants (its own resume):
    // wait until nothing has seeked for a moment.
    let last = Date.now();
    const moved = () => { last = Date.now(); };
    for (const m of found) { m.addEventListener("seeking", moved); m.addEventListener("loadedmetadata", moved); }
    while (Date.now() - last < 600 && Date.now() < deadline) await sleep(100);
    for (const m of found) { m.removeEventListener("seeking", moved); m.removeEventListener("loadedmetadata", moved); }
    return found;
  }
  // A press at a point of the page, as the page's own handlers see one: the
  // pointer and mouse events and the click, on what is there, at that point,
  // with the page given a user activation first (so it may play media or go
  // full screen, as after a real press). Firefox no longer lets chrome
  // synthesize real mouse input without moving the real pointer.
  press(win, target, x, y, button, mods) {
    const init = { bubbles: true, cancelable: true, composed: true, view: win, clientX: x, clientY: y, screenX: x, screenY: y,
      button, ctrlKey: !!(mods & 2), metaKey: !!(mods & 8), detail: 1 };
    const down = { ...init, buttons: 1 << [0, 2, 1][button] }, up = { ...init, buttons: 0 };
    const send = (Kind, type, data) => { try { target.dispatchEvent(new win[Kind](type, Kind === "PointerEvent" ? { ...data, pointerId: 1, pointerType: "mouse", isPrimary: true } : data)); } catch {} };
    send("PointerEvent", "pointerdown", down); send("MouseEvent", "mousedown", down);
    if (button === 0) {
      // A field takes the focus where it was pressed.
      const field = target.closest?.("input, textarea, select, [contenteditable=''], [contenteditable=true]");
      if (field) { try { field.focus(); } catch {} }
    }
    send("PointerEvent", "pointerup", up); send("MouseEvent", "mouseup", up);
    send(button === 0 ? "PointerEvent" : "MouseEvent", button === 0 ? "click" : "auxclick", up);
  }
  // The same scroll, on whatever scrolls at that point (or the page).
  scrollAt(win, doc, x, y, dx, dy) {
    for (let el = doc.elementFromPoint(x, y); el && el !== doc.documentElement && el !== doc.body; el = el.parentElement) {
      const style = win.getComputedStyle(el);
      const canY = dy && /(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight;
      const canX = dx && /(auto|scroll|overlay)/.test(style.overflowX) && el.scrollWidth > el.clientWidth;
      if (canY || canX) { el.scrollBy({ left: dx, top: dy, behavior: "instant" }); return; }
    }
    win.scrollBy({ left: dx, top: dy, behavior: "instant" });
  }
  async replay({ media = [], click = null, scroll = null, keys = [], guard = false }) {
    const v = this.view();
    if (!v) return { done: false };
    const { win, doc, W, H } = v, result = { done: true, media: 0, clicked: false, keys: 0 };
    // Already used before this arrived (a play pressed on the page itself
    // while it loaded): its media are left as the user set them. With the
    // picture gone by then (guard), so are the press and the keys given to
    // the picture: they are not done again over what was done to the page.
    let used = false;
    try { used = doc.hasBeenUserGestureActivated === true; } catch {}
    if (used && guard) { click = null; keys = []; result.stale = true; }
    // A press on a field focuses it straight away (typing follows); any other
    // press waits for media to be put back first, since it may play, pause or
    // seek them (a play button or a seek bar need not sit on the video).
    const field = click?.item?.kind === "field";
    if (click && field) this.click(win, doc, W, H, click, result);
    if (media.length && !used) await this.restoreMedia(doc, W, H, media, result);
    if (scroll && (scroll.dx || scroll.dy)) { this.scrollAt(win, doc, scroll.fx * W, scroll.fy * H, scroll.dx || 0, scroll.dy || 0); result.scrolled = true; }
    if (click && !field) this.click(win, doc, W, H, click, result);
    // Typing meant for a field goes nowhere else: if that field was not found
    // or something else has the focus, the keys are dropped.
    const fieldMissed = field && (!result.clicked || !this.focusedField(doc));
    if (fieldMissed) result.keysDropped = true;
    else if (keys.length) this.type(win, keys, result);
    return result;
  }
  focusedField(doc) {
    const el = doc.activeElement;
    return !!el && (el.localName === "input" || el.localName === "textarea" || el.isContentEditable);
  }
  async restoreMedia(doc, W, H, media, result) {
    const elements = await this.settleMedia(doc, media.length);
    result.times = [];
    for (const saved of media) {
      const cx = (saved.rect[0] + saved.rect[2]) / 2, cy = (saved.rect[1] + saved.rect[3]) / 2;
      let best = null, distance = Infinity;
      for (const m of elements) {
        // The same video (not an ad before it): about the same length.
        if (saved.media.duration && Math.abs(m.duration - saved.media.duration) > 1.5) continue;
        const r = m.getBoundingClientRect(), d = Math.hypot((r.left + r.right) / 2 / W - cx, (r.top + r.bottom) / 2 / H - cy);
        if (d < distance) { best = m; distance = d; }
      }
      if (!best) continue;
      // The site's own resume wins when it is within two seconds.
      const site = best.currentTime;
      if (Math.abs(site - saved.media.time) > 2) best.currentTime = saved.media.time;
      if (saved.media.paused && !best.paused) best.pause();
      result.media++;
      result.times.push([Math.round(site * 10) / 10, Math.round(best.currentTime * 10) / 10]);
    }
  }
  click(win, doc, W, H, click, result) {
    if (!click.item) return;
    const target = this.find(doc, click.item, W, H);
    if (!target) return;
    const r = target.getBoundingClientRect(), x = r.left + click.rx * r.width, y = r.top + click.ry * r.height;
    // Only the same control: something else on top there (a banner that came
    // with the reload) gets no press. A player's own overlay over its video
    // is the player: something inside the video's own wrappers.
    const top = doc.elementFromPoint(x, y);
    const related = el => el === target || target.contains(el) || el.contains(target);
    if (top && !related(top)) {
      if (click.item.kind !== "media") return;
      let player = target.parentElement;
      for (let i = 0; i < 3 && player?.parentElement && player.parentElement !== doc.body && player.parentElement !== doc.documentElement; i++) player = player.parentElement;
      if (!player || player === doc.body || player === doc.documentElement || !player.contains(top)) return;
    }
    try { doc.notifyUserGestureActivation(); } catch {}
    const at = top || target;
    this.press(win, at, x, y, click.button || 0, click.modifiers || 0);
    result.clicked = true;
  }
  // Keys typed on the picture, typed here: as real key input where Firefox
  // allows it, otherwise as typing does it (text into the focused field with
  // its input event; Backspace, Delete and Enter as they act; other keys as
  // key events for the page's own shortcuts).
  type(win, keys, result) {
    let tip = null;
    try {
      tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
      if (!tip.beginInputTransaction(win, () => true)) tip = null;
    } catch { tip = null; }
    for (const k of keys.slice(0, 200)) {
      if (tip) {
        try { const event = new win.KeyboardEvent("", { key: k.key, code: k.code, keyCode: k.keyCode }); tip.keydown(event); tip.keyup(event); result.keys++; continue; }
        catch { tip = null; }
      }
      this.typeKey(win, k);
      result.keys++;
    }
  }
  typeKey(win, k) {
    const doc = win.document, el = doc.activeElement;
    const init = { key: k.key, code: k.code, keyCode: k.keyCode, bubbles: true, cancelable: true, composed: true, view: win };
    const target = el || doc.body;
    const go = target.dispatchEvent(new win.KeyboardEvent("keydown", init));
    const text = el && (el.localName === "textarea" || (el.localName === "input" && /^(|text|search|email|url|tel|password|number)$/i.test(el.type || "")));
    const editable = el?.isContentEditable;
    if (go && (text || editable)) {
      const input = (inputType, data = null) => el.dispatchEvent(new win.InputEvent("input", { bubbles: true, composed: true, inputType, data }));
      if (k.key.length === 1) {
        if (text) { el.setRangeText(k.key, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, "end"); input("insertText", k.key); }
        else doc.execCommand("insertText", false, k.key);
      } else if (k.key === "Backspace" || k.key === "Delete") {
        if (text) {
          let start = el.selectionStart ?? 0, end = el.selectionEnd ?? 0;
          if (start === end) { if (k.key === "Backspace") start = Math.max(0, start - 1); else end = Math.min(el.value.length, end + 1); }
          el.setRangeText("", start, end, "end"); input(k.key === "Backspace" ? "deleteContentBackward" : "deleteContentForward");
        } else doc.execCommand(k.key === "Backspace" ? "delete" : "forwardDelete");
      } else if (k.key === "Enter" && el.localName === "input" && el.form) {
        try { el.form.requestSubmit(); } catch {}
      }
    }
    target.dispatchEvent(new win.KeyboardEvent("keyup", init));
  }

}
