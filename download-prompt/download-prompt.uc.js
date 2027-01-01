// ==UserScript==
// @name           Download Prompt
// @description    Asks whether to replace or keep both when a download's name is already taken.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Download Prompt] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzdlInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch (error) { warnOnce("retiring the old copy", error); }
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzdl.";

  const MODULE = "resource://gre/modules/HelperAppDlg.sys.mjs";
  const MARK = "__zzdlPatch";

  const ASK = 0, REPLACE = 1, KEEP = 2, CANCEL = 3;
  const NAMES = { [REPLACE]: "replace", [KEEP]: "keep both", [CANCEL]: "cancel" };

  function prefNum(full, d) {
    const S = Services.prefs;
    let t;
    try { t = S.getPrefType(full); } catch { return d; }
    try {
      if (t === S.PREF_INT) { const v = S.getIntPref(full); return Number.isFinite(v) ? v : d; }
      if (t === S.PREF_STRING) { const v = parseFloat(S.getStringPref(full)); return Number.isFinite(v) ? v : d; }
    } catch {}
    return d;
  }
  const mode = () => prefNum(P + "mode", ASK);

  let log = [];
  const note = (m) => {
    log.push(`${new Date().toLocaleTimeString()}  ${m}`);
    if (log.length > 100) log.shift();
  };

  const XH = "http://www.w3.org/1999/xhtml";
  const QUESTION = "__zzdlQuestion";

  function browserWindow(context) {
    let w = null;
    try { w = context?.getInterface(Ci.nsIDOMWindow); } catch (error) { warnOnce("finding the window of the download", error); }
    try { if (w?.document?.documentElement?.getAttribute("windowtype") !== "navigator:browser") w = null; }
    catch { w = null; }
    try { return w || Services.wm.getMostRecentWindow("navigator:browser"); } catch { return w; }
  }

  function plainly(host, panel) {
    host.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:flex;" +
      "width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;" +
      "align-items:center;justify-content:center;background:rgba(0,0,0,0.45)";
    panel.style.cssText = "min-width:320px;max-width:460px;padding:18px;border-radius:12px;" +
      "background:Field;color:FieldText;box-shadow:0 18px 56px rgba(0,0,0,0.5)";
  }

  const TOPICS = ["http-on-examine-response", "http-on-examine-cached-response", "http-on-examine-merged-response"];
  const compressed = new Set();
  const encodings = {
    observe(channel) {
      let spec, encoding = "";
      try {
        channel.QueryInterface(Ci.nsIHttpChannel);
        spec = channel.URI.spec;
        encoding = channel.getResponseHeader("Content-Encoding");
      } catch (error) { if (error.name !== "NS_ERROR_NOT_AVAILABLE") warnOnce("reading the download response", error); }
      if (!spec) return;
      compressed.delete(spec);
      if (!encoding || encoding.trim().toLowerCase() === "identity") return;
      compressed.add(spec);
      if (compressed.size > 200) compressed.delete(compressed.values().next().value);
    },
  };

  function readable(bytes) {
    const { DownloadUtils } = ChromeUtils.importESModule("resource://gre/modules/DownloadUtils.sys.mjs");
    return DownloadUtils.convertByteUnits(bytes).join(" ");
  }

  const exactly = (bytes) => `${bytes.toLocaleString()} bytes`;

  function age(then, now = Date.now()) {
    const seconds = Math.round((then - now) / 1000);
    const [unit, size] = [["year", 31536000], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]]
      .find(([, size]) => Math.abs(seconds) >= size) ?? ["second", 1];
    return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(Math.trunc(seconds / size), unit);
  }

  function verdict(before, after) {
    if (before === after) return "Both files are the same size. Contents are not compared.";
    return `New file is ${readable(Math.abs(after - before))} ${after > before ? "larger" : "smaller"} than the existing file`;
  }

  const PICTURES = { apng: "image/apng", avif: "image/avif", bmp: "image/bmp", gif: "image/gif", ico: "image/x-icon",
    jfif: "image/jpeg", jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml", webp: "image/webp" };
  const VIDEOS = { m4v: "video/mp4", mkv: "video/x-matroska", mov: "video/mp4", mp4: "video/mp4", ogv: "video/ogg", webm: "video/webm" };
  const previewLimit = () => prefNum(P + "preview.max-mb", 1000000) * 1048576;

  function extension(name) {
    return /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
  }

  const ACTOR = "ZzDownloadPreview", ACTOR_VERSION = "1.7.0";

  function registerActor() {
    const id = /^chrome:\/\/sine\/content\/([^/]+)\//.exec(Components.stack.filename)?.[1] || "zz-download-prompt";
    let folder;
    try {
      folder = Cc["@mozilla.org/chrome/chrome-registry;1"].getService(Ci.nsIChromeRegistry)
        .convertChromeURL(Services.io.newURI(`chrome://sine/content/${id}/`));
    } catch {
      const directory = Services.dirsvc.get("ProfD", Ci.nsIFile);
      for (const part of ["chrome", "sine-mods", id]) directory.append(part);
      folder = Services.io.newFileURI(directory);
    }
    const resources = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
    if (!resources.hasSubstitution("zz-download-prompt")) resources.setSubstitution("zz-download-prompt", folder);
    try {
      ChromeUtils.registerWindowActor(ACTOR, {
        child: { esModuleURI: `resource://zz-download-prompt/preview-child.sys.mjs?v=${ACTOR_VERSION}` },
        matches: ["about:blank"],
        remoteTypes: ["web"],
        safeForUntrustedWebProcess: true,
      });
    } catch (error) {
      if (error.name !== "NotSupportedError") throw error;
    }
  }

  function sandbox(win) {
    const browser = win.document.createXULElement("browser");
    for (const [name, value] of [["type", "content"], ["remote", "true"], ["remoteType", "web"], ["disableglobalhistory", "true"]])
      browser.setAttribute(name, value);
    browser.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
    win.document.documentElement.appendChild(browser);
    browser.docShellIsActive = true;
    return browser;
  }

  const ARCHIVES = ["cbz", "jar", "xpi", "zip"];
  const LISTING_LIMIT = 8 * 1048576;

  async function archiveList(path) {
    const { size } = await IOUtils.stat(path);
    const tail = await IOUtils.read(path, { offset: Math.max(0, size - 65557) });
    const end = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let at = tail.length - 22;
    while (at >= 0 && end.getUint32(at, true) !== 0x06054b50) at--;
    if (at < 0) return null;
    let length = end.getUint32(at + 12, true), start = end.getUint32(at + 16, true);
    if (length === 0xffffffff || start === 0xffffffff || end.getUint16(at + 10, true) === 0xffff) {
      if (at < 20 || end.getUint32(at - 20, true) !== 0x07064b50) return null;
      const record = await IOUtils.read(path, { offset: Number(end.getBigUint64(at - 12, true)), maxBytes: 56 });
      const wide = new DataView(record.buffer, record.byteOffset, record.byteLength);
      if (record.length < 56 || wide.getUint32(0, true) !== 0x06064b50) return null;
      length = Number(wide.getBigUint64(40, true));
      start = Number(wide.getBigUint64(48, true));
    }
    if (length > LISTING_LIMIT) { note(`the file list of ${PathUtils.filename(path)} is too long to read`); return null; }
    if (!length) return { count: 0, names: [] };
    const list = await IOUtils.read(path, { offset: start, maxBytes: length });
    const view = new DataView(list.buffer, list.byteOffset, list.byteLength);
    const text = new TextDecoder();
    const names = [];
    let count = 0, i = 0;
    for (; i + 46 <= list.length && view.getUint32(i, true) === 0x02014b50;
      i += 46 + view.getUint16(i + 28, true) + view.getUint16(i + 30, true) + view.getUint16(i + 32, true)) {
      const name = text.decode(list.subarray(i + 46, i + 46 + view.getUint16(i + 28, true)));
      if (name.endsWith("/")) continue;
      count++;
      if (names.length < 2) names.push(name);
    }
    return i ? { count, names } : null;
  }

  const listed = ({ count, names }) => `${count.toLocaleString()} ${count === 1 ? "file" : "files"}` +
    (names.length ? `: ${names.join(", ")}${count > names.length ? " \u2026" : ""}` : "");

  async function siteOf(path) {
    const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      "SELECT p.url FROM moz_annos a JOIN moz_anno_attributes n ON n.id = a.anno_attribute_id " +
      "JOIN moz_places p ON p.id = a.place_id WHERE n.name = 'downloads/destinationFileURI' AND a.content = :uri " +
      "ORDER BY a.lastModified DESC LIMIT 1", { uri: PathUtils.toFileURI(path) });
    return rows.length ? new URL(rows[0].getResultByName("url")).hostname : "";
  }

  async function openExisting(file) {
    const { DownloadIntegration } = ChromeUtils.importESModule("resource://gre/modules/DownloadIntegration.sys.mjs");
    await DownloadIntegration.launchDownload(
      { target: { path: file.path }, source: { url: Services.io.newFileURI(file).spec } }, { useSystemDefault: true });
  }

  function showExisting(file) {
    const { DownloadsCommon } = ChromeUtils.importESModule("moz-src:///browser/components/downloads/DownloadsCommon.sys.mjs");
    DownloadsCommon.showDownloadedFile(file);
  }

  function previews(win, slots) {
    const browsers = new Set();
    let stopped = false;
    const show = async (slot) => {
      const { size } = await IOUtils.stat(slot.path);
      const stable = !slot.growing || size === slot.seen;
      slot.seen = size;
      if (!stable || size === slot.shown || size === 0 || size > previewLimit() || stopped) return;
      const file = await win.File.createFromFileName(slot.path, { type: slot.type });
      if (stopped) return;
      slot.shown = size;
      const browser = sandbox(win);
      browsers.add(browser);
      const scale = win.devicePixelRatio;
      let drawn;
      try {
        drawn = await browser.browsingContext.currentWindowGlobal.getActor(ACTOR).sendQuery("draw", {
          blob: file,
          width: Math.round(slot.view.clientWidth * scale),
          height: Math.round(slot.view.clientHeight * scale),
        });
      } finally {
        browsers.delete(browser);
        browser.remove();
      }
      if (stopped) return;
      if (!drawn) { note(`no preview for ${slot.name}`); return; }
      if (drawn.natural) {
        slot.pixels.textContent = `${drawn.natural[0]} \u00d7 ${drawn.natural[1]} px`;
        slot.pixels.hidden = false;
      }
      const canvas = win.document.createElementNS(XH, "canvas");
      canvas.className = "zzdl-content";
      canvas.width = drawn.width;
      canvas.height = drawn.height;
      canvas.getContext("2d").putImageData(new win.ImageData(new win.Uint8ClampedArray(drawn.pixels), drawn.width, drawn.height), 0, 0);
      slot.view.replaceChildren(canvas);
    };
    const update = async (slot) => {
      if (slot.busy) return;
      slot.busy = true;
      try { await show(slot); }
      catch (error) { if (!stopped && error.name !== "NotFoundError") warnOnce("drawing a preview", error); }
      finally { slot.busy = false; }
    };
    for (const slot of slots) update(slot);
    const growing = slots.filter((slot) => slot.growing);
    const timer = growing.length ? win.setInterval(() => growing.forEach(update), 300) : null;
    return () => {
      stopped = true;
      if (timer !== null) win.clearInterval(timer);
      for (const browser of browsers) browser.remove();
      browsers.clear();
    };
  }

  function ask(win, target, folderPath, incoming = {}) {
    return new Promise((resolve) => {
      win[QUESTION]?.(KEEP);
      const doc = win.document;
      const host = doc.createElementNS(XH, "dialog");
      host.id = "zzdl-ask";
      const position = prefNum(P + "name.position", 0);
      for (const [cls, on] of [
        ["zzdl-beside", prefNum(P + "preview.layout", 0) === 1],
        ["zzdl-faint", prefNum(P + "look", 0) === 1],
        ["zzdl-name-title", position === 1],
        ["zzdl-name-buttons", position === 2],
      ]) if (on) host.classList.add(cls);
      host.setAttribute("aria-labelledby", "zzdl-title");
      host.setAttribute("aria-describedby", "zzdl-name zzdl-where zzdl-details");
      const add = (parent, cls, text, tag = "div") => {
        const e = parent.appendChild(doc.createElementNS(XH, tag));
        e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
      };
      const panel = add(host, "zzdl-panel");
      const head = add(panel, "zzdl-head");
      add(head, "zzdl-title", "That name is already taken").id = "zzdl-title";
      add(head, "zzdl-name", target.leafName).id = "zzdl-name";
      add(head, "zzdl-where", folderPath).id = "zzdl-where";
      const body = add(panel, "zzdl-body");
      const main = add(body, "zzdl-main");
      const compare = add(main, "zzdl-compare");
      compare.id = "zzdl-details";
      const ext = extension(target.leafName);
      const type = PICTURES[ext] ?? VIDEOS[ext];
      const slots = [];
      const card = (cls, heading, size, lines, icon, path, growing) => {
        const box = add(compare, "zzdl-card " + cls);
        const top = add(box, "zzdl-heading");
        add(top, "zzdl-badge", heading, "span");
        const view = add(box, "zzdl-view");
        const image = view.appendChild(doc.createElementNS(XH, "img"));
        image.className = "zzdl-icon";
        image.alt = "";
        image.src = icon;
        add(box, "zzdl-size", size === null ? "Size unknown" : readable(size));
        if (size !== null && size >= 1024) add(box, "zzdl-fact", exactly(size));
        const pixels = add(box, "zzdl-fact zzdl-pixels");
        pixels.hidden = true;
        if (type && path) slots.push({ view, pixels, path, growing, type, name: target.leafName });
        for (const line of lines) add(box, "zzdl-fact", line);
        return { box, top };
      };
      const known = (bytes) => Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
      let oldSize = null, modified = 0;
      try { oldSize = known(target.fileSize); modified = target.lastModifiedTime; } catch (error) { warnOnce("reading the existing file", error); }
      const typeIcon = `moz-icon://file.${ext || "unknown"}?size=64`;
      let oldIcon = typeIcon;
      if (target.path) try { oldIcon = `moz-icon:${Services.io.newFileURI(target).spec}?size=64`; } catch (error) { warnOnce("finding the icon of the existing file", error); }
      const newSize = known(incoming.bytes);
      const existing = card("zzdl-old", "Existing file", oldSize, modified > 0
        ? [`Modified ${new Date(modified).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} \u00b7 ${age(modified)}`]
        : [], oldIcon, target.path, false);
      card("zzdl-new", "New download", newSize, [
        ...incoming.compressed && newSize !== null ? ["compressed size sent by the server"] : [],
        "Downloading now",
        ...incoming.host ? [incoming.host] : [],
      ], typeIcon, incoming.path, true);
      if (oldSize !== null && newSize !== null && !incoming.compressed) {
        add(main, "zzdl-verdict", verdict(oldSize, newSize)).id = "zzdl-verdict";
        host.setAttribute("aria-describedby", "zzdl-name zzdl-where zzdl-details zzdl-verdict");
      }
      const row = add(body, "zzdl-buttons");

      let done = false, bail = null;
      let release = () => {};
      const finish = (choice) => {
        if (done) return;
        done = true;
        try { win.clearTimeout(bail); } catch {}
        try { win.removeEventListener("unload", onGone); } catch {}
        try { host.close(); } catch {}
        try { host.remove(); } catch {}
        if (win[QUESTION] === finish) delete win[QUESTION];
        release();
        resolve(choice);
      };
      host.addEventListener("cancel", (e) => {
        e.preventDefault();
        finish(CANCEL);
      });
      const onGone = () => finish(KEEP);
      const wait = () => {
        try { win.clearTimeout(bail); bail = win.setTimeout(() => finish(KEEP), 120000); }
        catch (error) { warnOnce("starting the prompt timeout", error); }
      };

      const button = (label, cls, choice) => {
        const b = add(row, "zzdl-btn " + cls, label, "button");
        b.addEventListener("click", () => finish(choice));
        return b;
      };
      const keep = button("Keep both", "zzdl-keep", KEEP);
      button("Cancel", "zzdl-cancel", CANCEL);
      button("Replace it", "zzdl-replace", REPLACE);

      if (target.path) {
        const links = add(existing.top, "zzdl-links", undefined, "span");
        for (const [label, name, act] of [
          ["Open", "Open the existing file", openExisting],
          ["Show in folder", "Show the existing file in its folder", showExisting],
        ]) {
          const link = add(links, "zzdl-link", label, "button");
          link.setAttribute("aria-label", name);
          link.addEventListener("click", async () => {
            wait();
            try { await act(target); } catch (error) { warnOnce(name.toLowerCase(), error); }
          });
        }
        const line = (cls, what, value) => {
          const e = add(existing.box, "zzdl-fact " + cls);
          e.hidden = true;
          value.then((text) => { if (text) { e.textContent = text; e.hidden = false; } })
            .catch((error) => warnOnce(what, error));
        };
        line("zzdl-site", "finding where the existing file came from", siteOf(target.path));
        if (ARCHIVES.includes(ext)) {
          line("zzdl-list", "reading the file list of the existing file",
            archiveList(target.path).then((found) => found && listed(found)));
        }
      }

      win.addEventListener("unload", onGone, { once: true });
      (doc.body ?? doc.documentElement).appendChild(host);
      win[QUESTION] = finish;
      try { if (win.getComputedStyle(host).position !== "fixed") plainly(host, panel); } catch (error) { warnOnce("placing the panel", error); }
      try { host.showModal(); } catch { finish(KEEP); return; }
      release = previews(win, slots);
      wait();
      try { keep.focus(); } catch {}
    });
  }

  function warnKept(win, path, kept, reason = "could not be replaced") {
    const box = win.gNotificationBox;
    const name = PathUtils.filename(path);
    note(`${name} ${reason} -> saved as ${PathUtils.filename(kept)}`);
    box.appendNotification("zzdl-kept", {
      label: `"${name}" ${reason}. The new download was saved as "${PathUtils.filename(kept)}". The old file is unchanged.`,
      priority: box.PRIORITY_WARNING_HIGH,
    }, []).catch((error) => warnOnce("showing that the file was not replaced", error));
  }

  const INCOMPLETE = "was not replaced because the new download is not confirmed complete";

  const replacing = new WeakMap();

  function cutShort(channel) {
    let length = -1;
    try { length = channel.contentLength; } catch (error) { if (error.name !== "NS_ERROR_NOT_AVAILABLE") warnOnce("reading the download size", error); }
    return length > 0 && channel.encodedBodySize < length;
  }

  async function preflight(dialog, launcher, context, name, ext, forcePrompt) {
    if (forcePrompt || !name || !launcher) return false;
    let toFolder = false;
    try { toFolder = Services.prefs.getBoolPref("browser.download.useDownloadDir", false); } catch {}
    if (!toFolder) return false;
    let m = mode();
    if (m === KEEP) return false;

    const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
    const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
    const dir = new FileUtils.File(await Downloads.getPreferredDownloadsDirectory());
    const target = dir.clone();
    target.append(dialog?.getFinalLeafName ? dialog.getFinalLeafName(name, ext) : name);
    if (!target.exists() || !target.isFile()) return false;
    if (!dir.exists() || !dir.isDirectory() || !dir.isWritable()) return false;

    if (m !== REPLACE) {
      const win = browserWindow(context);
      if (!win?.document) return false;
      let host = "", spec = "", partial = "";
      try { partial = launcher.targetFile.path; } catch (error) { warnOnce("finding the file being downloaded", error); }
      try { spec = launcher.source.spec; host = launcher.source.host; } catch (error) { if (error.name !== "NS_ERROR_FAILURE") warnOnce("reading the download address", error); }
      let failed = false;
      const end = {
        observe(channel) {
          channel.QueryInterface(Ci.nsIHttpChannel);
          if (channel.URI.spec === spec && !Components.isSuccessCode(channel.status)) failed = true;
        },
      };
      Services.obs.addObserver(end, "http-on-stop-request");
      try {
        m = win[QUESTION] ? KEEP : await ask(win, target, dir.path, {
          bytes: launcher.contentLength, host, compressed: compressed.has(spec), path: partial,
        });
      } finally {
        Services.obs.removeObserver(end, "http-on-stop-request");
      }
      if (failed) m = CANCEL;
    }
    note(`${target.leafName} is taken -> ${NAMES[m]}`);
    if (m === REPLACE) replacing.set(launcher, { original: target, win: browserWindow(context) });
    if (m !== CANCEL) return false;
    launcher.saveDestinationAvailable(null);
    return true;
  }

  function takenName(directTarget, cancelable) {
    let suggested = "";
    try { suggested = cancelable.QueryInterface(Ci.nsIHelperAppLauncher).suggestedFileName; }
    catch (error) { if (error.result !== Cr.NS_ERROR_NO_INTERFACE) warnOnce("reading the suggested name", error); }
    const file = directTarget.QueryInterface(Ci.nsIFileURL).file;
    if (!suggested || file.leafName === suggested) return null;
    const original = file.parent.clone();
    original.append(suggested);
    return original.exists() && original.isFile() ? original : null;
  }

  async function rememberPlace(download, numbered) {
    if (download.source.isPrivate) return;
    const url = download.source.originalUrl || download.source.url;
    const key = "downloads/destinationFileURI";
    try {
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      for (let tries = 0; tries < 50; tries++) {
        const page = await PlacesUtils.history.fetch(url, { includeAnnotations: true });
        if (page?.annotations.get(key) === PathUtils.toFileURI(numbered)) {
          await PlacesUtils.history.update({ url, annotations: new Map([[key, PathUtils.toFileURI(download.target.path)]]) });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } catch (error) {
      warnOnce("updating the download history", error);
    }
  }

  function opened(transfer, [source, , directTarget, , mimeInfo, , tempFile, cancelable, , , , , , , browsingContextId]) {
    const asked = replacing.get(cancelable);
    replacing.delete(cancelable);
    let m, original, win;
    if (asked) {
      ({ original, win } = asked);
      const file = directTarget.QueryInterface(Ci.nsIFileURL).file;
      if (file.path === original.path || file.parent.path !== original.parent.path) return;
      m = REPLACE;
    } else {
      m = mode();
      if (m === KEEP || !(mimeInfo instanceof Ci.nsIMIMEInfo) || mimeInfo.preferredAction === Ci.nsIMIMEInfo.saveToDisk) return;
      original = takenName(directTarget, cancelable);
      if (!original) return;
      win = BrowsingContext.get(browsingContextId)?.topChromeWindow ?? Services.wm.getMostRecentWindow("navigator:browser");
    }
    let choice = Promise.resolve(m);
    if (m === ASK) {
      if (!win?.document || win[QUESTION]) return;
      let host = "";
      try { host = source.host; } catch (error) { if (error.name !== "NS_ERROR_FAILURE") warnOnce("reading the download address", error); }
      choice = ask(win, original, original.parent.path, {
        bytes: cancelable.QueryInterface(Ci.nsIHelperAppLauncher).contentLength, host,
        compressed: compressed.has(source.spec), path: tempFile?.path,
      });
    }
    const discard = async (download) => {
      const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
      await (await Downloads.getList(Downloads.ALL)).remove(download);
      await IOUtils.remove(download.target.path);
    };
    let channel = null;
    const progress = transfer.onStateChange;
    transfer.onStateChange = function (webProgress, request, flags, status) {
      if (request instanceof Ci.nsIHttpChannel) channel = request;
      return progress.apply(this, arguments);
    };
    const incomplete = (download) => download.saver.deferExecuted && !download.saver.copySaver
      ? channel !== null && cutShort(channel)
      : download.hasProgress && download.target.size !== download.totalBytes;
    transfer._promiseDownload.then((download) => {
      const succeed = download._succeed;
      if (typeof succeed !== "function") throw new Error("Download._succeed is missing");
      download._succeed = async function () {
        const answer = await choice;
        note(`${original.leafName} is taken -> ${NAMES[answer]}`);
        if (answer === CANCEL) return discard(this);
        if (answer === REPLACE && incomplete(this)) {
          warnKept(win, original.path, this.target.path, INCOMPLETE);
        } else if (answer === REPLACE) {
          try {
            const numbered = this.target.path;
            await IOUtils.move(numbered, original.path);
            this.target.path = original.path;
            await this.refresh();
            this._notifyChange();
            rememberPlace(this, numbered);
          } catch (error) {
            warnOnce("replacing the file", error);
            warnKept(win, original.path, this.target.path);
          }
        }
        return succeed.apply(this);
      };
      choice.then(async (answer) => {
        if (answer !== CANCEL || download.stopped) return;
        await download.finalize(true);
        await discard(download);
      }).catch((error) => warnOnce("cancelling the download", error));
    }).catch((error) => warnOnce("following the download", error));
  }

  const HOOKS = [
    {
      module: MODULE,
      name: "nsUnknownContentTypeDialog",
      method: "promptForSaveToFileAsync",
      wrap: (orig) => async function (launcher, context, name, ext, forcePrompt) {
        let handled = false;
        try { handled = await preflight(this, launcher, context, name, ext, forcePrompt); }
        catch (e) { note(`failed while deciding: ${e}`); }
        if (handled) return undefined;
        try {
          return orig.apply(this, arguments);
        } catch (e) {
          console.error("[DownloadPrompt] the browser's own save handler threw:", e);
          try { launcher?.saveDestinationAvailable(null); } catch (error) { warnOnce("cancelling the failed download", error); }
          return undefined;
        }
      },
    },
    {
      module: "resource://gre/modules/DownloadLegacy.sys.mjs",
      name: "DownloadLegacyTransfer",
      method: "_nsITransferInitInternal",
      wrap: (orig) => function (...args) {
        const result = orig.apply(this, args);
        try { opened(this, args); } catch (e) { note(`failed on a file the browser opens itself: ${e}`); }
        return result;
      },
    },
  ];

  const mine = new Set();

  function target(hook = HOOKS[0]) {
    let proto = null;
    try { proto = ChromeUtils.importESModule(hook.module)?.[hook.name]?.prototype; }
    catch (e) { note(`could not read ${hook.module}: ${e}`); }
    if (typeof proto?.[hook.method] === "function") return proto;
    note(`no hook: ${hook.name} is not shaped the way the mod expects`);
    return null;
  }

  function install() {
    let result = "already installed";
    for (const hook of HOOKS) {
      const proto = target(hook);
      if (!proto) return "no hook";
      if (proto[MARK]) continue;
      const orig = proto[hook.method], fn = hook.wrap(orig);
      Object.defineProperty(proto, MARK, { value: { fn, orig }, configurable: true });
      proto[hook.method] = fn;
      mine.add(fn);
      note(`install: patched ${hook.method}`);
      result = "installed";
    }
    return result;
  }

  function uninstall() {
    let removed = false;
    for (const hook of HOOKS) {
      const proto = target(hook), held = proto?.[MARK];
      if (!held || !mine.has(held.fn) || proto[hook.method] !== held.fn) continue;
      proto[hook.method] = held.orig;
      delete proto[MARK];
      removed = true;
    }
    mine.clear();
    if (!removed) return;
    try {
      const e = Services.wm.getEnumerator("navigator:browser");
      while (e.hasMoreElements()) {
        const w = e.getNext();
        if (w !== window && !w.closed && w.DownloadPrompt?.install) { w.DownloadPrompt.install(); return; }
      }
    } catch {}
  }


  function start() {
    install();
    try { registerActor(); } catch (error) { warnOnce("preparing the previews", error); }
    for (const topic of TOPICS) Services.obs.addObserver(encodings, topic);

    window.DownloadPrompt = {
      status: () => {
        const proto = target(), held = proto?.[MARK];
        const m = mode();
        let toFolder = null;
        try { toFolder = Services.prefs.getBoolPref("browser.download.useDownloadDir", true); } catch {}
        return {
          setting: m === REPLACE ? "always replace" : m === KEEP ? "always keep both" : "ask",
          hooked: !!held && held.fn === proto.promptForSaveToFileAsync,
          hook: !proto ? "the browser's download module could not be read"
            : !held ? "not installed"
            : held.fn !== proto.promptForSaveToFileAsync ? "installed, but another patch sits on top"
            : mine.has(held.fn) ? "installed (this window)" : "installed (another window)",
          savesStraightToTheDownloadFolder: toFolder,
          generation: instance.generation,
        };
      },
      preview: (name = "example.pdf") =>
        ask(window, { leafName: name }, "(preview -- nothing is downloaded)").then((c) => NAMES[c]),
      install,
      log: () => log.slice(),
    };

    let retired = false;
    const cleanup = () => {
      if (retired) return;
      retired = true;
      window.removeEventListener("unload", cleanup);
      try { window[QUESTION]?.(KEEP); } catch {}
      try { uninstall(); } catch (error) { warnOnce("uninstalling", error); }
      for (const topic of TOPICS) try { Services.obs.removeObserver(encodings, topic); } catch {}
      try { if (window.DownloadPrompt?.install === install) delete window.DownloadPrompt; } catch {}
    };
    try { window.addUnloadListener?.(cleanup); } catch {}
    window.addEventListener("unload", cleanup, { once: true });
    instance.retire = cleanup;
  }

  try { start(); } catch (e) { console.error("[DownloadPrompt] failed to start:", e); }
})();
