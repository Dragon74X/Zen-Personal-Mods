// ==UserScript==
// @name           Mediaflow
// @description    Hooks into Zen's sidebar to render active video streams.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(function () {
  if (window.__zzMediaflowLoaded) return;
  const undo = [];
  let retired = false;
  const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); undo.push(() => target.removeEventListener(type, fn, opts)); };
  const watching = observer => { undo.push(() => observer.disconnect()); return observer; };

  const LOG_PREFIX = "[Mediaflow]";
  const ACTOR_VERSION = "2.12.0";
  const CAPTIONS_PREF = "zzmedia.preview.captions";
  const CAPTIONS_WHEN_PIP_HIDDEN_PREF =
    "zzmedia.preview.captions-when-hidden";
  const CAPTION_MODES = new Set(["off", "on", "youtube"]);
  const log = (...a) => console.log(LOG_PREFIX, ...a);
  const warn = (...a) => console.warn(LOG_PREFIX, ...a);
  const err = (...a) => console.error(LOG_PREFIX, ...a);
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); warn(`${what} failed:`, error); } };
  const safe = (fn) => {
    try {
      return fn();
    } catch (_) {
      return undefined;
    }
  };

  const CONFIG = Object.freeze({
    GAP: 6,
    TAB_LIST_GAP: 6,
    ANIM_MS: 220,
    LAYOUT_ANIM_MS: 180,
    CAPTION_ANIM_MS: 180,
    CAPTION_GAP_GRACE_MS: 1000,
    ANIM_TAIL_MS: 350,
    DEFAULT_ASPECT: 16 / 9,
  });
  const LAYOUT_TRANSITION =
    `bottom ${CONFIG.LAYOUT_ANIM_MS}ms ease-out, ` +
    `left ${CONFIG.LAYOUT_ANIM_MS}ms ease-out, ` +
    `width ${CONFIG.LAYOUT_ANIM_MS}ms ease-out, ` +
    `height ${CONFIG.LAYOUT_ANIM_MS}ms ease-out`;
  const ANIM_TRANSITION =
    `opacity ${CONFIG.ANIM_MS}ms ease, ` +
    `transform ${CONFIG.ANIM_MS}ms ease, ${LAYOUT_TRANSITION}`;

  const musicPlayerUI = document.getElementById("zen-media-controls-toolbar");
  if (!musicPlayerUI) {
    err("Could not find the music player UI.");
    return;
  }

  window.__zzMediaflowLoaded = true;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const motionMs = ms => reducedMotion.matches ? 0 : ms;

  const pipIcon = document.querySelector("#picture-in-picture-button > .urlbar-icon");
  const nativePipImage = pipIcon && getComputedStyle(pipIcon).listStyleImage;
  const styleEl = document.createElement("style");
  styleEl.textContent = `
    @media (prefers-reduced-motion: reduce) {
      #zen-sidebar-pip-container, #zen-sidebar-pip-caption {
        transition: none !important;
        transform: none !important;
      }
    }
    #zen-sidebar-pip-container {
      --zzg-edge-owner: plain;
      position: fixed;
      background: transparent;
      display: none;
      border-radius: var(--zen-border-radius);
      overflow: hidden;
      contain: strict;
      z-index: 10;
      pointer-events: auto;
      -moz-window-dragging: no-drag;
      transform-origin: 50% 100%;
      transition: ${LAYOUT_TRANSITION};
      will-change: opacity, transform, bottom, left, width, height;
    }
    #zen-sidebar-pip-container[zzmf-clickable] { cursor: pointer; }
    #zen-sidebar-pip-container::after {
      content: "";
      position: absolute;
      inset: 0;
      box-sizing: border-box;
      border: 1px solid color-mix(in srgb, white 8%, transparent);
  --zzg-edge-owner: plain;
  border-color: color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-top, 100%), transparent) color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-right, 100%), transparent) color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-bottom, 100%), transparent) color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-left, 100%), transparent);
      border-radius: inherit;
      z-index: 1;
      pointer-events: none;
    }
    #zen-sidebar-pip-container > canvas {
      width: 100%;
      height: 100%;
      max-width: 100%;
      max-height: 100%;
      min-width: 0;
      min-height: 0;
      border-radius: calc(var(--zen-border-radius) + 2px);
      object-fit: fill;
      display: block;
    }
    #zen-sidebar-pip-caption {
      position: fixed;
      display: none;
      box-sizing: border-box;
      padding: 7px 10px;
      color: white;
      background: color-mix(in srgb, black 78%, transparent);
      border: 1px solid color-mix(in srgb, white 8%, transparent);
  --zzg-edge-owner: plain;
  border-color: color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-top, 100%), transparent) color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-right, 100%), transparent) color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-bottom, 100%), transparent) color-mix(in srgb, color-mix(in srgb, white 8%, transparent) var(--zzg-follow-left, 100%), transparent);
      border-radius: var(--zen-border-radius);
      box-shadow: 0 3px 12px rgb(0 0 0 / 28%);
      font: 600 12px/1.35 system-ui, sans-serif;
      text-align: center;
      text-wrap: balance;
      overflow-wrap: anywhere;
      max-height: calc(4.05em + 14px);
      overflow: hidden;
      z-index: 11;
      pointer-events: none;
      opacity: 0;
      transform: translateY(4px) scale(0.96);
      transform-origin: 50% 100%;
      transition: opacity ${CONFIG.CAPTION_ANIM_MS}ms ease,
                  transform ${CONFIG.CAPTION_ANIM_MS}ms ease;
      will-change: opacity, transform, bottom;
    }
    #zen-sidebar-pip-caption[zzmf-caption-visible="true"] {
      opacity: var(--zzmf-caption-opacity, 1);
      transform: translateY(0) scale(1);
    }
    [zzmf-reserve="true"] {
      margin-top: var(--zzmf-reserve) !important;
    }
    .zen-sidebar-pip-toggle {
      flex: 0 0 auto;
      max-width: 24px !important;
      max-height: 24px !important;
      width: 24px !important;
      height: 24px !important;
      margin: 0 2px !important;
      padding: 0 !important;
      box-sizing: border-box !important;
    }
    .zen-media-card:not([can-pip]) .zen-sidebar-pip-toggle {
      display: none !important;
    }
    .zzmf-pip-controls {
      position: absolute;
      inset: 0;
      z-index: 2;
      display: none;
      pointer-events: none;
      opacity: 0;
      transition: opacity 150ms ease;
      background: linear-gradient(to bottom, rgb(0 0 0 / 0.45), transparent 30%, transparent 62%, rgb(0 0 0 / 0.6));
      color: white;
      font: 600 11px/1 system-ui, sans-serif;
    }
    #zen-sidebar-pip-container[zzmf-controls] .zzmf-pip-controls { display: block; }
    #zen-sidebar-pip-container[zzmf-interacting] { transition: none !important; }
    #zen-sidebar-pip-container:is(:hover, :focus-within, [zzmf-paused]) .zzmf-pip-controls { opacity: 1; }
    .zzmf-pip-controls button {
      pointer-events: auto;
      appearance: none;
      position: absolute;
      width: 26px;
      height: 26px;
      padding: 0;
      border: none;
      border-radius: 50%;
      background: center / 16px no-repeat var(--zzmf-icon);
      -moz-context-properties: fill;
      fill: white;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .zzmf-pip-controls button:hover { background-color: rgb(255 255 255 / 0.18); }
    .zzmf-pip-controls :is(button, input):focus-visible { outline: 2px solid white; outline-offset: 1px; }
    @media (prefers-reduced-transparency: reduce), (forced-colors), (prefers-contrast) {
      #zen-sidebar-pip-caption { background: Canvas; color: CanvasText; }
      .zzmf-pip-controls button {
        background-color: Canvas;
        color: CanvasText;
        fill: CanvasText;
      }
      .zzmf-pip-controls button:hover { background-color: Highlight; color: HighlightText; fill: HighlightText; }
      .zzmf-pip-time { background: Canvas; color: CanvasText; }
      .zzmf-pip-controls :is(button, input):focus-visible { outline-color: CanvasText; }
    }
    .zzmf-pip-close { top: 4px; right: 4px; --zzmf-icon: url("chrome://browser/skin/zen-icons/close.svg"); }
    .zzmf-pip-popout { top: 4px; left: 4px; --zzmf-icon: var(--zzmf-popout-image); }
    .zzmf-pip-back, .zzmf-pip-play, .zzmf-pip-forward { top: calc(50% - 14px); }
    .zzmf-pip-play { left: calc(50% - 17px); width: 34px; height: 34px; top: calc(50% - 19px); background-size: 20px;
      --zzmf-icon: url("chrome://browser/skin/zen-icons/media-pause.svg"); }
    #zen-sidebar-pip-container[zzmf-paused] .zzmf-pip-play { --zzmf-icon: url("chrome://browser/skin/zen-icons/media-play.svg"); }
    .zzmf-pip-back { left: calc(50% - 56px); --zzmf-icon: url("chrome://browser/skin/zen-icons/arrow-rotate-anticlockwise.svg"); }
    .zzmf-pip-forward { left: calc(50% + 30px); --zzmf-icon: url("chrome://browser/skin/zen-icons/arrow-rotate-anticlockwise.svg"); transform: scaleX(-1); }
    .zzmf-pip-back::after, .zzmf-pip-forward::after {
      content: attr(data-step);
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      font-size: 7px;
    }
    .zzmf-pip-forward::after { transform: scaleX(-1); }
    .zzmf-volume {
      position: absolute;
      z-index: 5;
      display: flex;
      justify-content: center;
      width: 26px;
      height: 72px;
      padding: 6px 0;
      box-sizing: border-box;
      pointer-events: auto;
      border-radius: 8px;
      background: rgb(20 20 24 / 0.86);
      box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    }
    .zzmf-volume input { writing-mode: vertical-lr; direction: rtl; width: 16px; height: 100%; margin: 0; accent-color: white; cursor: pointer; }
    @media (prefers-reduced-transparency: reduce), (forced-colors), (prefers-contrast) {
      .zzmf-volume { background: Canvas; border: 1px solid CanvasText; }
      .zzmf-volume input { accent-color: Highlight; }
    }
    .zzmf-pip-mute { bottom: 3px; right: 4px; --zzmf-icon: url("chrome://browser/skin/zen-icons/media-unmute.svg"); }
    #zen-sidebar-pip-container[zzmf-muted] .zzmf-pip-mute { --zzmf-icon: url("chrome://browser/skin/zen-icons/media-mute.svg"); }
    .zzmf-pip-time { position: absolute; left: 8px; bottom: 11px; font-variant-numeric: tabular-nums; text-shadow: 0 1px 2px rgb(0 0 0 / 0.6); }
    .zzmf-pip-track {
      pointer-events: auto;
      appearance: none;
      position: absolute;
      left: 8px;
      width: calc(100% - 44px);
      bottom: 4px;
      height: 10px;
      margin: 0;
      padding: 0;
      border: none;
      background: transparent;
      cursor: pointer;
    }
    .zzmf-pip-track::-moz-range-track, .zzmf-pip-track::-moz-range-progress {
      height: 3px;
      border-radius: 2px;
    }
    .zzmf-pip-track::-moz-range-track { background: rgb(255 255 255 / 0.3); }
    .zzmf-pip-track::-moz-range-progress { background: var(--zen-primary-color, white); }
    .zzmf-pip-track::-moz-range-thumb { width: 0; height: 0; border: none; }
    .zzmf-pip-track:is(:hover, :focus-visible)::-moz-range-track,
    .zzmf-pip-track:is(:hover, :focus-visible)::-moz-range-progress { height: 5px; }
    #zen-sidebar-pip-container[zzmf-live] :is(.zzmf-pip-track, .zzmf-pip-time, .zzmf-pip-back, .zzmf-pip-forward) { display: none; }
    [zzmf-parked="true"] {
      display: none !important;
      visibility: collapse !important;
      width: 0 !important;
      height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      border: none !important;
    }
  `;
  document.documentElement.appendChild(styleEl);

  const pipContainer = document.createElement("div");
  pipContainer.id = "zen-sidebar-pip-container";
  const fallbackPipImage = Services.vc.compare(Services.appinfo.platformVersion, "162.0a1") >= 0
    ? 'url("resource://content-accessible/media/picture-in-picture-open.svg")'
    : 'url("chrome://global/skin/media/picture-in-picture-open.svg")';
  pipContainer.style.setProperty("--zzmf-popout-image", nativePipImage && nativePipImage !== "none" ? nativePipImage : fallbackPipImage);
  const canvasEl = document.createElement("canvas");
  const canvasCtx = canvasEl.getContext("2d", {
    alpha: false,
    desynchronized: true,
  });
  pipContainer.appendChild(canvasEl);
  document.documentElement.appendChild(pipContainer);

  const captionContainer = document.createElement("div");
  captionContainer.id = "zen-sidebar-pip-caption";
  captionContainer.setAttribute("aria-live", "off");
  document.documentElement.appendChild(captionContainer);

  let lastTop = -1,
    lastLeft = -1,
    lastWidth = -1;
  let lastVisible = null;
  let lastOpacity = NaN;
  let lastCaptionOpacity = NaN;
  let isStreaming = false;
  let userHidden = false;
  let scheduled = false;
  let activeUntil = 0;
  let playerSeen = true;
  let animating = false;
  let videoAspect = CONFIG.DEFAULT_ASPECT;
  let captionText = "";
  let captionHideTimer = null;
  let captionExitTimer = null;
  let browserWindowActive = true;
  let captureMaxDimension = -1;
  function getCaptionMode() {
    const mode = safe(() =>
      Services.prefs.getStringPref(CAPTIONS_PREF, "youtube"),
    );
    return CAPTION_MODES.has(mode) ? mode : "youtube";
  }
  let captionMode = getCaptionMode();
  let captionsWhenPipHidden = safe(() =>
    Services.prefs.getBoolPref(CAPTIONS_WHEN_PIP_HIDDEN_PREF, false),
  ) === true;

  function setCanvasDimensions(w, h) {
    if (!(w > 0) || !(h > 0)) return;
    if (canvasEl.width !== w) canvasEl.width = w;
    if (canvasEl.height !== h) canvasEl.height = h;
  }
  function clearCanvas() {
    safe(() => canvasCtx.clearRect(0, 0, canvasEl.width, canvasEl.height));
  }

  function setSourceDimensions(w, h) {
    if (!(w > 0) || !(h > 0)) return;
    const nextAspect = w / h;
    if (nextAspect !== videoAspect) {
      videoAspect = nextAspect;
      lastTop = lastLeft = lastWidth = -1;
      bump();
    }
  }

  let lastReserve = -1;
  function clearReserve() {
    musicPlayerUI.removeAttribute("zzmf-reserve");
    musicPlayerUI.style.removeProperty("--zzmf-reserve");
    lastReserve = -1;
  }
  function setReserve(px) {
    if (px === lastReserve) return;
    musicPlayerUI.setAttribute("zzmf-reserve", "true");
    musicPlayerUI.style.setProperty("--zzmf-reserve", px + "px");
    lastReserve = px;
    bump();
  }

  function getMediaTopEdge() {
    const baseRect = musicPlayerUI.getBoundingClientRect();
    let top = baseRect.top;
    const kids = musicPlayerUI.querySelectorAll(".zen-media-card");
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      const r = kid.getBoundingClientRect();
      if (r.width !== 0 && r.height !== 0 && r.top < top) {
        const style = window.getComputedStyle(kid);
        if (style.position === "absolute" || style.position === "fixed") {
          continue;
        }
        if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
          continue;
        }
        top = r.top;
      }
    }
    return {
      top,
      left: baseRect.left,
      width: baseRect.width,
    };
  }

  function getMediaPlayerVisibility() {
    if (musicPlayerUI.hidden || musicPlayerUI.hasAttribute("hidden")) {
      return { visible: false, opacity: 0 };
    }
    const cs = window.getComputedStyle(musicPlayerUI);
    if (cs.display === "none" || cs.visibility === "hidden") {
      return { visible: false, opacity: 0 };
    }
    if (musicPlayerUI.offsetParent === null && cs.position !== "fixed") {
      return { visible: false, opacity: 0 };
    }
    const r = musicPlayerUI.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) {
      return { visible: false, opacity: 0 };
    }
    const onScreen = r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
    return { visible: true, opacity: parseFloat(cs.opacity), onScreen };
  }

  function syncPosition() {
    scheduled = false;
    if (!isStreaming) return;

    const { visible, opacity, onScreen } = getMediaPlayerVisibility();
    const seen = visible && opacity > 0.01 && onScreen && !sidebarAway() && !downloadsCovering();
    if (seen !== playerSeen) {
      playerSeen = seen;
      _notifyTickState();
    }
    const pipVisible =
      seen &&
      !userHidden &&
      !sourceTabActive &&
      browserWindowActive;
    const captionVisible =
      seen &&
      captionMode !== "off" &&
      (!userHidden || captionsWhenPipHidden) &&
      !sourceTabActive &&
      browserWindowActive;
    const visibilityState = `${pipVisible}:${captionVisible}`;
    if (visibilityState !== lastVisible) {
      if (!pipVisible) {
        resetPreview(); restorePreviewFocus();
      }
      pipContainer.style.visibility = pipVisible ? "visible" : "hidden";
      captionContainer.style.visibility = captionVisible
        ? "visible"
        : "hidden";
      lastVisible = visibilityState;
    }
    if (!animating) {
      const op = userHidden ? 0 : opacity;
      if (op !== lastOpacity) {
        pipContainer.style.opacity = String(op);
        lastOpacity = op;
      }
      const captionOpacity = captionVisible ? opacity : 0;
      if (captionOpacity !== lastCaptionOpacity) {
        captionContainer.style.setProperty(
          "--zzmf-caption-opacity",
          String(captionOpacity),
        );
        lastCaptionOpacity = captionOpacity;
      }
    }

    if (pipVisible || captionVisible) {
      const {
        top: mediaTop,
        left,
        width: playerWidth,
      } = getMediaTopEdge();
      if (playerWidth !== 0) {
        let captionHeight = 0;
        let videoBottom = mediaTop - CONFIG.GAP;
        let captionTop = null;
        if (captionVisible && captionText) {
          const cs = captionContainer.style;
          cs.display = "block";
          cs.width = playerWidth + "px";
          cs.left = left + "px";
          captionHeight = Math.ceil(captionContainer.getBoundingClientRect().height);
          captionTop = mediaTop - CONFIG.GAP - captionHeight;
          cs.bottom = window.innerHeight - (mediaTop - CONFIG.GAP) + "px";
          if (pipVisible) videoBottom = captionTop - CONFIG.GAP;
        } else {
          captionContainer.style.display = "none";
        }

        if (preview.bottom !== null) videoBottom = preview.bottom;

        let height = 0;
        if (pipVisible) {
          let width = playerWidth;
          height = width / videoAspect;
          const maxHeight = Math.max(2, Math.min(playerWidth, window.innerHeight * 0.5));
          if (height > maxHeight) {
            height = maxHeight;
            width = height * videoAspect;
          }
          let adjustedLeft = left + (playerWidth - width) / 2;
          let shownWidth = width, shownHeight = height;
          const grow = preview.phase === "grown" ? hoverGrowth(width) : 1;
          if (grow > 1) {
            shownWidth = width * grow;
            shownHeight = shownWidth / videoAspect;
            const room = Math.max(2, videoBottom - 8);
            if (shownHeight > room) { shownHeight = room; shownWidth = room * videoAspect; }
            const towardRight = left + playerWidth / 2 < window.innerWidth / 2;
            adjustedLeft = towardRight ? adjustedLeft : adjustedLeft + width - shownWidth;
            adjustedLeft = Math.max(4, Math.min(window.innerWidth - shownWidth - 4, adjustedLeft));
          }

          if (preview.bounds) {
            shownWidth = preview.bounds.width;
            shownHeight = preview.bounds.height;
            adjustedLeft = preview.bounds.left;
            videoBottom = preview.bounds.bottom;
          }

          const nextCaptureMaxDimension = Math.max(
            160,
            Math.ceil(Math.max(shownWidth, shownHeight)),
          );
          if (nextCaptureMaxDimension !== captureMaxDimension) {
            captureMaxDimension = nextCaptureMaxDimension;
            const info = sourceBC ? actorRegistry.get(sourceBC.id) : null;
            info?.setMaxDimension?.(captureMaxDimension);
          }

          const top = videoBottom - shownHeight;
          if (
            top !== lastTop ||
            adjustedLeft !== lastLeft ||
            shownWidth !== lastWidth
          ) {
            const s = pipContainer.style;
            s.width = shownWidth + "px";
            s.height = shownHeight + "px";
            s.left = adjustedLeft + "px";
            s.bottom = window.innerHeight - videoBottom + "px";
            lastTop = top;
            lastLeft = adjustedLeft;
            lastWidth = shownWidth;
            activeUntil = performance.now() + CONFIG.ANIM_TAIL_MS;
          }
        }
        const above = (pipVisible ? height + CONFIG.GAP : 0) + (captionTop !== null ? captionHeight + CONFIG.GAP : 0);
        if (above && makeRoom) setReserve(Math.ceil(above + CONFIG.TAB_LIST_GAP));
        else clearReserve();
      }
    } else {
      captionContainer.style.display = "none";
      clearReserve();
    }

    if (performance.now() < activeUntil) schedule();
  }

  function schedule() {
    if (scheduled || !isStreaming) return;
    scheduled = true;
    requestAnimationFrame(syncPosition);
  }

  function bump() {
    activeUntil = performance.now() + CONFIG.ANIM_TAIL_MS;
    schedule();
  }

  function clearCaptionTimers() {
    if (captionHideTimer) {
      clearTimeout(captionHideTimer);
      captionHideTimer = null;
    }
    if (captionExitTimer) {
      clearTimeout(captionExitTimer);
      captionExitTimer = null;
    }
  }

  function clearCaptionImmediately() {
    clearCaptionTimers();
    captionContainer.removeAttribute("zzmf-caption-visible");
    captionContainer.textContent = "";
    captionContainer.style.display = "none";
    captionText = "";
    lastTop = lastLeft = lastWidth = -1;
  }

  function showCaption(next) {
    const wasEmpty = !captionText;
    clearCaptionTimers();
    captionText = next;
    captionContainer.textContent = next;
    lastTop = lastLeft = lastWidth = -1;
    if (isStreaming) bump();

    if (wasEmpty) {
      captionContainer.removeAttribute("zzmf-caption-visible");
      requestAnimationFrame(() => {
        if (!captionText) return;
        void captionContainer.getBoundingClientRect();
        captionContainer.setAttribute("zzmf-caption-visible", "true");
      });
    } else {
      captionContainer.setAttribute("zzmf-caption-visible", "true");
    }
  }

  function hideCaptionNow() {
    clearCaptionTimers();
    if (!captionText) {
      captionContainer.removeAttribute("zzmf-caption-visible");
      return;
    }
    captionContainer.removeAttribute("zzmf-caption-visible");
    captionExitTimer = setTimeout(() => {
      captionExitTimer = null;
      captionText = "";
      captionContainer.textContent = "";
      lastTop = lastLeft = lastWidth = -1;
      if (isStreaming) bump();
    }, motionMs(CONFIG.CAPTION_ANIM_MS));
  }

  function hideCaptionAfterGap() {
    if (!captionText || captionHideTimer || captionExitTimer) return;
    captionHideTimer = setTimeout(() => {
      captionHideTimer = null;
      captionContainer.removeAttribute("zzmf-caption-visible");
      captionExitTimer = setTimeout(() => {
        captionExitTimer = null;
        captionText = "";
        captionContainer.textContent = "";
        lastTop = lastLeft = lastWidth = -1;
        if (isStreaming) bump();
      }, motionMs(CONFIG.CAPTION_ANIM_MS));
    }, CONFIG.CAPTION_GAP_GRACE_MS);
  }

  function startTracking() {
    lastTop = lastLeft = lastWidth = -1;
    lastVisible = null;
    lastOpacity = NaN;
    lastCaptionOpacity = NaN;
    captureMaxDimension = -1;
    bump();
    _notifyTickState();
  }
  function stopTracking() {
    activeUntil = 0;
    clearReserve();
    sourceTabActive = false;
    _notifyTickState();
  }

  const preview = { phase: "rest", bottom: null, bounds: null, enteredAt: 0 };
  const HOVER_PREF = "zzmedia.preview.hover-size", CLICK_PREF = "zzmedia.preview.click-to-tab";
  function hoverGrowth(width) {
    if (hoverSize === "half") return Math.max(1, window.innerWidth * 0.5 / width);
    const k = parseFloat(hoverSize);
    return Number.isFinite(k) && k > 1 ? k : 1;
  }
  const clickToTab = () => safe(() => Services.prefs.getBoolPref(CLICK_PREF, true)) ?? true;
  const syncClickable = () => pipContainer.toggleAttribute("zzmf-clickable", clickToTab());
  syncClickable();
  safe(() => Services.prefs.addObserver(CLICK_PREF, syncClickable));
  undo.push(() => safe(() => Services.prefs.removeObserver(CLICK_PREF, syncClickable)));
  const ROOM_PREF = "zzmedia.preview.make-room";
  const LAYOUT_PREFS = [HOVER_PREF, ROOM_PREF, "zen.view.compact.hide-tabbar", "zen.view.use-single-toolbar"];
  let hoverSize, makeRoom, compactHides;
  const syncLayoutPrefs = () => {
    hoverSize = safe(() => Services.prefs.getStringPref(HOVER_PREF, "2")) ?? "2";
    makeRoom = safe(() => Services.prefs.getBoolPref(ROOM_PREF, false)) ?? false;
    compactHides = safe(() => Services.prefs.getBoolPref("zen.view.compact.hide-tabbar", true) ||
      Services.prefs.getBoolPref("zen.view.use-single-toolbar", false)) ?? true;
    bump();
  };
  syncLayoutPrefs();
  for (const p of LAYOUT_PREFS) {
    safe(() => Services.prefs.addObserver(p, syncLayoutPrefs));
    undo.push(() => safe(() => Services.prefs.removeObserver(p, syncLayoutPrefs)));
  }
  const SIDEBAR_SHOW_ATTRS = ["zen-has-hover", "zen-user-show", "zen-has-empty-tab",
    "flash-popup", "has-popup-menu", "movingtab", "zen-compact-mode-active"];
  let holdTimer = null;
  function holdSidebar(hold) {
    const cm = window.gZenCompactModeManager, side = cm?.sidebar;
    clearTimeout(holdTimer);
    if (!cm?.preference || !side) return;
    const id = "has-hover" + side.id;
    const keep = () => {
      safe(() => cm.clearFlashTimeout(id));
      if (!side.hasAttribute("zen-has-hover")) safe(() => cm._setElementExpandAttribute(side, true));
    };
    if (hold) {
      keep();
      holdTimer = setTimeout(() => { if (preview.phase !== "rest") keep(); }, (cm.HOVER_HACK_DELAY || 0) + 40);
    } else if (!side.matches(":hover") && !sidebarAway()) {
      const ms = safe(() => Services.prefs.getIntPref("zen.view.compact.sidebar-keep-hover.duration", 0)) ?? 0;
      safe(() => cm.flashElement(side, ms, id, "zen-has-hover"));
    }
  }
  undo.push(() => clearTimeout(holdTimer));
  const DELAY_PREF = "zzmedia.bar.hover-delay";
  let hoverDelay = 0, growTimer = null;
  const syncDelay = () => {
    hoverDelay = Math.max(0, parseFloat(safe(() => Services.prefs.getStringPref(DELAY_PREF, "0.3")) ?? "0.3") || 0);
    musicPlayerUI.style.setProperty("--zzmf-hover-delay", hoverDelay + "s");
    if (preview.phase === "waiting") previewPhase("waiting");
  };
  syncDelay();
  safe(() => Services.prefs.addObserver(DELAY_PREF, syncDelay));
  undo.push(() => {
    safe(() => Services.prefs.removeObserver(DELAY_PREF, syncDelay));
    resetPreview();
    musicPlayerUI.style.removeProperty("--zzmf-hover-delay");
  });
  function previewBounds() {
    const s = getComputedStyle(pipContainer);
    return { width: parseFloat(s.width), height: parseFloat(s.height),
      left: parseFloat(s.left), bottom: window.innerHeight - parseFloat(s.bottom) };
  }
  function previewPhase(phase) {
    if (phase !== "rest" && getComputedStyle(pipContainer).visibility !== "visible") phase = "rest";
    const wasRest = preview.phase === "rest";
    clearTimeout(growTimer);
    growTimer = null;
    preview.phase = phase;
    if (phase !== "held") preview.bounds = null;
    if (phase === "rest") { preview.bottom = null; preview.enteredAt = 0; }
    pipContainer.toggleAttribute("zzmf-interacting", phase === "held");
    if (phase === "waiting") growTimer = setTimeout(() => previewPhase("grown"),
      Math.max(0, preview.enteredAt + hoverDelay * 1000 - performance.now()));
    if (wasRest !== (phase === "rest")) holdSidebar(phase !== "rest");
    bump();
  }
  function resetPreview() { previewPhase("rest"); }
  on(pipContainer, "mouseenter", () => {
    preview.enteredAt = performance.now();
    preview.bottom ??= previewBounds().bottom;
    if (preview.phase !== "held") previewPhase("waiting");
  });
  on(pipContainer, "mouseleave", event => {
    if (preview.phase !== "held" || !(event.buttons & 1)) resetPreview();
  });
  function holdPreview() {
    if (preview.phase === "held") return;
    preview.bounds = previewBounds();
    preview.bottom = preview.bounds.bottom;
    previewPhase("held");
    lastTop = lastLeft = lastWidth = -1;
    syncPosition();
  }
  on(pipContainer, "focusin", holdPreview);
  function releasePreview(event) {
    if (preview.phase === "rest" || (event?.buttons & 1) || controls.matches(":hover")) return;
    if (!pipContainer.matches(":hover")) resetPreview();
    else previewPhase(performance.now() >= preview.enteredAt + hoverDelay * 1000 ? "grown" : "waiting");
  }
  on(pipContainer, "focusout", e => {
    if (pipContainer.contains(e.relatedTarget)) return;
    releasePreview();
  });
  on(window, "pointerup", releasePreview, true);
  on(window, "pointercancel", () => { if (preview.phase === "held") resetPreview(); }, true);
  on(pipContainer, "click", event => {
    if (!clickToTab() || event.button !== 0) return;
    const browser = safe(() => sourceBC?.top?.embedderElement);
    const tab = browser && gBrowser.getTabForBrowser(browser);
    if (!tab) return;
    if (window.gZenWorkspaces?.switchTabIfNeeded) window.gZenWorkspaces.switchTabIfNeeded(tab);
    else gBrowser.selectedTab = tab;
  });

  const VOLUME_PREF = "zzmedia.volume.scroll", TOAST = "zzmedia-volume";
  function showVolume(percent) {
    const manager = window.gZenUIManager;
    if (!manager?.showToast) return;
    manager.showToast(TOAST, { timeout: 1200 });
    const box = [...(document.getElementById("zen-toast-container")?.children || [])].find(n => n._messageId === TOAST);
    const label = box?.querySelector("label");
    if (!label) return;
    label.removeAttribute("data-l10n-id");
    label.textContent = `Volume ${percent}%`;
  }
  async function requestVolume(top, data) {
    const frames = top ? [top] : [];
    while (frames.length) {
      const bc = frames.shift();
      const percent = await safe(() => bc.currentWindowGlobal?.getActor("ZzMediaflow").sendQuery("ZenPiP:Volume", data))?.catch(error => { warnOnce("changing the preview volume", error); return null; });
      if (typeof percent === "number") return percent;
      safe(() => frames.push(...bc.children));
    }
    return null;
  }
  async function changeVolume(top, delta) {
    const percent = await requestVolume(top, { delta });
    if (percent === null) return;
    showVolume(percent);
    if (volumeBox.isConnected && volumeTop === top) volumeRange.value = String(percent);
  }
  const volumeBox = document.createElement("div");
  volumeBox.className = "zzmf-volume";
  const volumeRange = document.createElement("input");
  volumeRange.type = "range";
  volumeRange.min = "5";
  volumeRange.max = "100";
  volumeRange.step = "1";
  volumeRange.setAttribute("aria-label", "Volume");
  volumeBox.appendChild(volumeRange);
  let volumeTop = null, volumeButton = null, volumeTimer = 0;
  function closeVolume() {
    clearTimeout(volumeTimer);
    volumeBox.remove();
    volumeTop = volumeButton = null;
  }
  function keepVolume() { clearTimeout(volumeTimer); }
  function leaveVolume() {
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => {
      if (volumeRange.matches(":active") || volumeBox.matches(":hover") || volumeRange.matches(":focus-visible") || volumeButton?.matches(":hover")) return;
      closeVolume();
    }, 250);
  }
  async function openVolume(button, host, top) {
    keepVolume();
    if (!top || volumeButton === button) return;
    volumeButton = button;
    const percent = await requestVolume(top, {});
    if (volumeButton !== button) return;
    if (percent === null) { volumeButton = null; return; }
    volumeTop = top;
    volumeRange.value = String(percent);
    volumeBox.style.left = volumeBox.style.top = "0px";
    host.appendChild(volumeBox);
    const at = button.getBoundingClientRect(), box = volumeBox.getBoundingClientRect();
    volumeBox.style.left = `${at.x + (at.width - box.width) / 2 - box.x}px`;
    volumeBox.style.top = `${at.y - box.height - box.y}px`;
  }
  on(volumeRange, "input", () => { requestVolume(volumeTop, { value: volumeRange.valueAsNumber / 100 }); });
  for (const type of ["pointerdown", "mousedown", "click"]) on(volumeBox, type, event => event.stopPropagation());
  on(volumeBox, "mouseenter", keepVolume);
  on(volumeBox, "mouseleave", leaveVolume);
  on(volumeRange, "pointerup", leaveVolume);
  on(volumeRange, "blur", leaveVolume);
  const cardMute = event => {
    const front = window.gZenMediaController?.frontCard;
    const button = event.target.closest?.(".zen-media-mute-button");
    return button && front?.element.contains(button) ? { button, front } : null;
  };
  for (const type of ["mouseover", "focusin"]) on(musicPlayerUI, type, event => {
    const hit = cardMute(event);
    if (hit) openVolume(hit.button, hit.front.element, safe(() => hit.front.browser.browsingContext));
  });
  for (const type of ["mouseout", "focusout"]) on(musicPlayerUI, type, event => {
    if (cardMute(event)) leaveVolume();
  });
  undo.push(closeVolume);
  let wheelTravel = 0;
  function volumeWheel(event, top) {
    if (!top || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || !event.deltaY) return;
    if (!(safe(() => Services.prefs.getBoolPref(VOLUME_PREF, true)) ?? true)) return;
    event.preventDefault();
    event.stopPropagation();
    wheelTravel += event.deltaMode === 0 ? event.deltaY : event.deltaY * 16;
    if (Math.abs(wheelTravel) < 48) return;
    const delta = wheelTravel > 0 ? -0.05 : 0.05;
    wheelTravel = 0;
    changeVolume(top, delta);
  }
  on(pipContainer, "wheel", event => volumeWheel(event, sourceBC?.top), { passive: false });
  on(musicPlayerUI, "wheel", event => {
    if (pipContainer.contains(event.target)) return;
    volumeWheel(event, safe(() => window.gZenMediaController?.frontCard?.browser.browsingContext));
  }, { passive: false });

  const CONTROLS_PREF = "zzmedia.preview.controls", STEP_PREF = "zzmedia.preview.seek-step";
  const controls = document.createElement("div");
  controls.className = "zzmf-pip-controls";
  on(controls, "pointerdown", holdPreview);
  on(controls, "keydown", holdPreview);
  on(controls, "mouseleave", releasePreview);
  const control = (cls, label, act) => {
    const b = document.createElement("button");
    b.className = cls;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", e => { e.stopPropagation(); safe(act); });
    controls.appendChild(b);
    return b;
  };
  const tell = (action, value) => safe(() => actorRegistry.get(sourceBC?.id)?.control?.(action, value));
  const sourceTab = () => safe(() => gBrowser.getTabForBrowser(sourceBC?.top?.embedderElement)) || null;
  const seekStep = () => parseFloat(safe(() => Services.prefs.getStringPref(STEP_PREF, "10")) ?? "10") || 10;
  control("zzmf-pip-popout", "Open in Picture-in-Picture", () => tell("popout"));
  control("zzmf-pip-close", "Hide the preview", () => setUserHidden(true));
  const back = control("zzmf-pip-back", "Back", () => tell("seekBy", -seekStep()));
  const play = control("zzmf-pip-play", "Play", () => tell("toggle"));
  const forward = control("zzmf-pip-forward", "Forward", () => tell("seekBy", seekStep()));
  const mute = control("zzmf-pip-mute", "Mute tab", () => { sourceTab()?.toggleMuteAudio(); syncMuted(); });
  const time = document.createElement("span");
  time.className = "zzmf-pip-time";
  const track = document.createElement("input");
  track.type = "range";
  track.min = "0";
  track.max = "1";
  track.step = "0.001";
  track.value = "0";
  track.disabled = true;
  track.setAttribute("aria-label", "Video position");
  track.className = "zzmf-pip-track";
  controls.append(time, track);
  pipContainer.appendChild(controls);
  const nameControl = (button, label) => {
    if (button.title === label) return;
    button.title = label; button.setAttribute("aria-label", label);
  };
  const syncMuted = () => {
    const muted = !!sourceTab()?.linkedBrowser?.audioMuted;
    pipContainer.toggleAttribute("zzmf-muted", muted); nameControl(mute, muted ? "Unmute tab" : "Mute tab");
  };
  const syncControls = () => {
    const enabled = safe(() => Services.prefs.getBoolPref(CONTROLS_PREF, true)) ?? true;
    pipContainer.toggleAttribute("zzmf-controls", enabled);
    if (!enabled) { restorePreviewFocus(); resetPreview(); }
    for (const b of [back, forward]) b.dataset.step = String(seekStep());
    nameControl(back, `Back ${seekStep()} seconds`); nameControl(forward, `Forward ${seekStep()} seconds`);
  };
  syncControls();
  for (const p of [CONTROLS_PREF, STEP_PREF]) {
    safe(() => Services.prefs.addObserver(p, syncControls));
    undo.push(() => safe(() => Services.prefs.removeObserver(p, syncControls)));
  }
  const clock = t => {
    const s = Math.max(0, Math.floor(t)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };
  let dragging = false, lastDuration = 0, lastPlaybackState = null;
  on(track, "click", e => e.stopPropagation());
  on(track, "input", () => {
    dragging = true;
    const label = `${clock(track.valueAsNumber * lastDuration)} / ${clock(lastDuration)}`;
    time.textContent = label;
    track.setAttribute("aria-valuetext", label);
  });
  on(track, "change", () => {
    dragging = false;
    if (!track.disabled) tell("seekTo", track.valueAsNumber);
  });
  for (const event of ["pointercancel", "blur"]) on(track, event, () => {
    dragging = false;
    if (lastPlaybackState) updateControls(lastPlaybackState);
  });
  function updateControls(state) {
    lastPlaybackState = state;
    const { time: t, duration: d, paused } = state;
    pipContainer.toggleAttribute("zzmf-paused", !!paused);
    nameControl(play, paused ? "Play" : "Pause");
    const live = !(Number.isFinite(d) && d > 0);
    pipContainer.toggleAttribute("zzmf-live", live);
    syncMuted();
    lastDuration = live ? 0 : d;
    if (track.disabled !== live) track.disabled = live;
    if (live) {
      dragging = false;
      track.value = "0";
      time.textContent = "";
      track.removeAttribute("aria-valuetext");
      return;
    }
    if (dragging) return;
    const position = Number.isFinite(t) ? Math.max(0, Math.min(d, t)) : 0;
    track.value = String(position / d);
    const label = `${clock(position)} / ${clock(d)}`;
    if (time.textContent !== label) {
      time.textContent = label;
      track.setAttribute("aria-valuetext", label);
    }
  }

  on(musicPlayerUI, "mouseenter", bump);
  on(musicPlayerUI, "mouseleave", bump);
  for (const type of ["mouseenter", "focus"]) on(mute, type, () => openVolume(mute, controls, sourceBC?.top));
  for (const type of ["mouseleave", "blur"]) on(mute, type, leaveVolume);
  for (const ev of [
    "transitionrun",
    "transitionend",
    "animationstart",
    "animationend",
  ]) {
    on(musicPlayerUI, ev, bump);
  }

  watching(new ResizeObserver(bump)).observe(musicPlayerUI);

  watching(new MutationObserver(bump)).observe(musicPlayerUI, {
    attributes: true,
    attributeFilter: ["hidden", "style", "class", "open"],
  });
  on(window, "resize", bump);
  function sidebarAway() {
    const root = document.documentElement, toolbox = document.getElementById("navigator-toolbox");
    if (root.getAttribute("zen-compact-mode") !== "true" || !toolbox || root.hasAttribute("customizing")) return false;
    return compactHides && root.getAttribute("zen-renaming-tab") !== "true" &&
      !SIDEBAR_SHOW_ATTRS.some(a => toolbox.hasAttribute(a));
  }
  safe(() => {
    const toolbox = document.getElementById("navigator-toolbox");
    const showing = watching(new MutationObserver(bump));
    if (toolbox) showing.observe(toolbox, { attributes: true, attributeFilter: SIDEBAR_SHOW_ATTRS });
    showing.observe(document.documentElement, { attributes: true, attributeFilter: ["zen-compact-mode", "zen-renaming-tab", "customizing", "inDOMFullscreen"] });
  });

  function updateBrowserActivity() {
    const nextActive =
      document.visibilityState !== "hidden" &&
      window.windowState !== window.STATE_MINIMIZED &&
      safe(() => Services.focus.activeWindow === window) !== false;
    if (nextActive === browserWindowActive) return;
    browserWindowActive = nextActive;
    if (!browserWindowActive) {
      pipContainer.style.visibility = "hidden";
      captionContainer.style.visibility = "hidden";
      clearReserve();
    }
    if (isStreaming) bump();
    _notifyTickState();
  }

  on(window, "activate", updateBrowserActivity);
  on(window, "deactivate", updateBrowserActivity);
  on(window, "sizemodechange", updateBrowserActivity);
  on(document, "visibilitychange", updateBrowserActivity);
  const firstCheck = setTimeout(updateBrowserActivity, 0);
  undo.push(() => clearTimeout(firstCheck));

  const EYE_SVG =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='context-fill' fill-opacity='context-fill-opacity'>" +
    "<path d='M12 5c-7 0-11 7-11 7s4 7 11 7 11-7 11-7-4-7-11-7zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8z'/></svg>";
  const EYE_OFF_SVG =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='context-fill' fill-opacity='context-fill-opacity'>" +
    "<path d='M2 2l20 20-1.4 1.4-3.5-3.5A12 12 0 0 1 12 21C5 21 1 14 1 14a20 20 0 0 1 4.6-5.6L.6 3.4 2 2zm10 6a4 4 0 0 1 4 4c0 .6-.1 1.1-.3 1.6l-5.3-5.3c.5-.2 1-.3 1.6-.3zM12 5c7 0 11 7 11 7a20 20 0 0 1-3.7 4.6l-2.1-2.1A8 8 0 0 0 12 7c-.7 0-1.4.1-2 .3L7.7 5C9 4.4 10.4 5 12 5z'/></svg>";
  const eyeUrl = (svg) =>
    `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
  const EYE_URL = eyeUrl(EYE_SVG);
  const EYE_OFF_URL = eyeUrl(EYE_OFF_SVG);
  const STRIPPED_ATTRS = [
    "command",
    "oncommand",
    "onclick",
    "data-l10n-id",
    "style",
    "hidden",
    "collapsed",
    "disabled",
    "aria-hidden",
  ];

  let sourceBC = null;
  let sourceTabActive = false;
  const availableSources = new Map();
  let chosenSource = null;
  const downloadsCovering = () => !!document.querySelector("#zen-sidebar-foot-buttons[zen-library-stack-open], #TabsToolbar-customization-target[zen-library-stack-closing]");
  const actorRegistry = new Map();

  const togglesByNativeButton = new Map();
  const sourceItems = new Set();
  function updateSourceMenu() {
    for (const item of sourceItems) {
      if (!item.isConnected || item.zzmfEligible()) continue;
      const popup = item.closest("menupopup"), focused = document.activeElement === item;
      item.remove(); sourceItems.delete(item);
      if (focused) ([...popup.querySelectorAll("menuitem")].find(n => !n.hidden && !n.disabled) || popup.anchorNode)?.focus();
    }
  }

  function usableSource(source, tab = null) {
    if (retired || !source || availableSources.get(source.bc.id) !== source || !actorRegistry.has(source.bc.id) || source.bc.isDiscarded) return false;
    const browser = source.bc.top?.embedderElement, actual = browser && gBrowser.getTabForBrowser(browser);
    return !!actual?.isConnected && !actual.closing && (!tab || tab === actual) && source.width > 0 && source.height > 0;
  }
  function sourceForToggle(native) {
    const front = window.gZenMediaController?.frontCard;
    if (!front || front.element !== native.closest(".zen-media-card")) return null;
    const tab = gBrowser.getTabForBrowser(front.browser);
    return [...availableSources.values()].find(source => usableSource(source, tab)) || null;
  }
  function restorePreviewFocus() {
    if (!pipContainer.contains(document.activeElement)) return;
    const owner = [...togglesByNativeButton.values()].find(toggle => toggle.isConnected && toggle.getClientRects().length);
    (owner || window.gZenMediaController?.frontCard?.element.querySelector("button:not([hidden]), toolbarbutton:not([hidden])"))?.focus();
  }
  function syncToggleIcons() {
    for (const [nativeButton, toggle] of togglesByNativeButton) {
      if (!nativeButton.isConnected || !toggle.isConnected) {
        togglesByNativeButton.delete(nativeButton);
        continue;
      }
      const source = sourceForToggle(nativeButton);
      const showing = source?.bc.id === sourceBC?.id && !userHidden;
      const put = (name, value) => { if (toggle.getAttribute(name) !== value) toggle.setAttribute(name, value); };
      const label = showing ? "Hide sidebar video" : "Show this video in sidebar";
      put("aria-label", label); put("tooltiptext", label);
      const icon = showing ? EYE_URL : EYE_OFF_URL;
      if (toggle.style.listStyleImage !== icon) {
        toggle.style.listStyleImage = icon;
      }
    }
  }

  const parked = new Map();
  function unparkNativePipButton(btn) {
    const saved = parked.get(btn);
    if (!saved) return;
    if (btn.style.display === "none") {
      if (saved.display) btn.style.setProperty("display", saved.display, saved.priority);
      else btn.style.removeProperty("display");
    }
    if (btn.getAttribute("aria-hidden") === "true") {
      if (saved.aria === null) btn.removeAttribute("aria-hidden"); else btn.setAttribute("aria-hidden", saved.aria);
    }
    btn.removeAttribute("zzmf-parked"); parked.delete(btn);
  }
  function parkNativePipButton(btn) {
    if (!parked.has(btn)) parked.set(btn, { display: btn.style.getPropertyValue("display"),
      priority: btn.style.getPropertyPriority("display"), aria: btn.getAttribute("aria-hidden") });
    if (btn.getAttribute("zzmf-parked") !== "true") {
      btn.setAttribute("zzmf-parked", "true");
    }
    if (btn.style.display !== "none") {
      btn.style.display = "none";
    }
    if (btn.getAttribute("aria-hidden") !== "true") {
      btn.setAttribute("aria-hidden", "true");
    }
  }

  function buildToggle(template) {
    const btn = template.cloneNode(true);
    btn.removeAttribute("id");
    btn.classList.remove("zen-media-pip-button");
    btn.classList.add("zen-sidebar-pip-toggle");
    btn.removeAttribute("zzmf-parked");
    btn.setAttribute("zzmf-toggle", "true");
    for (const a of STRIPPED_ATTRS) btn.removeAttribute(a);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const source = sourceForToggle(template);
      if (!source) return;
      const showing = sourceBC?.id === source.bc.id && !userHidden;
      if (!showing) window.ZzMediaflowController?.chooseSource(source.bc.id);
      setUserHidden(showing);
    });
    return btn;
  }

  function setUserHidden(hidden) {
    if (hidden) restorePreviewFocus();
    userHidden = hidden;
    syncToggleIcons();
    if (userHidden) clearReserve();
    bump();
    _notifyTickState();
  }

  function placeToggles() {
    for (const [nativeButton, toggle] of togglesByNativeButton) {
      if (!nativeButton.isConnected || !toggle.isConnected || !sourceForToggle(nativeButton)) {
        if (document.activeElement === toggle) window.gZenMediaController?.frontCard?.element.querySelector("button, toolbarbutton")?.focus();
        toggle.remove(); unparkNativePipButton(nativeButton);
        togglesByNativeButton.delete(nativeButton);
      }
    }

    for (const nativeButton of musicPlayerUI.querySelectorAll(".zen-media-pip-button")) {
      if (!sourceForToggle(nativeButton)) continue;
      const existingToggle = togglesByNativeButton.get(nativeButton);
      if (existingToggle?.isConnected) {
        parkNativePipButton(nativeButton);
        continue;
      }
      if (!nativeButton.parentNode) continue;
      const toggle = buildToggle(nativeButton);
      nativeButton.parentNode.insertBefore(toggle, nativeButton);
      togglesByNativeButton.set(nativeButton, toggle);
      parkNativePipButton(nativeButton);
    }
    syncToggleIcons();
    updateSourceMenu();
  }

  placeToggles();
  const affectsToggles = r => r.type === "childList"
    ? [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1)
    : !r.target.hasAttribute?.("zzmf-toggle");
  watching(new MutationObserver(records => {
    if (records.some(affectsToggles)) placeToggles();
  })).observe(musicPlayerUI, {
    attributes: true,
    attributeFilter: ["hidden", "style", "class", "collapsed"],
    childList: true,
    subtree: true,
  });


  const captionsPrefObserver = {
    observe() {
      const nextMode = getCaptionMode();
      const nextWhenHidden = safe(() =>
        Services.prefs.getBoolPref(CAPTIONS_WHEN_PIP_HIDDEN_PREF, false),
      ) === true;
      if (nextMode === captionMode &&
          nextWhenHidden === captionsWhenPipHidden) return;
      captionMode = nextMode;
      captionsWhenPipHidden = nextWhenHidden;
      if (captionMode === "off") clearCaptionImmediately();
      if (isStreaming) bump();
      _notifyTickState();
    },
  };
  safe(() => Services.prefs.addObserver(CAPTIONS_PREF, captionsPrefObserver));
  safe(() => Services.prefs.addObserver(
    CAPTIONS_WHEN_PIP_HIDDEN_PREF,
    captionsPrefObserver,
  ));
  undo.push(() => {
    safe(() => Services.prefs.removeObserver(CAPTIONS_PREF, captionsPrefObserver));
    safe(() => Services.prefs.removeObserver(
      CAPTIONS_WHEN_PIP_HIDDEN_PREF,
      captionsPrefObserver,
    ));
  });

  function isTabPlaying(bc) {
    if (!bc) return false;
    try {
      for (const tab of gBrowser.tabs) {
        if (tab.linkedBrowser?.browsingContext?.id === bc.top.id) {
          return tab.hasAttribute("soundplaying");
        }
      }
    } catch (_) {}
    return false;
  }

  function _notifyTickState() {
    const frameProcessingActive =
      isStreaming && playerSeen && !userHidden && !sourceTabActive && browserWindowActive && !downloadsCovering();
    const info = sourceBC ? actorRegistry.get(sourceBC.id) : null;
    if (!info) return;

    const captionProcessingActive =
      isStreaming &&
      playerSeen &&
      captionMode !== "off" &&
      !sourceTabActive &&
      browserWindowActive &&
      (!userHidden || captionsWhenPipHidden) && !downloadsCovering();
    info.setProcessingActive(
      frameProcessingActive || captionProcessingActive,
      captionMode,
      captionProcessingActive,
    );
    if (frameProcessingActive) {
      info.startTick(info.win || window);
    } else {
      info.stopTick();
    }
  }

  const sourceFrames = new Map(), sourceTimers = new Map();
  let sourceEpoch = 0;
  function cancelSourceMotion() {
    sourceEpoch++;
    for (const id of sourceFrames.keys()) cancelAnimationFrame(id);
    for (const id of sourceTimers.keys()) clearTimeout(id);
    sourceFrames.clear(); sourceTimers.clear(); animating = false;
  }
  function sourceFrame(fn) {
    if (reducedMotion.matches) { fn(); return null; }
    const epoch = sourceEpoch;
    const run = () => { sourceFrames.delete(id); if (!retired && epoch === sourceEpoch) fn(); };
    const id = requestAnimationFrame(run);
    sourceFrames.set(id, run); return id;
  }
  function sourceDelay(fn, ms) {
    if (reducedMotion.matches) { fn(); return null; }
    const epoch = sourceEpoch;
    const run = () => { sourceTimers.delete(id); if (!retired && epoch === sourceEpoch) fn(); };
    const id = setTimeout(run, ms);
    sourceTimers.set(id, run); return id;
  }
  on(reducedMotion, "change", () => {
    if (!reducedMotion.matches) return;
    for (const [id, run] of [...sourceFrames]) { cancelAnimationFrame(id); run(); }
    for (const [id, run] of [...sourceTimers]) { clearTimeout(id); run(); }
    if (captionExitTimer) hideCaptionNow();
    bump();
  });
  undo.push(cancelSourceMotion);
  window.ZzMediaflowController = {
    getActiveBC() {
      return sourceBC;
    },
    drawFrame(frame) {
      const { buf, width, height } = frame;
      safe(() => updateControls(frame));
      try {
        setCanvasDimensions(width, height);
        const img = new ImageData(new Uint8ClampedArray(buf), width, height);
        canvasCtx.putImageData(img, 0, 0);
      } catch (e) {
        err("drawFrame error:", e?.name, e?.message);
      }
    },
    updateControls,
    setCaption(text) {
      if (captionMode === "off") {
        clearCaptionImmediately();
        return;
      }
      const next = String(text || "").replace(/\s+/g, " ").trim().slice(0, 1000);
      if (next) {
        if (next === captionText && !captionHideTimer && !captionExitTimer) return;
        showCaption(next);
      } else {
        hideCaptionAfterGap();
      }
    },
    hideCaption() {
      hideCaptionNow();
    },
    setSourceTabActive(active) {
      if (sourceTabActive === active) return;
      sourceTabActive = active;
      if (sourceTabActive) clearReserve();
      if (isStreaming) bump();
      _notifyTickState();
    },
    isSource(id, owner) { return actorRegistry.get(id)?.owner === owner; },
    registerSource(id, callbacks) {
      const old = actorRegistry.get(id);
      if (old && old.owner !== callbacks.owner) { old.stopTick(); old.setProcessingActive(false, "off", false); }
      actorRegistry.set(id, callbacks);
    },
    unregisterSource(id, owner) {
      if (actorRegistry.get(id)?.owner !== owner) return false;
      actorRegistry.delete(id);
      return true;
    },
    chooseSource(id = null) {
      if (retired || (id !== null && !usableSource(availableSources.get(id))) || id === null && chosenSource === null) return false;
      chosenSource = id;
      if (id !== null) setUserHidden(false);
      const next = id === null ? [...availableSources.values()].find(s => isTabPlaying(s.bc)) || availableSources.values().next().value : availableSources.get(id);
      if (next) this._activateSource(next.width, next.height, next.bc);
      return true;
    },
    offerVideo(width, height, browsingContext) {
      const id = browsingContext.id;
      availableSources.set(id, { bc: browsingContext, width, height });
      placeToggles();
      if (chosenSource !== null && chosenSource !== id && availableSources.has(chosenSource)) return;

      if (chosenSource === null && sourceBC && sourceBC.id !== id && isTabPlaying(sourceBC)) {
        log("source queued (existing still playing):", id, "active:", sourceBC.id);
        return;
      }

      this._activateSource(width, height, browsingContext);
    },
    notifySourceStopped(bc) {
      const old = actorRegistry.get(bc.id); old?.stopTick(); old?.setProcessingActive(false, "off", false);
      actorRegistry.delete(bc.id);
      availableSources.delete(bc.id);
      placeToggles();
      if (chosenSource === bc.id) chosenSource = null;
      if (sourceBC?.id === bc.id) this.hideVideo();
    },
    _activateSource(width, height, browsingContext) {
      cancelSourceMotion();
      log("showVideo", width, "x", height, "tab", browsingContext?.id);
      setSourceDimensions(width, height);
      const previousSourceBC = sourceBC;
      const nextSourceBC = browsingContext || null;
      const sourceChanged =
        previousSourceBC && nextSourceBC && previousSourceBC.id !== nextSourceBC.id;
      if (sourceChanged) {
        resetPreview();
        const previous = actorRegistry.get(previousSourceBC.id);
        previous?.setProcessingActive(false, captionMode, false);
        previous?.stopTick();
        clearCaptionImmediately();
        clearCanvas();
      }
      sourceBC = nextSourceBC;
      syncToggleIcons();
      dragging = false;
      updateControls({ time: 0, duration: 0, paused: false });

      if (sourceBC) {
        try {
          sourceTabActive = gBrowser?.selectedBrowser?.browsingContext?.id === sourceBC.top.id;
        } catch (_) {
          sourceTabActive = false;
        }
      }

      const wasStreaming = isStreaming;
      isStreaming = true;
      startTracking();

      if (wasStreaming && !sourceChanged) {
        const s = pipContainer.style;
        s.opacity = userHidden || sourceTabActive ? "0" : "1";
        s.visibility = userHidden || sourceTabActive ? "hidden" : "visible";
        s.transform = "";
        return;
      }

      const s = pipContainer.style;
      s.display = "block";
      s.visibility = userHidden || sourceTabActive ? "hidden" : "visible";

      if (!sourceTabActive) {
        animating = true;
        s.transition = "none";
        s.opacity = "0";
        s.transform = "scale(0.9) translateY(8px)";
        void pipContainer.getBoundingClientRect();

        sourceFrame(() => {
          s.transition = ANIM_TRANSITION;
          sourceFrame(() => {
            s.opacity = userHidden ? "0" : "1";
            s.transform = "scale(1) translateY(0)";
          });
        });
        sourceDelay(() => {
          animating = false;
          lastOpacity = NaN;
          lastCaptionOpacity = NaN;
          s.transition = "";
        }, CONFIG.ANIM_MS + 60);
      }
    },

    hideVideo() {
      cancelSourceMotion();
      log("hideVideo");
      if (!isStreaming) return;

      animating = true;
      const s = pipContainer.style;
      s.transition = "none";
      s.opacity = userHidden ? "0" : "1";
      s.transform = "scale(1) translateY(0)";
      void pipContainer.getBoundingClientRect();

      sourceFrame(() => {
        s.transition = ANIM_TRANSITION;
        sourceFrame(() => {
          s.opacity = "0";
          s.transform = "scale(0.9) translateY(8px)";
        });
      });

      sourceDelay(() => {
        animating = false;
        clearCanvas();
        clearCaptionImmediately();
        sourceBC = null;
        s.display = "none";
        s.transition = "";
        s.transform = "";
        isStreaming = false;
        stopTracking();
        lastOpacity = NaN;
        lastCaptionOpacity = NaN;
        lastVisible = null;

        if (availableSources.size > 0) {
          const next = availableSources.get(chosenSource) || availableSources.values().next().value;
          this._activateSource(next.width, next.height, next.bc);
        }
      }, CONFIG.ANIM_MS + 60);
    },
  };

  function placeItem(menu, node, order) {
    node.setAttribute("data-zz-order", order);
    menu.insertBefore(node, [...menu.children].find(n => n !== node && Number(n.getAttribute("data-zz-order")) > order) || null);
  }
  on(window, "popupshowing", event => {
    if (event.target.id !== "tabContextMenu") return;
    for (const item of sourceItems) item.remove(); sourceItems.clear();
    const tab = event.target.triggerNode?.closest?.(".tabbrowser-tab") || event.target.anchorNode?.closest?.(".tabbrowser-tab") || window.TabContextMenu?.contextTab;
    if (!tab?.isConnected || tab.closing || tab.closest?.("zen-library, [zen-library-copy]")) return;
    const sources = [...availableSources.values()].filter(source => usableSource(source, tab));
    for (const [i, source] of sources.entries()) {
      const owner = actorRegistry.get(source.bc.id)?.owner;
      const item = document.createXULElement("menuitem");
      item.setAttribute("data-zz-action", "mediaflow--sidebar-source");
      item.zzmfEligible = () => usableSource(source, tab) && actorRegistry.get(source.bc.id)?.owner === owner;
      item.setAttribute("label", "Show this video in sidebar" + (sources.length > 1 ? ` (${i + 1})` : ""));
      item.addEventListener("command", () => {
        if (item.zzmfEligible()) window.ZzMediaflowController?.chooseSource(source.bc.id);
      });
      placeItem(event.target, item, 230); sourceItems.add(item);
    }
    const manual = availableSources.get(chosenSource);
    if (usableSource(manual, tab)) {
      const automatic = document.createXULElement("menuitem");
      automatic.setAttribute("data-zz-action", "mediaflow--sidebar-automatic");
      automatic.zzmfEligible = () => chosenSource === manual.bc.id && usableSource(manual, tab);
      automatic.setAttribute("label", "Sidebar video: Automatic");
      automatic.addEventListener("command", () => { if (automatic.zzmfEligible()) window.ZzMediaflowController?.chooseSource(); });
      placeItem(event.target, automatic, 230); sourceItems.add(automatic);
    }
  });
  undo.push(() => { for (const item of sourceItems) item.remove(); sourceItems.clear(); });
  const downloadState = watching(new MutationObserver(() => { _notifyTickState(); bump(); }));
  for (const id of ["zen-sidebar-foot-buttons", "TabsToolbar-customization-target"]) {
    const host = document.getElementById(id);
    if (host) downloadState.observe(host, { attributes: true, attributeFilter: ["zen-library-stack-open", "zen-library-stack-closing"] });
  }
  on(window, "TabClose", event => {
    for (const { bc } of [...availableSources.values()]) if (bc.top.id === event.target.linkedBrowser?.browsingContext?.id)
      window.ZzMediaflowController.notifySourceStopped(bc);
  }, true);

  function scanOpenDocuments(browsers) {
    try {
      for (const browser of browsers) {
        const pending = [browser.browsingContext];
        while (pending.length) {
          const bc = pending.pop();
          if (!bc) continue;
          safe(() => bc.currentWindowGlobal?.getActor("ZzMediaflow").sendAsyncMessage("ZenPiP:Scan"));
          safe(() => pending.push(...bc.children));
        }
      }
    } catch (e) {
      warn("Could not scan open tabs:", e);
    }
  }

  try {
    const id = /^chrome:\/\/sine\/content\/([^/]+)\//.exec(Components.stack.filename)?.[1] || "zz-mediaflow";
    let modUri;
    try {
      modUri = Cc["@mozilla.org/chrome/chrome-registry;1"].getService(Ci.nsIChromeRegistry)
        .convertChromeURL(Services.io.newURI(`chrome://sine/content/${id}/`));
    } catch {
      const modDir = Services.dirsvc.get("ProfD", Ci.nsIFile);
      for (const seg of ["chrome", "sine-mods", id]) modDir.append(seg);
      modUri = Services.io.newFileURI(modDir);
    }
    const resProto = Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler);
    if (!resProto.hasSubstitution("zz-mediaflow")) {
      resProto.setSubstitution("zz-mediaflow", modUri);
    }
    log("resource mapped to:", modUri.spec);

    ChromeUtils.registerWindowActor("ZzMediaflow", {
      parent: {
        esModuleURI: `resource://zz-mediaflow/parent-actor.sys.mjs?v=${ACTOR_VERSION}`,
      },
      child: {
        esModuleURI: `resource://zz-mediaflow/content-actor.sys.mjs?v=${ACTOR_VERSION}`,
        events: {
          DOMContentLoaded: {},
          pageshow: {},
          play: { capture: true, mozSystemGroup: true },
          playing: { capture: true, mozSystemGroup: true },
          loadedmetadata: { capture: true, mozSystemGroup: true },
          canplay: { capture: true, mozSystemGroup: true },
          pause: { capture: true, mozSystemGroup: true },
          ended: { capture: true, mozSystemGroup: true },
          emptied: { capture: true, mozSystemGroup: true },
          volumechange: { capture: true, mozSystemGroup: true },
          durationchange: { capture: true, mozSystemGroup: true },
          seeked: { capture: true, mozSystemGroup: true },
        },
      },
      messageManagerGroups: ["browsers"],
      allFrames: true,
      safeForUntrustedWebProcess: true,
    });
  } catch (e) {
    if (e.name !== "NotSupportedError")
      err("Failed to register JSWindowActor:", e);
  }

  on(window, "EndSwapDocShells", event => {
    for (const { bc } of [...availableSources.values()]) if (bc.topChromeWindow !== window)
      window.ZzMediaflowController.notifySourceStopped(bc);
    scanOpenDocuments([event.target]);
  }, true);

  scanOpenDocuments(gBrowser?.browsers || []);

  fetch("resource://zz-mediaflow/preferences.json").then(r => r.json()).then(rows => {
    const defaults = Services.prefs.getDefaultBranch("");
    for (const { property, defaultValue } of rows) {
      if (typeof defaultValue === "boolean") safe(() => defaults.setBoolPref(property, defaultValue));
      else if (typeof defaultValue === "string") safe(() => defaults.setStringPref(property, defaultValue));
    }
  }).catch(e => warn("Could not read the default settings:", e));

  const EXPANDED_PREF = "zzmedia.bar.always-expanded";
  const remeasure = () => {
    if (retired || musicPlayerUI.hidden || musicPlayerUI.matches(":hover")) return;
    const front = window.gZenMediaController?.frontCard?.element;
    if (front && !front.matches("[zen-removing], [zen-hiding]")) {
      musicPlayerUI.style.setProperty("--zen-media-collapsed-height", front.getBoundingClientRect().height + "px");
    }
  };
  let remeasureTimer = null;
  const sizes = new ResizeObserver(remeasure);
  const watchCards = () => {
    sizes.disconnect();
    if (retired || !Services.prefs.getBoolPref(EXPANDED_PREF, false)) return;
    const front = window.gZenMediaController?.frontCard?.element;
    if (front && front.isConnected && !front.matches("[zen-removing], [zen-hiding]")) sizes.observe(front);
    remeasure();
  };
  const cards = new MutationObserver(watchCards);
  const onPref = () => {
    clearTimeout(remeasureTimer); remeasureTimer = null;
    sizes.disconnect(); cards.disconnect();
    if (retired) return;
    if (Services.prefs.getBoolPref(EXPANDED_PREF, false)) {
      cards.observe(musicPlayerUI, { childList: true, subtree: true, attributes: true,
        attributeFilter: ["zen-removing", "zen-hiding"] });
      watchCards();
    }
    remeasureTimer = setTimeout(() => { remeasureTimer = null; remeasure(); }, 350);
  };
  Services.prefs.addObserver(EXPANDED_PREF, onPref);
  onPref();
  undo.push(() => {
    Services.prefs.removeObserver(EXPANDED_PREF, onPref);
    sizes.disconnect(); cards.disconnect(); clearTimeout(remeasureTimer);
  });

  let tries = 0, retry = null;
  const askZen = () => {
    retry = null;
    if (retired) return;
    const playing = document.querySelectorAll(".tabbrowser-tab[soundplaying]:not(zen-library *)");
    if (playing.length <= musicPlayerUI.querySelectorAll(":scope > .zen-media-card.playing").length) return;
    for (const tab of playing) {
      const c = safe(() => tab.linkedBrowser.browsingContext.mediaController);
      if (c?.isActive && c.isPlaying) safe(() => window.gZenMediaController.onAudioPlaybackStarted(tab.linkedBrowser));
    }
    if (++tries < 8) retry = setTimeout(askZen, 2000);
  };
  const askSoon = () => { tries = 0; clearTimeout(retry); retry = setTimeout(askZen, 1500); };
  const onSound = e => { if (e.detail?.changed?.includes("soundplaying")) askSoon(); };
  window.addEventListener("TabAttrModified", onSound);
  watching(new MutationObserver(records => {
    if (records.some(r => [...r.removedNodes].some(n => n.classList?.contains("zen-media-card")))) askSoon();
  })).observe(musicPlayerUI, { childList: true });
  askSoon();
  undo.push(() => { window.removeEventListener("TabAttrModified", onSound); clearTimeout(retry); });

  const retire = () => {
    if (retired) return;
    retired = true;
    for (const info of actorRegistry.values()) safe(() => { info.stopTick(); info.setProcessingActive(false, "off", false); });
    actorRegistry.clear();
    availableSources.clear(); chosenSource = null;
    for (const fn of undo.splice(0).reverse()) safe(fn);
    clearCaptionTimers();
    isStreaming = false;
    activeUntil = 0;
    safe(clearReserve);
    for (const [nativeButton, toggle] of togglesByNativeButton) {
      toggle.remove();
      unparkNativePipButton(nativeButton);
    }
    togglesByNativeButton.clear();
    musicPlayerUI.style.removeProperty("--zen-media-collapsed-height");
    for (const el of [styleEl, pipContainer, captionContainer]) el.remove();
    delete window.ZzMediaflowController;
    delete window.__zzMediaflowLoaded;
    const others = [...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && w.ZzMediaflowController);
    if (!others) safe(() => ChromeUtils.unregisterWindowActor("ZzMediaflow"));
  };
  window.addEventListener("unload", retire, { once: true });
  safe(() => window.addUnloadListener?.(retire));

  log("Mediaflow initialized.");
})();
