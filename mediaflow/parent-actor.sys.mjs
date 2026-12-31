const QUALITY_TIERS = ["640", "480", "360", "240"];
const DEFAULT_FPS = 15;
const SLOW_FRAME_RATIO = 1.5;
const FAST_FRAME_RATIO = 0.5;
const SLOW_FRAMES_BEFORE_DOWNGRADE = 3;
const FAST_FRAMES_BEFORE_UPGRADE = 30;
const SAFETY_TICK_MS = 500;
const CAPTION_TICK_MS = 50;

const warned = new Set();
const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Mediaflow] ${what} failed:`, error); } };

export class ZzMediaflowParent extends JSWindowActorParent {
  async receiveMessage(msg) {
    if (this.manager && this.browsingContext.currentWindowGlobal && this.manager !== this.browsingContext.currentWindowGlobal) return;
    const win = this.browsingContext.topChromeWindow;
    if (!win) {
      console.error("[Mediaflow/parent] No chrome window available");
      return;
    }
    const controller = win.ZzMediaflowController;

    switch (msg.name) {
      case "ZenPiP:MirrorStarted": {
        console.log("[Mediaflow/parent] MirrorStarted from tab", this.browsingContext.id, msg.data.width, "x", msg.data.height);
        this._captionable = msg.data.captions !== false;
        if (controller) {
          controller.registerSource(this.browsingContext.id, {
            owner: this,
            startTick: (w) => { this._startTicking(w); },
            stopTick: () => { this._stopTicking(); },
            setProcessingActive: (active, captionMode, captionsActive) => {
              this._setProcessingActive(active, captionMode, captionsActive);
            },
            setMaxDimension: (maxDimension) => {
              this._setMaxDimension(maxDimension);
            },
            control: (action, value) => {
              try { this.sendAsyncMessage("ZenPiP:Control", { action, value }); } catch (error) { warnOnce("sending a video control", error); }
            },
            win,
          });
          controller.offerVideo(msg.data.width, msg.data.height, this.browsingContext);
        }
        break;
      }

      case "ZenPiP:Frame": {
        if (!this._isShownSource(controller)) return;

        try {
          controller.drawFrame(msg.data);
        } catch (e) {
          console.error("[Mediaflow/parent] drawFrame error:", e?.name, e?.message);
        }

        this._onFrameDelivered();
        this._scheduleNextTick();
        break;
      }

      case "ZenPiP:SourceVisibility": {
        if (this._isShownSource(controller)) controller.setSourceTabActive(!msg.data.hidden);
        break;
      }

      case "ZenPiP:PlaybackState": {
        if (this._isShownSource(controller)) controller.updateControls(msg.data);
        break;
      }

      case "ZenPiP:Caption": {
        if (this._captionMode !== "off" && this._isShownSource(controller)) {
          controller.setCaption(msg.data?.text || "");
        }
        break;
      }

      case "ZenPiP:VideoStopped": {
        const reason = msg.data?.reason || "";
        console.log("[Mediaflow/parent] VideoStopped reason:", reason);
        if (this._isShownSource(controller)) {
          if (reason.includes("pause")) {
            controller.hideCaption();
          } else {
            controller.setCaption("");
          }
        }
        this._dropSource(controller);
        break;
      }

    }
  }

  _isShownSource(controller) {
    return !!controller?.isSource(this.browsingContext.id, this) &&
      controller.getActiveBC()?.id === this.browsingContext.id;
  }

  _dropSource(controller) {
    this._captionsActive = false;
    this._stopTicking();
    if (controller?.unregisterSource(this.browsingContext.id, this)) {
      controller.notifySourceStopped(this.browsingContext);
    }
  }

  _startTicking(win) {
    if (this._tickScheduled && this._timerWindow === win) return;
    this._stopTicking();
    this._timerWindow = win;
    this._tickScheduled = true;
    this._currentQualityIndex = this._prefQualityIndex();
    this._frameBudgetMs = this._prefFrameBudget();
    this._lastTickSentAt = 0;
    this._consecutiveSlow = 0;
    this._consecutiveFast = 0;
    if (this._captionsActive) this._startCaptionClock();
    this._sendTick();
  }

  _setProcessingActive(active, captionMode, captionsActive) {
    this._captionMode = captionMode === "on" || captionMode === "youtube"
      ? captionMode
      : "off";
    this._captionsActive = Boolean(captionsActive) &&
      this._captionMode !== "off" && this._captionable !== false;
    try {
      this.sendAsyncMessage("ZenPiP:SetProcessingState", {
        active: Boolean(active),
        captionMode: this._captionMode,
        captionsActive: this._captionsActive,
      });
    } catch (error) { warnOnce("sending the processing state", error); }
    if (this._captionsActive) {
      this._startCaptionClock();
    } else {
      this._stopCaptionClock();
    }
  }

  _setMaxDimension(maxDimension) {
    const value = Math.round(Number(maxDimension));
    this._displayMaxDimension = Number.isFinite(value)
      ? Math.max(160, value)
      : null;
  }

  _now() {
    return this._timerWindow?.performance?.now?.() ?? Date.now();
  }

  _prefQualityIndex() {
    let label = "360";
    try {
      label = Services.prefs.getStringPref("zzmedia.preview.quality", "360");
    } catch (_) {}
    const idx = QUALITY_TIERS.indexOf(label);
    return idx === -1 ? 0 : idx;
  }

  _prefFrameBudget() {
    let fps = DEFAULT_FPS;
    try {
      fps = parseInt(
        Services.prefs.getStringPref(
          "zzmedia.preview.framerate",
          String(DEFAULT_FPS),
        ),
        10,
      );
    } catch (_) {}
    if (!Number.isFinite(fps)) fps = DEFAULT_FPS;
    fps = Math.max(5, Math.min(30, fps));
    return 1000 / fps;
  }

  _sendTick() {
    if (!this._tickScheduled) return;
    this._clearNextTick();
    this._clearSafetyTimeout();

    const minIndex = this._prefQualityIndex();
    this._frameBudgetMs = this._prefFrameBudget();
    if (this._currentQualityIndex < minIndex) {
      this._currentQualityIndex = minIndex;
    }

    this._lastTickSentAt = this._now();
    this._safetyWin = this._timerWindow || this.browsingContext?.topChromeWindow;
    this._safetyTimeout = this._safetyWin?.setTimeout(() => {
      this._safetyTimeout = null;
      if (this._tickScheduled) this._sendTick();
    }, SAFETY_TICK_MS);

    try {
      const tierDimension = parseInt(
        QUALITY_TIERS[this._currentQualityIndex],
        10,
      );
      const captureDimension = this._displayMaxDimension
        ? Math.min(tierDimension, this._displayMaxDimension)
        : tierDimension;
      this.sendAsyncMessage("ZenPiP:Tick", {
        quality: String(captureDimension),
      });
    } catch (e) {
      console.error("[Mediaflow/parent] Tick error:", e?.name, e?.message);
    }
  }

  _scheduleNextTick() {
    if (!this._tickScheduled || this._nextTickTimer) return;
    const win = this._timerWindow || this.browsingContext?.topChromeWindow;
    if (!win) return;
    const elapsed = this._now() - this._lastTickSentAt;
    const delay = Math.max(0, this._frameBudgetMs - elapsed);
    this._nextTickWin = win;
    this._nextTickTimer = win.setTimeout(() => {
      this._nextTickTimer = null;
      this._sendTick();
    }, delay);
  }

  _clearNextTick() {
    if (this._nextTickTimer) {
      try { this._nextTickWin?.clearTimeout(this._nextTickTimer); } catch (_) {}
      this._nextTickTimer = null;
    }
    this._nextTickWin = null;
  }

  _clearSafetyTimeout() {
    if (this._safetyTimeout) {
      try { this._safetyWin?.clearTimeout(this._safetyTimeout); } catch (_) {}
      this._safetyTimeout = null;
    }
    this._safetyWin = null;
  }

  _startCaptionClock() {
    const win = this._timerWindow || this.browsingContext?.topChromeWindow;
    if (this._captionTimer && this._captionWin?.closed) this._captionTimer = null;
    if (!win || this._captionTimer) return;
    const tick = () => {
      if (!this._captionsActive) return;
      try {
        this.sendAsyncMessage("ZenPiP:CaptionTick", {});
      } catch (error) { warnOnce("sending the caption clock", error); }
    };
    tick();
    this._captionWin = win;
    this._captionTimer = win.setInterval(tick, CAPTION_TICK_MS);
  }

  _stopCaptionClock() {
    if (!this._captionTimer) return;
    try { this._captionWin?.clearInterval(this._captionTimer); } catch (_) {}
    this._captionTimer = null;
    this._captionWin = null;
  }

  _onFrameDelivered() {
    if (!this._tickScheduled || !this._lastTickSentAt) return;
    const elapsed = this._now() - this._lastTickSentAt;

    if (elapsed > this._frameBudgetMs * SLOW_FRAME_RATIO) {
      this._consecutiveSlow++;
      this._consecutiveFast = 0;
      if (this._consecutiveSlow >= SLOW_FRAMES_BEFORE_DOWNGRADE &&
          this._currentQualityIndex < QUALITY_TIERS.length - 1) {
        this._currentQualityIndex++;
        this._consecutiveSlow = 0;
      }
    } else if (elapsed < this._frameBudgetMs * FAST_FRAME_RATIO) {
      this._consecutiveFast++;
      this._consecutiveSlow = 0;
      if (this._consecutiveFast >= FAST_FRAMES_BEFORE_UPGRADE &&
          this._currentQualityIndex > this._prefQualityIndex()) {
        this._currentQualityIndex--;
        this._consecutiveFast = 0;
      }
    } else {
      this._consecutiveSlow = 0;
      this._consecutiveFast = 0;
    }
  }

  _stopTicking() {
    this._tickScheduled = false;
    this._clearNextTick();
    this._clearSafetyTimeout();
    if (!this._captionsActive) this._stopCaptionClock();
    this._timerWindow = null;
  }

  didDestroy() {
    this._dropSource(this.browsingContext?.topChromeWindow?.ZzMediaflowController);
  }
}
