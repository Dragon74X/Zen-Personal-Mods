// ==UserScript==
// @name           Tab Router
// @description    Sorts tabs into nested tab groups by domain, using your rules.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";
  const warned = new Set();
  const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Tab Router] ${what} failed:`, error); } };

  const INSTANCE_KEY = "__zzrouterInstance";
  const previous = window[INSTANCE_KEY];
  try { previous?.retire?.(); } catch {}
  const instance = { generation: (previous?.generation | 0) + 1, retire: () => {} };
  window[INSTANCE_KEY] = instance;

  const P = "zzrouter.";
  let retired = false;
  const bool = (k, d) => { try { return Services.prefs.getBoolPref(P + k, d); } catch { return d; } };
  const str  = (k, d) => { try { return Services.prefs.getStringPref(P + k, d); } catch { return d; } };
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

  function num(k, d) { return prefNum(P + k, d); }

  let log = [];
  const note = (m) => {
    log.push([Date.now(), m]);
    if (log.length > 300) log.shift();
    if (bool("debug", false)) console.log("[TabRouter]", m);
  };
  const formatLog = () =>
    log.map(([t, m]) => `${new Date(t).toLocaleTimeString()}  ${m}`);

  const parsed = {};
  let fileCache = null;
  let writing = false;
  const PLACEMENT_PREFS = new Set(["enabled", "max-depth", "create-groups", "sort-mode", "tabs-first",
    "follow-containers", "skip-grouped", "refile-mismatched", "skip-essentials", "skip-pinned",
    "sort-on-startup", "order-delay-ms", "startup-delay-ms", "debug"].map(k => P + k));
  const prefObserver = { observe(_s, _t, data) {
    if (data === P + "key.keep-here") { bindKeys(); return; }
    if (data === P + "undo-toast") return;
    if (writing) return;
    updateOpenMenu();
    if (PLACEMENT_PREFS.has(data)) return;
    if (data === P + "switch-to-open") { publishSoon(); return; }
    if (data === P + "covers") {
      if (!coversLoaded) return;
      const saved = readCache("covers"), fresh = new Set();
      for (const [slot, c] of Object.entries(saved)) if (savedCover(c) && covers.get(slot)?.d !== c.d) { covers.set(slot, { d: c.d, kind: c.kind }); fresh.add(slot); }
      if (fresh.size) for (const tab of allTabs()) if (fresh.has(coverSlot(tab))) updatePicture(tab, false);
      return;
    }
    if (privateWindow && ["learned-names", "creators", "avatars"].some(k => data === P + k)) return;
    if (data === P + "learned-names") { learnedCache = null; targetGen++; return; }
    if (data === P + "creators") { creatorCache = null; targetGen++; return; }
    if (data === P + "avatars") {
      const before = iconCache || new Map(); iconCache = null;
      const after = iconMap(), keys = new Set([...before.keys(), ...after.keys()]);
      for (const key of keys) if (before.get(key)?.d === after.get(key)?.d && before.get(key)?.s === after.get(key)?.s && before.get(key)?.b === after.get(key)?.b) keys.delete(key);
      repaintSubjects(keys); return;
    }
    if (["section-icons", "nexus-icon", "nexus-banners", "youtube-banners"].some(k => data === P + k)) {
      cancelLookups(); stampIcons(true); refreshPictures(); return;
    }
    if (["nexus-banner-opacity", "cover-blur"].some(k => data === P + k)) { stampIcons(); refreshPictures(false); return; }
    if (["video-covers", "nexus-page-covers", "page-covers", "video-cover-source", "nexus-page-cover-source"].some(k => data === P + k)) { refreshPictures(); return; }
    for (const k of Object.keys(parsed)) delete parsed[k]; learnedCache = null; targetGen++;
    stampIcons(); refreshPictures();
  } };
  const pendingWrites = new Map(), cacheSnapshots = new Map();
  const CACHE_CAPS = { avatars: 300, covers: 200, "learned-names": 200, creators: 300 };
  let writeTimer = null;
  function readCache(key) {
    let data;
    try { data = fileCache ? fileCache.read(key) : JSON.parse(str(key, "{}")); } catch { data = {}; }
    if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
    for (const [id, value] of pendingWrites.get(key) || []) {
      if (value === undefined) delete data[id]; else data[id] = value;
    }
    cacheSnapshots.set(key, data);
    return data;
  }
  function flushWrites() {
    clearTimeout(writeTimer); writeTimer = null;
    for (const key of pendingWrites.keys()) {
      const data = readCache(key);
      write(key, Object.entries(data).slice(-(CACHE_CAPS[key] || 300)));
      if (key === "avatars") iconCache = null; else if (key === "creators") creatorCache = null; else if (key === "learned-names") learnedCache = null;
    }
    pendingWrites.clear();
  }
  const sameRecord = (a, b) => a === b || !!a && !!b && typeof a === "object" && typeof b === "object" &&
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
  function persist(key, data) {
    const before = cacheSnapshots.get(key) || readCache(key);
    const changes = pendingWrites.get(key) || new Map();
    for (const id of new Set([...Object.keys(before), ...Object.keys(data)])) {
      if (!sameRecord(before[id], data[id])) changes.set(id, data[id]);
    }
    cacheSnapshots.set(key, data);
    if (!changes.size) return;
    pendingWrites.set(key, changes);
    if (writeTimer === null) writeTimer = setTimeout(flushWrites, 0);
  }
  function write(key, entries) {
    writing = true;
    try {
      if (fileCache) fileCache.write(key, Object.fromEntries(entries));
      else Services.prefs.setStringPref(P + key, key === "avatars" ? boundedIcons(entries) : JSON.stringify(Object.fromEntries(entries)));
    } catch (error) { console.error("[TabRouter] Cache write failed:", error); } finally { writing = false; }
  }
  function cached(key, make) {
    if (!(key in parsed)) parsed[key] = make();
    return parsed[key];
  }

  const SEP = () => str("folder-separator", " / ");
  const rulesText = () => str("rules", "github.com, gitlab.com > Dev ; youtube.com > Watch");

  function aliasMap() {
    return cached("aliases", () => {
      const map = new Map();
      for (const pair of str("auto-path-aliases", "baldursgate3 = Baldur's Gate 3").split(/[\n,]+/)) {
        const i = pair.indexOf("=");
        if (i < 0) continue;
        const k = pair.slice(0, i).trim().toLowerCase();
        const v = pair.slice(i + 1).trim();
        if (k && v) map.set(k, v);
      }
      return map;
    });
  }

  function prettify(seg) {
    const alias = aliasMap().get(seg.trim().toLowerCase());
    if (alias) return alias;
    return seg
      .replace(/[-_+]+/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([a-zA-Z])(\d)/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\b\w/g, c => c.toUpperCase());
  }

  function domainName(base) {
    const alias = aliasMap().get(base.trim().toLowerCase());
    if (alias) return alias;
    return prettify(base.split(".")[0]);
  }

  let learnedCache = null;
  const UNREAD = /^\s*[([]\s*\d{1,3}\+?\s*[)\]]\s*/;
  const withoutUnread = text => typeof text === "string" ? text.replace(UNREAD, "") : text;
  function learnedMap() {
    if (learnedCache) return learnedCache;
    try { learnedCache = new Map(Object.entries(readCache("learned-names")).map(([k, v]) => [k, withoutUnread(v)]).filter(([, v]) => v)); }
    catch { learnedCache = new Map(); }
    return learnedCache;
  }
  function saveLearned() {
    learnedCache = new Map([...learnedMap()].slice(-200));
    if (privateWindow) return;
    persist("learned-names", Object.fromEntries(learnedCache));
  }

  function titleNameFor(tab, slug) {
    let t = withoutUnread(tab.label || "");
    if (!t || /^https?:/i.test(t) || t.includes("/")) return null;
    let name = t.split(/\s+[-|\u2013\u2014\u00b7]\s+/)[0].trim();
    name = name.replace(/\s+(Mods|Mod|Wiki|Home|Official Site)$/i, "").trim();
    if (!name || name.length > 48) return null;
    const a = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const b = slug.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!a || !b) return null;
    if (!(a.includes(b.slice(0, 5)) || b.includes(a.slice(0, 5)))) return null;
    return name;
  }

  function segName(tab, seg, learn = true) {
    const slug = seg.trim().replace(/^@/, "").toLowerCase();
    const a = aliasMap().get(slug);
    if (a) return a;
    const l = learnedMap().get(slug);
    if (l) return l;
    const t = titleNameFor(tab, slug);
    if (t) {
      if (learn) {
        learnedMap().set(slug, t);
        targetGen++;
        saveLearned();
        note(`learned name: ${slug} = ${t}`);
      }
      return t;
    }
    return prettify(seg.replace(/^@/, ""));
  }

  function validateRules(text) {
    const rules = [], errors = [];
    String(text).split("\n").forEach((line, row) => line.split(";").forEach((entry, column) => {
      entry = entry.trim(); if (!entry) return;
      const fail = message => errors.push({ line: row + 1, entry: column + 1, message });
      const i = entry.indexOf(">");
      if (i < 0) { fail("Missing > between domains and destination"); return; }
      const domains = entry.slice(0, i).split(",").map(s => s.trim().toLowerCase());
      const group = entry.slice(i + 1).trim();
      if (domains.some(d => !d || /[\s/]/.test(d))) { fail("Enter comma-separated domain names before >"); return; }
      if (!group || group.split(SEP()).some(part => !part.trim())) { fail("Enter a destination; each folder level needs a name"); return; }
      rules.push({domains, group});
    }));
    return { valid: !errors.length, rules, errors };
  }
  function rules() { return cached("rules", () => validateRules(rulesText()).rules); }
  function editRules(initial) {
    const input = { value: initial };
    if (!Services.prompt.prompt(window, "Routing rules — inspect or edit", "Domains > Parent / Child. OK validates; nothing is applied until confirmation.", input, null, {})) return;
    const result = validateRules(input.value);
    if (!result.valid) { Services.prompt.alert(window, "Rules unchanged", result.errors.map(e => `Line ${e.line}, entry ${e.entry}: ${e.message}`).join("\n")); return; }
    const choice = Services.prompt.confirmEx(window, "Validated routing rules", input.value || "Empty rules", Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING |
      Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_CANCEL | Services.prompt.BUTTON_POS_2 * Services.prompt.BUTTON_TITLE_IS_STRING,
      "Apply rules", null, "Copy rules", null, {});
    if (retired) return;
    if (choice === 0) Services.prefs.setStringPref(P + "rules", input.value);
    if (choice === 2) Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(input.value);
  }
  const settingsDocs = new Set();
  function validateRuleEdit(event) {
    const input = event.target;
    if (!input.closest?.("#zzrouter-rules")) return;
    const result = validateRules(input.value);
    input.setCustomValidity?.(result.errors.map(e => `Line ${e.line}, entry ${e.entry}: ${e.message}`).join("\n"));
    if (event.type === "change" && !result.valid) { event.preventDefault(); event.stopImmediatePropagation(); input.reportValidity?.(); }
  }
  function watchRuleSettings(event) {
    const doc = event.target;
    if (!doc?.documentURI?.startsWith("about:preferences") || settingsDocs.has(doc)) return;
    settingsDocs.add(doc); doc.addEventListener("change", validateRuleEdit, true); doc.addEventListener("input", validateRuleEdit, true);
    doc.defaultView.addEventListener("unload", () => settingsDocs.delete(doc), {once: true});
  }

  function hostOf(tab) {
    try {
      const spec = tab.linkedBrowser?.currentURI?.spec ?? "";
      if (!/^https?:/i.test(spec)) return null;
      return tab.linkedBrowser.currentURI.host.toLowerCase();
    } catch { return null; }
  }

  function baseDomain(host) {
    try { return Services.eTLD.getBaseDomain(Services.io.newURI("https://" + host)); }
    catch { return host; }
  }

  const BUILTIN_IGNORE = new Set(("search,results,watch,videos,video,shorts,feed," +
    "browse,explore,channel,playlist,games,game,category,categories,en-us,en-gb," +
    "www,index,home,wiki,tag,tags,new,top,hot,trending,threads,posts,post,user,users," +
    "web,app,apps,dashboard,login,signin,logout,account,accounts,myaccount,portal," +
    "settings,profile,mail,inbox,folders,products,product,item,items,shop,store,cart," +
    "checkout,docs,doc,help,support,about,blog,news,article,articles,page,pages,view," +
    "share,embed,api,static,assets,cdn,images,img,media,files,download,downloads," +
    "comments,comment,status,statuses,directory,replies,reply,p,r,u,c,s,amp")
    .split(","));

  const pathDomains = () => cached("pathdomains", () => str("auto-path-domains", "youtube.com")
    .split(",").map(s => s.trim().toLowerCase()).filter(Boolean));
  function pathEnabled(tab) {
    const depth = num("auto-path-depth", 0);
    if (depth < 1) return false;
    const host = hostOf(tab);
    if (!host) return false;
    const listed = pathDomains().some(d => host === d || host.endsWith("." + d));
    if (num("auto-path-mode", 0) === 1 ? listed : !listed) return false;
    return true;
  }

  const partLabel = part => typeof part === "string" ? part : part.label;
  const contextOf = tab => parseInt(tab.getAttribute("usercontextid") || "0", 10);
  const scoped = (key, ctx) => `${ctx}:${key}`;
  const partFor = (record, tab, picture = record.key) => ({
    label: aliasMap().get(record.key) || aliasMap().get(record.label?.toLowerCase()) || record.label,
    key: record.key, ctx: contextOf(tab), picture,
  });

  function pathParts(tab, learn = true) {
    if (!pathEnabled(tab)) return [];
    const host = hostOf(tab), nx = nexusURL(tab);
    if (nx) {
      const game = nexusGame(tab, learn);
      if (!game) return [];
      const parts = [partFor(game, tab)];
      const author = nx.author && authorRecord(tab, nx, learn);
      if (author) parts.push(partFor(author, tab, game.key));
      return parts;
    }
    if (host === "music.youtube.com") {
      const page = musicPage(tab, learn);
      return page ? [partFor(page, tab, "")] : [];
    }
    const channel = channelRecord(tab);
    if (channel) {
      if (!channel.label && learn) fetchPageName(tab, channel.key, "channel");
      return channel.label ? [partFor(channel, tab)] : [];
    }
    let path = "";
    try { path = tab.linkedBrowser?.currentURI?.filePath ?? ""; } catch { return []; }
    const skipWords = cached("skipwords", () => new Set(str("auto-path-ignore", "")
      .split(",").map(s => s.trim().toLowerCase()).filter(Boolean)));
    const raw = path.split("/").filter(Boolean), parts = [];
    for (let i = 0; i < raw.length && parts.length < num("auto-path-depth", 0); i++) {
      let seg;
      try { seg = decodeURIComponent(raw[i]).trim(); } catch { continue; }
      const low = seg.toLowerCase();
      if (low.length < 3 || BUILTIN_IGNORE.has(low) || skipWords.has(low) || /^[a-z]{2}(?:[-_][a-z]{2,4})?$/.test(low) ||
          /^\d+$/.test(seg) || /\.[a-z0-9]{2,4}$/i.test(seg) || /[=?&]/.test(seg)) continue;
      const page = `https://${host}/${raw.slice(0, i + 1).join("/")}`;
      const record = { key: page, label: segName(tab, seg, learn) };
      parts.push(partFor(record, tab));
      if (learn) fetchSectionIcon(record.key, page, contextOf(tab), ROUND_HOSTS.test(host) ? "round" : "square");
    }
    return parts;
  }

  const targetCache = new WeakMap();
  let targetGen = 0;

  function targetPath(tab, learn = true) {
    if (!learn) return withCreator(tab, computeTargetPath(tab, false), false);
    let spec = null;
    try { spec = tab.linkedBrowser?.currentURI?.spec ?? null; } catch {}
    if (spec) {
      const hit = targetCache.get(tab);
      if (hit && hit.spec === spec && hit.label === tab.label && hit.ctx === contextOf(tab) && hit.gen === targetGen) return hit.parts;
      const parts = withCreator(tab, computeTargetPath(tab));
      const id = videoId(tab);
      if (!id || !bool("media-subgroups", false) || creatorMap().has(scoped(id, contextOf(tab)))) {
        targetCache.set(tab, { spec, label: tab.label, ctx: contextOf(tab), gen: targetGen, parts });
      }
      return parts;
    }
    return withCreator(tab, computeTargetPath(tab));
  }

  const OEMBED = "https://www.youtube.com/oembed?format=json&url=";
  const privateWindow = (() => {
    try {
      return ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs")
        .PrivateBrowsingUtils.isWindowPrivate(window);
    } catch { return false; }
  })();
  const originOf = (ctx) => ({ userContextId: ctx, privateBrowsingId: privateWindow ? 1 : 0 });
  const noLookups = () => privateWindow && !bool("private-lookups", false);
  const privateMetadata = new Map();
  const metadataCache = () => privateWindow ? privateMetadata : lookupOwner().metadata;

  function videoId(tab) {
    try {
      const uri = tab.linkedBrowser?.currentURI;
      if (!uri || !/^https?$/.test(uri.scheme)) return null;
      const host = uri.host.toLowerCase();
      if (host === "youtu.be") return uri.filePath.replace(/^\/+/, "").split("/")[0] || null;
      if (!/(^|\.)youtube\.com$/.test(host)) return null;
      const v = new URLSearchParams(uri.query || "").get("v");
      if (v) return v;
      const m = uri.filePath.match(/^\/(?:shorts|live|embed)\/([^/?#]+)/);
      return m ? m[1] : null;
    } catch { return null; }
  }

  let creatorCache = null;
  function creatorMap() {
    if (creatorCache) return creatorCache;
    try {
      creatorCache = new Map(Object.entries(readCache("creators"))
        .map(([k, v]) => [k, typeof v?.label === "string" && UNREAD.test(v.label) ? { ...v, label: withoutUnread(v.label) } : v]));
    }
    catch { creatorCache = new Map(); }
    return creatorCache;
  }
  function saveCreators() {
    creatorCache = new Map([...creatorMap()].slice(-300));
    if (privateWindow) return;
    persist("creators", Object.fromEntries(creatorCache));
  }

  let lookupEpoch = 0;
  const requests = new Set();
  const refreshCancels = new Set();
  let refreshOperations = 0;
  function cancelLookups() {
    lookupEpoch++;
    for (const cancel of [...requests]) cancel();
    for (const release of [...refreshCancels]) release();
    inFlight.clear();
    failed.clear();
    coverQueue.length = 0; coverRunning = 0; coverFetching.clear();
  }
  const inFlight = new Map();
  const failed = new Map();
  const FAILED_MAX = 200;
  const noteFail = (k) => {
    failed.set(k, Date.now());
    if (failed.size > FAILED_MAX) failed.delete(failed.keys().next().value);
  };
  const RETRY_FAIL_MS = 10 * 60 * 1000;
  const RETRY_FAILED_MS = 6 * 60 * 60 * 1000;
  const recentlyFailed = slot => failed.has(slot) && Date.now() - failed.get(slot) < RETRY_FAILED_MS;

  const MAX_FETCH_BYTES = 512 * 1024;
  const FETCH_TIMEOUT_MS = 15000;
  const NS_BINDING_ABORTED = 0x804b0002;
  const lookupURIAllowed = uri => uri.scheme === "https" && !uri.userPass && !INTERNAL_HOST.test(uri.host);
  const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
  const clock = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  function lookupOwner() {
    return NetUtil.__zzrouterLookupsV1 ??= { requests: new Map(), metadata: new Map() };
  }
  function rememberMetadata(key, value) {
    const cache = metadataCache();
    cache.set(key, value);
    while (cache.size > ICON_MAX) cache.delete(cache.keys().next().value);
  }
  function fetchAnon(url, ctx, cb, maxBytes = MAX_FETCH_BYTES, jsonBody = null) {
    const uri = Services.io.newURI(url);
    if (!lookupURIAllowed(uri)) throw new Error("Lookup requires a public HTTPS hostname");
    const shared = lookupOwner().requests;
    const key = JSON.stringify([originOf(ctx), url, maxBytes, jsonBody]);
    let entry = shared.get(key);
    const deliver = body => { requests.delete(unsubscribe); cb(body); };
    const unsubscribe = () => {
      requests.delete(unsubscribe);
      entry.consumers.delete(deliver);
      if (!entry.consumers.size) entry.cancel?.();
    };
    if (entry) { requests.add(unsubscribe); entry.consumers.add(deliver); return; }
    entry = { consumers: new Set([deliver]), cancel: null };
    const principal = Services.scriptSecurityManager
      .createContentPrincipal(uri, originOf(ctx));
    const channel = NetUtil.newChannel({
      uri: url,
      loadingPrincipal: principal,
      securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
    });
    channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
    if (jsonBody !== null) {
      const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
      stream.data = JSON.stringify(jsonBody);
      channel.QueryInterface(Ci.nsIUploadChannel).setUploadStream(stream, "application/json", -1);
      channel.QueryInterface(Ci.nsIHttpChannel).requestMethod = "POST";
    }
    channel.notificationCallbacks = {
      QueryInterface: ChromeUtils.generateQI(["nsIInterfaceRequestor", "nsIChannelEventSink"]),
      getInterface(iid) { return this.QueryInterface(iid); },
      asyncOnChannelRedirect(_old, next, _flags, callback) {
        let allowed = false;
        try { allowed = lookupURIAllowed(next.URI); } catch {}
        callback.onRedirectVerifyCallback(allowed ? 0 : NS_BINDING_ABORTED);
      },
    };
    let done = false;
    let timer = null;
    const finish = (body) => {
      if (done) return;
      done = true;
      clock.clearTimeout(timer);
      shared.delete(key);
      for (const consumer of entry.consumers) { try { consumer(body); } catch {} }
      entry.consumers.clear();
    };
    const cancel = () => {
      done = true;
      clock.clearTimeout(timer);
      shared.delete(key);
      try { channel.cancel(NS_BINDING_ABORTED); } catch (error) { warnOnce("cancelling a request", error); }
    };
    entry.cancel = cancel;
    requests.add(unsubscribe); shared.set(key, entry);
    timer = clock.setTimeout(() => {
      try { channel.cancel(NS_BINDING_ABORTED); } catch (error) { warnOnce("cancelling a request", error); }
      note(`gave up on ${url.slice(0, 60)} after ${FETCH_TIMEOUT_MS / 1000}s`);
      finish(null);
    }, FETCH_TIMEOUT_MS);
    let body = "";
    try { channel.asyncOpen({
      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]),
      onStartRequest() {},
      onDataAvailable(_request, stream, _offset, count) {
        if (done) return;
        try {
          body += NetUtil.readInputStreamToString(stream, Math.min(count, maxBytes - body.length));
          if (body.length === maxBytes) {
            finish(body);
            try { channel.cancel(NS_BINDING_ABORTED); } catch (error) { warnOnce("cancelling a request", error); }
          }
        } catch {
          finish(null);
          try { channel.cancel(NS_BINDING_ABORTED); } catch (error) { warnOnce("cancelling a request", error); }
        }
      },
      onStopRequest(_request, status) {
        finish(Components.isSuccessCode(status) ? body : null);
      },
    }); } catch (error) {
      finish(null);
      try { channel.cancel(NS_BINDING_ABORTED); } catch (error) { warnOnce("cancelling a request", error); }
    }
  }
  const utf8 = (bytes) => new TextDecoder().decode(Uint8Array.from(bytes, c => c.charCodeAt(0)));

  function beginLookup(slot, tab) {
    if (noLookups() || retired) return null;
    const pending = inFlight.get(slot);
    const spec = tab?.linkedBrowser?.currentURI?.spec;
    if (pending) { if (tab) pending.waiters?.set(tab, spec); return null; }
    if (recentlyFailed(slot)) return null;
    const request = { epoch: lookupEpoch, waiters: new Map(tab ? [[tab, spec]] : []) };
    inFlight.set(slot, request);
    return request;
  }

  function finishLookup(slot, request) {
    if (request.epoch !== lookupEpoch) return;
    inFlight.delete(slot);
    for (const [tab, spec] of request.waiters) {
      if (tab.isConnected && !tab.closing && tab.linkedBrowser?.currentURI?.spec === spec &&
          slot.startsWith(`${contextOf(tab)}:`)) queueRoute(tab, "metadata");
    }
    request.waiters.clear();
  }

  function fetchCreator(tab, id) {
    const ctx = contextOf(tab), slot = scoped(id, ctx), request = beginLookup(slot, tab);
    if (!request) return;
    const done = record => {
      if (request.epoch !== lookupEpoch) return;
      if (record) { creatorMap().set(slot, record); saveCreators(); targetGen++; }
      else noteFail(slot);
      finishLookup(slot, request);
    };
    try {
      fetchAnon(OEMBED + encodeURIComponent(`https://www.youtube.com/watch?v=${id}`), ctx, body => {
        let record = null;
        if (body !== null) try {
          const j = JSON.parse(utf8(body)), label = String(j.author_name || "").trim();
          const key = channelKey(j.author_url);
          if (key && label && label.length <= 80) record = { key, label };
        } catch (error) { if (!(error instanceof SyntaxError)) warnOnce("reading a channel name", error); }
        done(record);
      });
    } catch (e) { note(`oembed setup failed for ${id}: ${e}`); done(null); }
  }

  function channelKey(url) {
    if (typeof url !== "string") return null;
    const m = /^https:\/\/(?:www\.|music\.)?youtube\.com\/(channel\/[A-Za-z0-9_-]+|@[\w.%~-]+|(?:c|user)\/[\w.%~-]+)(?:[/?#]|$)/.exec(url);
    if (!m) return null;
    return "https://www.youtube.com/" + (m[1].startsWith("channel/") ? m[1] : m[1].toLowerCase());
  }

  function subjectKey(key, ctx) {
    const channel = channelKey(key);
    return channel ? channelKey(creatorMap().get(scoped(channel, ctx))?.key) || channel : key;
  }

  function channelRecord(tab) {
    const key = channelKey(tab.linkedBrowser?.currentURI?.spec);
    if (!key) return null;
    const known = creatorMap().get(scoped(key, contextOf(tab)));
    return known || { key, label: null };
  }

  const PROFILE_SEGMENTS = new Set(["channel", "channels", "c", "user", "users", "u", "profile", "profiles",
    "creator", "creators", "author", "authors", "member", "members", "people", "streamer", "streamers", "r",
    "model", "models", "pornstar", "pornstars", "artist", "artists", "performer", "performers", "star", "stars"]);
  const WEAK_SEGMENTS = new Set(["c", "model", "models", "artist", "artists", "star", "stars", "people", "member", "members"]);
  const ROOT_HANDLE_SITES = ["twitch.tv", "kick.com", "x.com", "twitter.com", "instagram.com", "threads.net",
    "patreon.com", "github.com", "gitlab.com", "ko-fi.com", "buymeacoffee.com", "soundcloud.com", "vimeo.com",
    "dailymotion.com", "facebook.com", "pinterest.com", "deviantart.com", "artstation.com", "behance.net",
    "dribbble.com", "onlyfans.com", "fansly.com", "chaturbate.com", "stripchat.com", "bongacams.com",
    "cam4.com", "myfreecams.com", "fanvue.com", "gumroad.com", "linktr.ee", "substack.com", "medium.com",
    "tumblr.com", "bilibili.com", "nicovideo.jp", "trovo.live", "rumble.com", "odysee.com", "bsky.app",
    "linkedin.com", "steamcommunity.com", "itch.io", "codepen.io", "huggingface.co", "kaggle.com"];
  const PROFILE_RESERVED = new Set(["home", "explore", "search", "settings", "login", "logout", "signin", "signup",
    "register", "join", "about", "help", "support", "directory", "videos", "video", "watch", "p", "reel", "reels",
    "stories", "story", "hashtag", "hashtags", "tag", "tags", "i", "messages", "inbox", "notifications",
    "following", "followers", "jobs", "marketplace", "groups", "events", "pages", "trending", "popular",
    "categories", "category", "browse", "privacy", "terms", "legal", "features", "pricing", "topics",
    "collections", "sponsors", "orgs", "organizations", "new", "shorts", "feed", "live", "clips", "subscriptions",
    "downloads", "download", "upload", "dashboard", "account", "admin", "api", "blog", "news", "shop", "store",
    "cart", "checkout", "wallet", "status", "share", "intent", "embed", "oembed", "static", "assets", "cdn",
    "en", "de", "fr", "es", "pt", "ja", "ko", "zh", "ru", "it", "nl", "pl", "tr", "games", "game", "apps",
    "app", "docs", "wiki", "forum", "forums", "community", "contact", "careers", "press", "creators", "c"]);
  const CREATOR_ADAPTED = /(^|\.)(youtube\.com|youtu\.be|nexusmods\.com)$/;
  const handleOk = seg => typeof seg === "string" && seg.length >= 2 && seg.length <= 64 &&
    !/[\s<>"'\\]/.test(seg) && !/\.(?:html?|php|aspx?|jpe?g|png|gif|webp|svg|mp4|json|xml|txt)$/i.test(seg);
  function profileOf(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
    if (CREATOR_ADAPTED.test(host)) return null;
    const segs = u.pathname.split("/").filter(Boolean).map(seg => { try { return decodeURIComponent(seg); } catch { return seg; } });
    if (!segs.length) return null;
    const first = segs[0].toLowerCase(), key = path => `https://${host}/${path}`;
    const at = /^@([\w.~%+-]{2,64})$/.exec(segs[0]);
    if (at) return { key: key("@" + at[1].toLowerCase()), weak: false };
    if (host === "linkedin.com" && (first === "in" || first === "company") && handleOk(segs[1]))
      return { key: key(`${first}/${segs[1].toLowerCase()}`), weak: false };
    if (PROFILE_SEGMENTS.has(first) && handleOk(segs[1]) && !PROFILE_RESERVED.has(segs[1].toLowerCase()))
      return { key: key(`${first}/${first === "channel" ? segs[1] : segs[1].toLowerCase()}`), weak: WEAK_SEGMENTS.has(first) };
    const rooted = ROOT_HANDLE_SITES.some(d => host === d || host.endsWith("." + d));
    if (rooted && handleOk(segs[0]) && !PROFILE_RESERVED.has(first) && !/^\d+$/.test(segs[0]))
      return { key: key(first), weak: false };
    return null;
  }
  const sameSite = (a, b) => { try { return baseDomain(new URL(a).hostname) === baseDomain(new URL(b).hostname); } catch { return false; } };
  const UNSAFE_TEXT = /[\p{Cc}\p{Bidi_Control}]/gu;
  const handleLabel = key => { try { return decodeURIComponent(key.split("/").pop()).replace(UNSAFE_TEXT, "").replace(/^@/, "").slice(0, 80); } catch { return null; } };
  function creatorName(title, site) {
    if (typeof title !== "string") return null;
    let name = withoutUnread(title.replace(UNSAFE_TEXT, "")).trim();
    const parts = name.split(/\s+[|\-–—·•:]\s+/).map(p => p.trim()).filter(Boolean);
    if (parts.length > 1) {
      const low = (site || "").toLowerCase();
      name = (parts.find(p => p.toLowerCase() !== low && !low.includes(p.toLowerCase())) || parts[0]);
    }
    name = name.replace(/\s*\(@[^)]*\)\s*/g, " ").replace(/\s+(?:on|en|auf|sur)\s+\S+$/i, "").replace(/^Watch\s+/i, "").trim();
    return name && name.length <= 80 ? name : null;
  }
  const PROFILE_TYPES = /^(?:Person|ProfilePage|profile|Organization|MusicGroup)$/i;
  const metaAsked = new WeakMap();
  function askMeta(tab) {
    if (retired || tab.closing || tab.hasAttribute("pending")) return;
    const spec = tab.linkedBrowser?.currentURI?.spec, mark = `${spec}\n${tab.label}`;
    if (!/^https?:/i.test(spec || "") || metaAsked.get(tab) === mark) return;
    let actor = null;
    try { actor = tab.linkedBrowser.browsingContext?.currentWindowGlobal?.getActor("ZzRouterLinks"); } catch (error) { warnOnce("reaching the page for its details", error); }
    if (!actor) return;
    metaAsked.set(tab, mark);
    actor.sendQuery("ZzRouter:Meta").then(meta => {
      if (!retired && tab.isConnected && tab.linkedBrowser?.currentURI?.spec === spec) learnCreator(tab, spec, meta);
    }, () => {});
  }
  const bounded = (value, max = 500) => typeof value === "string" && value.length <= max ? value : "";
  function rememberCreator(ctx, slot, record) {
    const old = creatorMap().get(scoped(slot, ctx));
    if (old?.key === record.key && old.label === record.label) return false;
    creatorMap().set(scoped(slot, ctx), record);
    return true;
  }
  const IMAGE_HOSTS = {
    "youtube.com": ["ggpht.com", "googleusercontent.com", "ytimg.com"],
    "youtu.be": ["ggpht.com", "googleusercontent.com", "ytimg.com"],
    "github.com": ["githubusercontent.com"], "twitch.tv": ["jtvnw.net"],
    "reddit.com": ["redditmedia.com", "redd.it", "redditstatic.com"],
    "x.com": ["twimg.com"], "twitter.com": ["twimg.com"],
    "instagram.com": ["cdninstagram.com", "fbcdn.net"], "facebook.com": ["fbcdn.net"],
    "vimeo.com": ["vimeocdn.com"], "soundcloud.com": ["sndcdn.com"], "tiktok.com": ["tiktokcdn.com", "tiktokcdn-us.com"],
    "substack.com": ["substackcdn.com"], "spotify.com": ["scdn.co"], "bsky.app": ["bsky.app"],
  };
  const within = (host, domain) => host === domain || host.endsWith("." + domain);
  function imageAllowed(image, page) {
    if (!/^https:\/\/[^\s"'<>\\]+$/.test(image || "")) return false;
    try {
      const from = Services.io.newURI(page).host.toLowerCase(), to = Services.io.newURI(image).host.toLowerCase();
      if (baseDomain(from) === baseDomain(to)) return true;
      const site = Object.keys(IMAGE_HOSTS).find(domain => within(from, domain));
      return !!site && IMAGE_HOSTS[site].some(domain => within(to, domain));
    } catch { return false; }
  }
  function seedPicture(ctx, key, title, image, page) {
    if (!imageAllowed(image, page)) return;
    rememberMetadata(scoped(key, ctx), { title, canonical: key, image, at: Date.now() });
    failed.delete("icon:" + scoped(key, ctx));
  }
  function learnCreator(tab, spec, meta) {
    if (!meta || typeof meta !== "object") return;
    const ctx = contextOf(tab), site = bounded(meta.siteName, 120), title = bounded(meta.ogTitle) || bounded(meta.title);
    const types = [bounded(meta.ogType, 60), ...(Array.isArray(meta.types) ? meta.types.slice(0, 20).map(t => bounded(t, 60)) : [])];
    let changed = false;
    const own = profileOf(spec);
    if (own) {
      const label = creatorName(title, site) || handleLabel(own.key);
      if (label && (!own.weak || types.some(t => PROFILE_TYPES.test(t)))) {
        changed = rememberCreator(ctx, own.key, { key: own.key, label }) || changed;
        seedPicture(ctx, own.key, label, bounded(meta.ogImage, 2000), spec);
      }
    } else {
      const page = pageKey(spec);
      const authors = Array.isArray(meta.authors) ? meta.authors.slice(0, 8) : [];
      for (const author of authors) {
        let url = bounded(author?.url, 2000), name = creatorName(bounded(author?.name, 200), site);
        try { url = url ? new URL(url, spec).href : ""; } catch { url = ""; }
        if (!url || !sameSite(url, spec)) continue;
        const profile = profileOf(url);
        if (!profile || profile.weak && !name) continue;
        name ||= creatorMap().get(scoped(profile.key, ctx))?.label || handleLabel(profile.key);
        if (!name) continue;
        changed = rememberCreator(ctx, "page:" + page, { key: profile.key, label: name }) || changed;
        if (!creatorMap().has(scoped(profile.key, ctx))) rememberCreator(ctx, profile.key, { key: profile.key, label: name });
        seedPicture(ctx, profile.key, name, bounded(author.image, 2000), spec);
        break;
      }
      const oembed = bounded(meta.oembed, 2000), slot = "oembed:" + scoped(page, ctx);
      if (!creatorMap().has(scoped("page:" + page, ctx)) && oembed && !noLookups() &&
          !recentlyFailed(slot)) {
        try {
          const href = new URL(oembed, spec).href;
          if (sameSite(href, spec)) fetchAnon(href, ctx, body => {
            if (retired) return;
            let profile = null, name = null;
            if (body !== null) try {
              const j = JSON.parse(utf8(body)), url = new URL(String(j.author_url || ""), spec).href;
              profile = sameSite(url, spec) && profileOf(url); name = creatorName(String(j.author_name || ""), site);
            } catch (error) { if (!(error instanceof SyntaxError)) warnOnce("reading a creator name", error); }
            if (!profile || !name) { noteFail(slot); return; }
            rememberCreator(ctx, "page:" + page, { key: profile.key, label: name });
            if (!creatorMap().has(scoped(profile.key, ctx))) rememberCreator(ctx, profile.key, { key: profile.key, label: name });
            saveCreators(); targetGen++; queueRoute(tab, "creator");
          }, 64 * 1024);
        } catch (error) { warnOnce("asking for a creator name", error); }
      }
    }
    if (changed) { saveCreators(); targetGen++; queueRoute(tab, "creator"); }
  }
  function genericCreator(tab, learn) {
    const spec = tab.linkedBrowser?.currentURI?.spec;
    if (!/^https?:/i.test(spec || "")) return null;
    const ctx = contextOf(tab), own = profileOf(spec);
    if (own) {
      const known = creatorMap().get(scoped(own.key, ctx));
      if (learn && !known) askMeta(tab);
      if (known?.label) return known;
      return own.weak ? null : { key: own.key, label: handleLabel(own.key) };
    }
    const page = pageKey(spec), known = page && creatorMap().get(scoped("page:" + page, ctx));
    if (learn && !known) askMeta(tab);
    if (!known) return null;
    const label = creatorMap().get(scoped(known.key, ctx))?.label || known.label;
    return { key: known.key, label };
  }

  function metaValue(html, name) {
    const tags = html?.match(/<meta\b[^>]{0,2048}>/gi) || [];
    const tag = tags.find(t => new RegExp(`\\b(?:property|name)\\s*=\\s*(["'])${name}\\1`, "i").test(t));
    const value = tag && /\bcontent\s*=\s*(["'])(.{1,1000}?)\1/i.exec(tag)?.[2];
    return value?.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#(?:39|x27);/gi, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  }

  function fetchMetadata(url, ctx, cb, fresh = false) {
    const cache = metadataCache(), key = scoped(url, ctx);
    const hit = cache.get(key);
    if (!fresh && hit && Date.now() - hit.at < RETRY_FAIL_MS) { cb(hit); return; }
    fetchAnon(url, ctx, body => {
      if (!body) { cb(null); return; }
      let value;
      try {
        const html = utf8(body);
        const image = metaValue(html, "og:image");
        value = { title: metaValue(html, "og:title"), canonical: metaValue(html, "og:url"),
          image: imageAllowed(image, url) ? image : "", at: Date.now() };
      } catch { cb(null); return; }
      rememberMetadata(key, value);
      const canonical = channelKey(url) && channelKey(value.canonical) ||
        (nexusURLFrom(url)?.game && nexusURLFrom(value.canonical)?.game);
      if (canonical) rememberMetadata(scoped(canonical, ctx), value);
      cb(value);
    }, 1024 * 1024);
  }

  function fetchPageName(tab, key, kind) {
    const ctx = contextOf(tab), slot = scoped(key, ctx), request = beginLookup(slot, tab);
    if (!request) return;
    const done = record => {
      if (request.epoch !== lookupEpoch) return;
      if (record) {
        creatorMap().set(slot, record);
        if (record.key !== key) creatorMap().set(scoped(record.key, ctx), record);
        const picture = iconMap().get(slot), canonical = scoped(record.key, ctx);
        if (kind === "channel" && picture?.d && !iconMap().get(canonical)?.d) {
          iconMap().set(canonical, picture); saveIcons();
        }
        saveCreators(); targetGen++;
        if (kind === "channel") queueChannelDuplicates();
      }
      else noteFail(slot);
      finishLookup(slot, request);
    };
    try {
      fetchMetadata(key, ctx, metadata => {
        let record = null;
        try {
          const canonical = metadata?.canonical;
          let label = metadata?.title;
          let canonicalKey = kind === "author" ? nexusURLFrom(canonical)?.author : channelKey(canonical);
          if (kind === "music") {
            canonicalKey = musicKey(canonical);
            if (!canonicalKey) return done(null);
            label = label?.replace(/ - YouTube Music$/, "");
            const opaque = key.includes("?list=") ? key.split("?list=")[1] : key.split("/").at(-1);
            if (label === opaque || label === canonicalKey.split(/[/?=]/).at(-1)) return done(null);
          } else if (kind === "author") {
            if (!canonicalKey) return done(null);
            label = label?.replace(/'s Profile(?: - Nexus Mods)?$/, "");
          } else if (canonicalKey) label = label?.replace(/ - YouTube$/, "");
          else return done(null);
          if (label && label.length <= 160 && !/^(?:YouTube Music|YouTube|Nexus Mods)$/.test(label))
            record = { key: canonicalKey || key, label };
        } catch {}
        done(record);
      });
    } catch { done(null); }
  }

  function musicKey(spec) {
    const m = /^https:\/\/music\.youtube\.com\/browse\/([\w-]+)(?:[?#]|$)/.exec(spec || "");
    if (m) return `https://music.youtube.com/browse/${m[1]}`;
    const list = /^https:\/\/music\.youtube\.com\/playlist\?/.test(spec || "") &&
      new URLSearchParams(spec.split("?")[1]).get("list");
    return list && /^[\w-]+$/.test(list) ? `https://music.youtube.com/playlist?list=${list}` : null;
  }
  function musicPage(tab, learn) {
    const key = musicKey(tab.linkedBrowser?.currentURI?.spec);
    if (!key) return null;
    const known = creatorMap().get(scoped(key, contextOf(tab)));
    if (!known && learn) fetchPageName(tab, key, "music");
    return known || null;
  }

  function nexusURLFrom(spec) {
    const m = /^https?:\/\/(?:www\.|next\.)?nexusmods\.com(\/[^?#]*)?(?:\?([^#]*))?/.exec(spec || "");
    if (!m || !/^https?:\/\/(?:www\.|next\.)?nexusmods\.com(?:[/?#]|$)/.test(spec)) return null;
    const path = (m[1] || "/").split("/").filter(Boolean), query = new URLSearchParams(m[2] || "");
    const author = path[0] === "profile" && /^[\w%-]+$/.test(path[1] || "")
      ? `https://www.nexusmods.com/profile/${path[1].toLowerCase()}`
      : path[0] === "users" && /^\d+$/.test(path[1] || "") ? `https://www.nexusmods.com/users/${path[1]}` : null;
    const slug = path[0] === "games" ? path[1]
      : path.length === 1 || ["mods", "files", "images", "videos", "articles"].includes(path[1]) ? path[0] : null;
    const game = !author && slug && /^[a-z0-9][a-z0-9-]*$/.test(slug) &&
      !BUILTIN_IGNORE.has(slug) && !["mods", "collections", "vortex", "premium", "site"].includes(slug)
      ? `https://www.nexusmods.com/games/${slug}` : null;
    const gameId = query.get("gameId") || query.get("game_id");
    return { author, game, gameId: /^\d+$/.test(gameId || "") ? gameId : null };
  }
  const nexusURL = tab => nexusURLFrom(tab.linkedBrowser?.currentURI?.spec);
  const nexusContext = new WeakMap();
  const NEXUS_CONTEXT = "zzrouterNexus";

  function savedNexus(tab) {
    if (nexusContext.has(tab)) return nexusContext.get(tab);
    let value = null;
    try {
      const saved = JSON.parse(window.SessionStore.getCustomTabValue(tab, NEXUS_CONTEXT) || "null");
      if (saved && nexusURLFrom(saved.game)?.game === saved.game &&
          saved.ctx === contextOf(tab) && saved.ws === wsOf(tab)) value = saved;
    } catch (error) { warnOnce("reading the saved Nexus game of a tab", error); }
    nexusContext.set(tab, value);
    return value;
  }
  function saveNexus(tab, value) {
    if (JSON.stringify(savedNexus(tab)) !== JSON.stringify(value)) {
      nexusContext.set(tab, value); targetCache.delete(tab);
    }
    if (privateWindow) return;
    const needsRecord = value && nexusURL(tab)?.author && !ancestorsOf(tab).some(g =>
      g.getAttribute("data-zzrouter-subject") === value.game &&
      Number(g.getAttribute("data-zzrouter-context")) === value.ctx);
    try {
      const text = needsRecord ? JSON.stringify(value) : "";
      if (window.SessionStore.getCustomTabValue(tab, NEXUS_CONTEXT) === text) return;
      if (text) window.SessionStore.setCustomTabValue(tab, NEXUS_CONTEXT, text);
      else window.SessionStore.deleteCustomTabValue(tab, NEXUS_CONTEXT);
    } catch {}
  }
  function captureNexus(tab, source = null) {
    if (nativeManaged(tab)) return;
    const nx = nexusURL(tab), prior = savedNexus(tab);
    if (!nx) {
      if (tab.linkedBrowser?.currentURI?.spec === "about:blank" && (source || prior?.initial)) {
        const inherited = source ? savedNexus(source) : prior;
        if (inherited) saveNexus(tab, { ...inherited, initial: true, ctx: contextOf(tab), ws: inherited.ws || wsOf(tab) });
      } else saveNexus(tab, null);
      return;
    }
    const currentGame = nx.game || (!nx.author && nx.gameId ? nexusGame(tab, false)?.key : null);
    if (currentGame) {
      const parent = ancestorsOf(tab).find(g => g.getAttribute("data-zzrouter-subject") === currentGame);
      saveNexus(tab, { game: currentGame, parent: parent?.id || null, ws: wsOf(tab), ctx: contextOf(tab) });
      return;
    }
    if (!nx.author) { saveNexus(tab, null); return; }
    const inherited = prior || (source && savedNexus(source));
    const explicit = nx.gameId ? nexusGame(tab, false)?.key : null;
    if (nx.gameId && !explicit) { saveNexus(tab, null); return; }
    const parent = ancestorsOf(tab).find(g => nexusURLFrom(g.getAttribute("data-zzrouter-subject"))?.game &&
      (!explicit || g.getAttribute("data-zzrouter-subject") === explicit) &&
      Number(g.getAttribute("data-zzrouter-context")) === contextOf(tab));
    const game = explicit || parent?.getAttribute("data-zzrouter-subject") || inherited?.game;
    if (game) saveNexus(tab, { game, parent: parent?.id || inherited?.parent || null,
      ws: inherited?.ws || wsOf(tab), ctx: contextOf(tab) });
  }
  function nexusGame(tab, learn = true) {
    const nx = nexusURL(tab);
    if (!nx) return null;
    let key = nx.game || (nx.author ? savedNexus(tab)?.game : null);
    if (nx.gameId && (nx.author || !nx.game)) {
      const match = [...creatorMap()].find(([k, v]) => k.startsWith(`${contextOf(tab)}:https://www.nexusmods.com/games/`) && v.gameId === nx.gameId);
      key = match ? match[0].slice(match[0].indexOf(":") + 1) : null;
      if (!key && learn) fetchNexusGame(tab, nx.gameId);
    }
    if (!key) return null;
    const slug = key.split("/").at(-1);
    const label = aliasMap().get(slug) || creatorMap().get(scoped(key, contextOf(tab)))?.label || segName(tab, slug, learn);
    return { key, label };
  }
  function fetchNexusGame(tab, id) {
    const ctx = contextOf(tab), slot = scoped("nexus-game:" + id, ctx), request = beginLookup(slot, tab);
    if (!request) return;
    const done = body => {
      if (request.epoch !== lookupEpoch) return;
      let record = null;
      if (body !== null) try {
        const game = JSON.parse(utf8(body))?.data?.game;
        if (String(game?.id) === id && /^[a-z0-9][a-z0-9-]*$/.test(game.domainName) &&
            typeof game.name === "string" && game.name.trim() && game.name.length <= 160) {
          record = { key: `https://www.nexusmods.com/games/${game.domainName}`, label: game.name, gameId: id };
          creatorMap().set(scoped(record.key, ctx), record); saveCreators(); targetGen++;
        }
      } catch (error) { if (!(error instanceof SyntaxError)) warnOnce("reading a Nexus game name", error); }
      if (!record) noteFail(slot);
      finishLookup(slot, request);
    };
    try { fetchAnon("https://api.nexusmods.com/v2/graphql", ctx, done, MAX_FETCH_BYTES,
      { query: `{game(id:"${id}"){id name domainName}}` }); }
    catch { done(null); }
  }

  function authorRecord(tab, nx, learn) {
    const known = creatorMap().get(scoped(nx.author, contextOf(tab)));
    if (!known && learn) fetchPageName(tab, nx.author, "author");
    if (known) return known;
    if (nx.author.includes("/profile/")) {
      let label; try { label = decodeURIComponent(nx.author.split("/").at(-1)); } catch { return null; }
      return { key: nx.author, label };
    }
    return null;
  }

  const ROUND_HOSTS = /(^|\.)(youtube\.com|github\.com|twitch\.tv|tiktok\.com|x\.com|twitter\.com|instagram\.com|threads\.net|bsky\.app|mastodon\.social|reddit\.com|patreon\.com|kick\.com)$/;
  const ICON_ASPECT = [0.6, 1.6];
  const ICON_MAX = 300;
  const ICON_PX = 64;
  const bannerMode = () => [1, 2, 3].includes(num("nexus-banners", 0)) ? num("nexus-banners", 0) : 0;
  const channelBannerMode = () => [1, 2, 3].includes(num("youtube-banners", 0)) ? num("youtube-banners", 0) : 0;
  const modTabsUseGameBanner = () => bool("nexus-page-covers", false) && num("nexus-page-cover-source", 0) === 1;
  const nexusPageTab = tab => {
    if (!/(^|\.)nexusmods\.com$/.test(hostOf(tab) || "")) return false;
    try { return /\/mods\/\d+|\/collections\//.test(new URL(tabURL(tab)).pathname); } catch { return false; }
  };
  const nexusRendition = () => num("nexus-icon", 0) === 1 ? "tile" : "thumbnail";
  const imageData = value => typeof value === "string" && /^data:image\/(?:webp|png);base64,[A-Za-z0-9+/=]+$/.test(value);
  let iconCache = null;
  function iconMap() {
    if (iconCache) return iconCache;
    try {
      iconCache = new Map(Object.entries(readCache("avatars"))
        .map(([k, v]) => [k, typeof v === "string" ? { d: v, s: "round" } : v])
        .filter(([k, v]) => /^\d+:https:\/\//.test(k) && v?.d));
    } catch { iconCache = new Map(); }
    return iconCache;
  }
  function saveIcons() {
    iconCache = new Map([...iconMap()].slice(-ICON_MAX));
    if (privateWindow) return;
    persist("avatars", Object.fromEntries(iconCache));
  }

  function boundedIcons(entries) {
    let text = JSON.stringify(Object.fromEntries(entries));
    for (const entry of entries) {
      if (text.length <= 900000) break;
      if (!entry[1]?.b) continue;
      entry[1] = { ...entry[1] }; delete entry[1].b;
      noteFail("banner:" + entry[0]);
      text = JSON.stringify(Object.fromEntries(entries));
    }
    while (text.length > 900000 && entries.length) { entries.shift(); text = JSON.stringify(Object.fromEntries(entries)); }
    return text;
  }

  async function toIcon(bytes, banner = false) {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(bytes, c => c.charCodeAt(0))]));
    if (bmp.width > 4096 || bmp.height > 4096) { bmp.close(); return null; }
    const aspect = bmp.width / bmp.height;
    const bounds = banner === "cover" ? [0.5, 8] : banner ? [2, 8] : ICON_ASPECT;
    if (aspect < bounds[0] || aspect > bounds[1]) { bmp.close(); return null; }
    const side = Math.min(bmp.width, bmp.height);
    const crop = banner === "cover" ? letterbox(bmp) : [0, 0, bmp.width, bmp.height];
    const shown = crop[2] / crop[3];
    const width = banner ? 384 : ICON_PX, height = banner ? Math.round(width / (banner === "cover" ? shown : aspect)) : ICON_PX;
    const c = new OffscreenCanvas(width, height);
    if (banner) c.getContext("2d").drawImage(bmp, ...crop, 0, 0, width, height);
    else c.getContext("2d").drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, width, height);
    bmp.close();
    const buf = new Uint8Array(await (await c.convertToBlob({ type: "image/webp", quality: 0.85 })).arrayBuffer());
    let bin = ""; for (const b of buf) bin += String.fromCharCode(b);
    return `data:image/webp;base64,${btoa(bin)}`;
  }

  function letterbox(bmp) {
    const w = bmp.width, h = bmp.height, full = [0, 0, w, h];
    if (w > 1600 || h > 1600) return full;
    const g = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, w, h).data;
    const dark = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
        const i = (y * w + x) * 4;
        if (px[i] > 28 || px[i + 1] > 28 || px[i + 2] > 28) return false;
      }
      return true;
    };
    let left = 0, right = w, top = 0, bottom = h;
    while (left < w / 4 && dark(left, 0, left + 1, h)) left++;
    while (right > w * 3 / 4 && dark(right - 1, 0, right, h)) right--;
    while (top < h / 4 && dark(left, top, right, top + 1)) top++;
    while (bottom > h * 3 / 4 && dark(left, bottom - 1, right, bottom)) bottom--;
    if (right - left <= w / 2 || bottom - top <= h / 2 || (left < 3 && w - right < 3 && top < 3 && h - bottom < 3)) return full;
    return [left, top, right - left, bottom - top];
  }

  function fetchPicture(url, ctx, banner, done) {
    try { fetchAnon(url, ctx, bytes => {
      if (!bytes || bytes.length > (banner ? MAX_FETCH_BYTES - 1 : 400000)) return done(null);
      toIcon(bytes, banner).then(done, () => done(null));
    }); } catch { done(null); }
  }

  function fetchSectionBanner(label, ctx, gameId, refresh = false) {
    if (retired || noLookups() || !bool("section-icons", true) || !(bannerMode() || modTabsUseGameBanner()) || !/^[1-9]\d*$/.test(gameId || "")) return;
    if (nexusURLFrom(label)?.game !== label) return;
    const key = scoped(label, ctx), slot = "banner:" + key;
    if ((!refresh && iconMap().get(key)?.b) || inFlight.has(slot) || recentlyFailed(slot)) return;
    if (!(bannerMode() & 2) && !modTabsUseGameBanner() && !groups().some(g => g.getAttribute("data-zzrouter-picture") === label &&
        Number(g.getAttribute("data-zzrouter-context")) === ctx && window.Groupflow?.automaticPictureAllowed?.(g))) return;
    inFlight.set(slot, true);
    const epoch = lookupEpoch;
    fetchPicture(`https://images.nexusmods.com/images/games/v2/${gameId}/hero.jpg`, ctx, true, banner => {
      if (epoch !== lookupEpoch) return;
      inFlight.delete(slot);
      if (!banner) { noteFail(slot); return; }
      const current = iconMap().get(key);
      if (current?.g !== gameId) return;
      iconMap().set(key, { ...current, b: banner }); saveIcons(); repaintSubjects(new Set([key]));
    });
  }

  const CHANNEL_PAGE_BYTES = 3 * 1024 * 1024;
  function channelBannerURL(html) {
    const at = html.indexOf('"banner":{"imageBannerViewModel"');
    if (at < 0) return null;
    let best = null, width = 0;
    for (const m of html.slice(at, at + 4000).matchAll(/"url":"(https:\/\/yt3\.googleusercontent\.com\/[\w\-=,.~]+)","width":(\d+)/g)) {
      if (m.index > 1500) break;
      const w = Number(m[2]);
      if (!best || (width < 768 ? w > width : w >= 768 && w < width)) { best = m[1]; width = w; }
    }
    return best;
  }
  function fetchChannelBanner(label, ctx, refresh = false) {
    if (retired || noLookups() || !bool("section-icons", true) || !channelBannerMode() || channelKey(label) !== label) return;
    const key = scoped(label, ctx), slot = "banner:" + key, current = iconMap().get(key);
    if (!current?.d || (!refresh && (current.b || (current.nb && Date.now() - current.nb < 6048e5))) || inFlight.has(slot) || Date.now() - (failed.get(slot) || 0) < RETRY_FAIL_MS) return;
    inFlight.set(slot, true);
    const epoch = lookupEpoch;
    const fail = () => { if (epoch !== lookupEpoch) return; inFlight.delete(slot); noteFail(slot); };
    try {
      fetchAnon(label, ctx, body => {
        if (epoch !== lookupEpoch) return;
        let url = null;
        try { url = body && channelBannerURL(utf8(body)); } catch {}
        if (!url) {
          fail(); note(`no banner for "${label}"`);
          const now = iconMap().get(key);
          if (body && now?.d) { iconMap().set(key, { ...now, nb: Date.now() }); saveIcons(); }
          return;
        }
        fetchPicture(url, ctx, true, banner => {
          if (epoch !== lookupEpoch) return;
          inFlight.delete(slot);
          if (!banner) { noteFail(slot); return; }
          const now = iconMap().get(key);
          if (!now?.d) return;
          iconMap().set(key, { ...now, b: banner }); saveIcons(); repaintSubjects(new Set([key]));
        });
      }, CHANNEL_PAGE_BYTES);
    } catch { fail(); }
  }

  function paintBanner(node, data) {
    const opacity = Math.max(0, Math.min(100, num("nexus-banner-opacity", 25))) / 100;
    const blur = Math.max(0, Math.min(20, Math.round(num("cover-blur", 0)) || 0));
    const value = imageData(data) && opacity ? (blur ? `${opacity}:${blur}:${data}` : `${opacity}:${data}`) : null;
    if ((node.getAttribute("data-zzrouter-banner") || null) === value) return false;
    if (value) {
      const image = blur
        ? `<filter id="b" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="${blur}"/></filter><image x="-8%" y="-8%" width="116%" height="116%" preserveAspectRatio="xMidYMid slice" opacity="${opacity}" filter="url(#b)" href="${data}"/>`
        : `<image width="100%" height="100%" preserveAspectRatio="xMidYMid slice" opacity="${opacity}" href="${data}"/>`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${image}</svg>`;
      node.setAttribute("data-zzrouter-banner", value);
      node.style?.setProperty("--zzrouter-banner-data", `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
    } else {
      node.removeAttribute("data-zzrouter-banner"); node.style?.removeProperty("--zzrouter-banner-data");
    }
    return true;
  }

  const COVER_SETTINGS = { video: "video-covers", nexus: "nexus-page-covers", page: "page-covers" };
  const covers = new Map(), coverFailed = new Set(), coverAsked = new WeakMap(), coverFetching = new Set();
  const coversOn = () => Object.values(COVER_SETTINGS).some(k => bool(k, false));
  const videoFrames = () => num("video-cover-source", 0) === 1;
  const coverSlot = tab => {
    const key = pageKey(tabURL(tab));
    return key && scoped(key, contextOf(tab)) + (videoFrames() && videoId(tab) ? "#frame" : "");
  };
  function coverFor(tab) {
    const slot = coverSlot(tab), cover = slot && covers.get(slot);
    if (cover?.kind === "nexus" && modTabsUseGameBanner()) return null;
    return !retired && cover && bool(COVER_SETTINGS[cover.kind], false) ? cover.d : null;
  }
  function coverKind(tab, meta) {
    const host = hostOf(tab) || "";
    if (/(^|\.)nexusmods\.com$/.test(host)) {
      let path = "";
      const url = tabURL(tab);
        if (URL.canParse(url)) path = new URL(url).pathname;
      return /\/mods\/\d+|\/collections\//.test(path) ? "nexus" : null;
    }
    return /^video/i.test(bounded(meta?.ogType, 60)) ? "video" : "page";
  }
  const coverQueue = [];
  let coverRunning = 0;
  function fetchCover(slot, kind, url, ctx) {
    if (coverFetching.has(slot)) return;
    coverFetching.add(slot);
    coverQueue.push({ slot, kind, url, ctx });
    nextCover();
  }
  function nextCover() {
    while (coverRunning < 3 && coverQueue.length) {
      const { slot, kind, url, ctx } = coverQueue.shift();
      coverRunning++;
      fetchPicture(url, ctx, "cover", data => {
        coverRunning--; coverFetching.delete(slot);
        if (retired) return;
        if (!data) coverFailed.add(slot);
        else {
          covers.delete(slot); covers.set(slot, { d: data, kind });
          while (covers.size > 240) covers.delete(covers.keys().next().value);
          for (const tab of allTabs()) if (coverSlot(tab) === slot) updatePicture(tab, false);
          saveCover(slot, covers.get(slot));
        }
        nextCover();
      });
    }
  }
  const savedCover = c => c && typeof c === "object" && Object.hasOwn(COVER_SETTINGS, c.kind) &&
    typeof c.d === "string" && c.d.length < 200000 && /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(c.d);
  function saveCover(slot, cover) {
    if (privateWindow) return;
    persist("covers", { ...readCache("covers"), [slot]: { d: cover.d, kind: cover.kind } });
  }
  let coversLoaded = false;
  function loadCovers() {
    for (const [slot, c] of Object.entries(readCache("covers"))) if (savedCover(c) && !covers.has(slot)) covers.set(slot, { d: c.d, kind: c.kind });
    coversLoaded = true;
    if (coversOn()) for (const tab of allTabs()) updatePicture(tab, false);
  }
  function wantCover(tab) {
    if (retired || noLookups() || !coversLoaded || tab.closing || !coversOn()) return;
    const slot = coverSlot(tab), ctx = contextOf(tab);
    if (!slot || covers.has(slot) || coverFailed.has(slot)) return;
    const id = videoId(tab);
    if (id && /^[\w-]{6,20}$/.test(id)) {
      if (bool("video-covers", false)) fetchCover(slot, "video", `https://i.ytimg.com/vi/${id}/${videoFrames() ? "mq2" : "mqdefault"}.jpg`, ctx);
      return;
    }
    if (tab.hasAttribute("pending") || tab.hasAttribute("busy")) return;
    const spec = tab.linkedBrowser?.currentURI?.spec, mark = `${spec}\n${tab.label}`;
    if (!/^https?:/i.test(spec || "") || coverAsked.get(tab) === mark) return;
    let actor = null;
    try { actor = tab.linkedBrowser.browsingContext?.currentWindowGlobal?.getActor("ZzRouterLinks"); } catch (error) { warnOnce("reaching the page for its cover", error); }
    if (!actor) return;
    coverAsked.set(tab, mark);
    actor.sendQuery("ZzRouter:Meta").then(meta => {
      if (retired || !tab.isConnected || tab.linkedBrowser?.currentURI?.spec !== spec || !meta || typeof meta !== "object") return;
      const kind = coverKind(tab, meta), image = bounded(meta.ogImage);
      if (kind === "nexus" && modTabsUseGameBanner()) return;
      if (kind && bool(COVER_SETTINGS[kind], false) && imageAllowed(image, spec)) fetchCover(slot, kind, image, ctx);
    }, () => {});
  }

  function fetchSectionIcon(label, pageUrl, ctx, shape, refresh = false) {
    if (retired || noLookups() || !bool("section-icons", true) || !pageUrl) return;
    try { if (!lookupURIAllowed(Services.io.newURI(pageUrl))) return; } catch { return; }
    const key = scoped(label, ctx), slot = "icon:" + key;
    if (!refresh && channelKey(pageUrl) && inFlight.has(scoped(pageUrl, ctx))) return;
    const nexus = nexusURLFrom(pageUrl)?.game === pageUrl, rendition = nexus ? nexusRendition() : null;
    const cachedIcon = iconMap().get(key);
    if (!refresh && cachedIcon?.d && (!nexus || cachedIcon.n === rendition)) {
      if (nexus) fetchSectionBanner(label, ctx, cachedIcon.g);
      return;
    }
    if (inFlight.has(slot)) return;
    const lastFail = failed.get(slot);
    if (lastFail && recentlyFailed(slot)) return;
    inFlight.set(slot, true);
    const epoch = lookupEpoch;
    const refreshes = lookupOwner().refreshes ??= new Map();
    if (refresh && refreshes.has(key)) { inFlight.delete(slot); return; }
    const operation = {};
    if (refresh) { refreshes.set(key, operation); refreshOperations++; }
    const release = () => { if (refreshes.get(key) === operation) refreshes.delete(key); refreshCancels.delete(release); };
    if (refresh) refreshCancels.add(release);
    const done = (icon, gameId = null) => {
      release();
      if (epoch !== lookupEpoch) return;
      inFlight.delete(slot);
      if (!icon) { noteFail(slot); note(`no usable picture for "${label}"; favicon stays`); return; }
      const old = iconMap().get(key);
      iconMap().set(key, { d: icon, s: shape, ...(nexus ? { n: rendition, g: gameId } : {}),
        ...(gameId && old?.g === gameId && old.b ? { b: old.b } : !nexus && old?.b ? { b: old.b } : {}) });
      saveIcons();
      note(`icon for "${label}"`);
      repaintSubjects(new Set([key]));
      if (nexus) fetchSectionBanner(label, ctx, gameId, refresh);
    };
    try {
      fetchMetadata(pageUrl, ctx, metadata => {
        if (epoch !== lookupEpoch) return;
        if (!metadata) return done(null);
        const img = metadata.image?.replace(/=s\d+/, "=s256");
        if (nexus) {
          const art = /^https:\/\/images\.nexusmods\.com\/images\/games\/(?:v2\/([1-9]\d*)\/tile|4_3\/tile_([1-9]\d*))\.(?:jpg|png|webp)(?:\?[^\s"'<>\\]*)?$/.exec(img || "");
          const canonical = metadata.canonical?.replace(/^https:\/\/(?:next\.)?nexusmods\.com\//, "https://www.nexusmods.com/").replace(/\/$/, "");
          if (!art || canonical !== pageUrl) return done(null);
          const gameId = art[1] || art[2];
          const name = metadata.title?.replace(/ Mods(?: - Nexus Mods)?$/, "");
          if (!refresh && name && name.length <= 160) {
            creatorMap().set(key, { key: pageUrl, label: name, gameId }); saveCreators(); targetGen++;
            for (const tab of allTabs()) {
              const nx = nexusURL(tab);
              if (nx?.author && nx.gameId === gameId && contextOf(tab) === ctx) queueRoute(tab, "game metadata");
            }
          }
          const finish = icon => done(icon, art[1] || null);
          const cover = () => fetchPicture(img, ctx, false, finish);
          if (!art[1] || rendition === "tile") return cover();
          return fetchPicture(`https://images.nexusmods.com/images/games/v2/${gameId}/thumbnail.jpg`, ctx, false,
            icon => { if (epoch !== lookupEpoch) return; if (icon) finish(icon); else cover(); });
        }
        if (!img || !/^https:\/\/[^\s"'<>\\]+$/.test(img)) return done(null);
        fetchPicture(img, ctx, false, done);
      }, refresh);
    } catch (e) { note(`icon setup failed for "${label}": ${e}`); done(null); }
  }

  const INTERNAL_HOST = /^(?:localhost|[^.]+|\d{1,3}(?:\.\d{1,3}){3}|\[[^\]]*\]|.+\.(?:local|localhost|internal|lan|home|corp|intranet))$/i;

  function picturesEnabled(host) {
    const excluded = num("auto-path-mode", 0) === 1 && pathDomains().some(d => host === d || host?.endsWith("." + d));
    return bool("section-icons", true) && !excluded;
  }

  function legacyPicture(g) {
    const label = (g.label || "").trim().toLowerCase();
    let picture = null;
    for (const tab of g.tabs ?? []) {
      if (!tab.isConnected || tab.closing) continue;
      const record = pictureSubject(tab, false), parts = pathParts(tab, false);
      if (record) {
        parts.push(partFor(record, tab));
        const seg = record.key.split("/").at(-1);
        for (const name of [record.label, segName(tab, seg, false), prettify(seg.replace(/^@/, ""))])
          if (name) parts.push({ ...partFor(record, tab), label: name });
      }
      const part = parts.find(p => p.picture && p.label?.trim().toLowerCase() === label);
      if (!part || !picturesEnabled(hostOf(tab)) ||
          (picture && (picture.key !== part.picture || picture.ctx !== part.ctx))) return null;
      picture = { key: part.picture, ctx: part.ctx };
    }
    return picture;
  }

  function stampIcons(learn = false, targets = groups()) {
    const on = !retired && bool("section-icons", true);
    const changed = [];
    let removed = false;
    for (const g of targets) {
      let picture = null;
      if (on && !nativeManaged(g) && parentOf(g)) {
        const key = g.getAttribute("data-zzrouter-picture"), ctx = g.getAttribute("data-zzrouter-context");
        if (key && /^https:\/\//.test(key) && /^\d+$/.test(ctx || "")) picture = { key, ctx: Number(ctx) };
        else if (!g.hasAttribute("data-zzrouter-subject")) {
          picture = legacyPicture(g);
          if (picture) {
            g.setAttribute("data-zzrouter-picture", picture.key);
            g.setAttribute("data-zzrouter-context", picture.ctx);
            g.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
          }
        }
      }
      const want = picture?.key && picturesEnabled(/^https:\/\/([^/]+)/.exec(picture.key)?.[1])
        ? iconMap().get(scoped(subjectKey(picture.key, picture.ctx), picture.ctx)) || iconMap().get(scoped(picture.key, picture.ctx)) : null;
      const automatic = window.Groupflow?.automaticPictureAllowed?.(g);
      const nexus = picture && nexusURLFrom(picture.key)?.game === picture.key;
      const channel = !!picture && !!channelKey(picture.key);
      paintBanner(g, automatic && ((nexus && (bannerMode() & 1)) || (channel && (channelBannerMode() & 1))) ? want?.b : null);
      if (on && automatic && picture) {
        if (learn) fetchSectionIcon(picture.key, picture.key, picture.ctx, nexus ? "square" : "round");
        if (want?.g && (bannerMode() & 1)) fetchSectionBanner(picture.key, picture.ctx, want.g);
        if (channel && (channelBannerMode() & 1) && want?.d && !want.b) {
          const own = scoped(subjectKey(picture.key, picture.ctx), picture.ctx);
          fetchChannelBanner(iconMap().get(own)?.d ? subjectKey(picture.key, picture.ctx) : picture.key, picture.ctx);
        }
      }
      if (want?.d) {
        if (g.getAttribute("data-zzrouter-icon") !== want.d || g.getAttribute("data-zzrouter-icon-shape") !== want.s) {
          g.setAttribute("data-zzrouter-icon", want.d);
          g.setAttribute("data-zzrouter-icon-shape", want.s); changed.push(g);
        }
      } else if (g.hasAttribute("data-zzrouter-icon")) {
        g.removeAttribute("data-zzrouter-icon"); g.removeAttribute("data-zzrouter-icon-shape");
        removed = true; changed.push(g);
      }
    }
    if (changed.length) try { window.Groupflow?.refresh?.(!removed, changed); } catch {}
  }

  function pictureSubject(tab, learn = true) {
    if (nativeManaged(tab)) return null;
    const nx = nexusURL(tab);
    if (nx) return nexusGame(tab, learn);
    const channel = channelRecord(tab);
    if (channel) {
      if (learn && !creatorMap().has(scoped(channel.key, contextOf(tab)))) fetchPageName(tab, channel.key, "channel");
      return channel;
    }
    const id = videoId(tab);
    if (!id) return genericCreator(tab, learn);
    const known = creatorMap().get(scoped(id, contextOf(tab)));
    if (!known?.key && learn) fetchCreator(tab, id);
    if (!known?.key) return null;
    if (learn && !creatorMap().has(scoped(known.key, contextOf(tab)))) fetchPageName(tab, known.key, "channel");
    return { ...known, key: subjectKey(known.key, contextOf(tab)) };
  }

  function presentable(tab) {
    return tab?.isConnected && !tab.closing && !tab.closest?.("zen-library, [zen-library-copy]") && !heldElsewhere(tab);
  }
  function nativeManaged(tab) {
    if (tab?.hasAttribute("zen-live-folder-item-id")) return true;
    let group = ["tab-group", "zen-folder"].includes(tab?.tagName) ? tab : tab?.group;
    for (; group; group = parentOf(group)) if (group.isLiveFolder) return true;
    return false;
  }
  function pictureOf(tab, learn) {
    let subject = tab;
    if (!hostOf(tab) && tab.hasAttribute("pending")) {
      const url = tabURL(tab);
      if (/^https?:/i.test(url)) { try { subject = previewTab(url, contextOf(tab), tab); learn = false; } catch {} }
    }
    const enabled = !retired && picturesEnabled(hostOf(subject));
    const record = enabled ? pictureSubject(subject, learn && !tab.zenStaticIcon) : null;
    return { subject, learn, record, key: record && scoped(record.key, contextOf(tab)) };
  }
  function updatePicture(tab, learn = true) {
    if (!presentable(tab)) return;
    const picture = pictureOf(tab, learn), { subject, record, key } = picture;
    learn = picture.learn;
    if (record && learn && !tab.zenStaticIcon) fetchSectionIcon(record.key, record.key, contextOf(tab),
      nexusURL(subject) ? "square" : "round");
    const icon = !tab.zenStaticIcon && key ? iconMap().get(key)?.d : null;
    wantCover(tab);
    const channelTab = !tab.zenStaticIcon && key && !!channelKey(record.key) && (channelBannerMode() & 2);
    if (channelTab && iconMap().get(key)?.d && !iconMap().get(key)?.b) fetchChannelBanner(record.key, contextOf(tab));
    const gameBanner = !tab.zenStaticIcon && key && nexusURLFrom(record.key)?.game === record.key &&
      ((bannerMode() & 2) || (modTabsUseGameBanner() && nexusPageTab(subject)));
    const bannerChanged = paintBanner(tab, coverFor(tab) || (gameBanner || channelTab ? iconMap().get(key)?.b : null));
    updateOpenMenu();
    const old = tab.getAttribute("data-zzrouter-tab-icon");
    if (icon && /^data:image\/(?:webp|png);base64,[A-Za-z0-9+/=]+$/.test(icon)) {
      if (old === icon && !bannerChanged) return;
      tab.setAttribute("data-zzrouter-tab-icon", icon);
      tab.style?.setProperty("--zzrouter-tab-icon", `url("${icon}")`);
    } else {
      if (!old && !bannerChanged) return;
      tab.removeAttribute("data-zzrouter-tab-icon");
      tab.style?.removeProperty("--zzrouter-tab-icon");
    }
    tab.dispatchEvent?.(new CustomEvent("TabAttrModified", { bubbles: true, detail: { changed: ["image"] } }));
  }
  function refreshPictures(learn = true) {
    for (const tab of allTabs()) { captureNexus(tab); updatePicture(tab, learn); }
  }

  function creatorOf(tab, learn = true) {
    if (!bool("media-subgroups", false)) return null;
    if (hostOf(tab) === "music.youtube.com" && !videoId(tab)) return null;
    return pictureSubject(tab, learn);
  }
  function withCreator(tab, parts, learn = true) {
    if (!parts?.length || nexusURL(tab)) return parts;
    const who = creatorOf(tab, learn);
    if (!who?.label || parts.some(p => typeof p === "object" && p.key === who.key) ||
        parts.some(p => typeof p === "string" && p.toLowerCase() === who.label.toLowerCase())) return parts;
    return [...parts, partFor(who, tab)];
  }

  function computeTargetPath(tab, learn = true) {
    const host = hostOf(tab);
    if (!host) return null;
    for (const r of rules()) {
      if (r.domains.some(d => host === d || host.endsWith("." + d))) {
        const parts = r.group.split(SEP()).map(s => s.trim()).filter(Boolean);
        return nexusURL(tab) && parts.length === 1 ? [...parts, ...pathParts(tab, learn)] : parts;
      }
    }
    if (bool("auto-unmatched", true)) {
      const base = baseDomain(host);

      let subParts = [];
      if (bool("auto-subdomains", true)) {
        let sub = host.length > base.length
          ? host.slice(0, host.length - base.length - 1)
          : "";
        sub = sub.replace(/^www$/i, "").replace(/^www\./i, "");
        if (sub) {
          const depth = Math.max(1, num("auto-depth", 1));
          subParts = sub.split(".").reverse().slice(0, depth).map(prettify);
        }
      }

      const all = [domainName(base), ...subParts, ...pathParts(tab, learn)];
      const out = [];
      for (const p of all) {
        if (out.some(x => typeof x === "string" && typeof p === "string" && x.toLowerCase() === p.toLowerCase())) continue;
        out.push(p);
      }
      return out;
    }
    return null;
  }


  let groupsCache = null;
  const bustGroups = () => { groupsCache = null; };

  const live = (g) => g.isConnected && !!g.querySelector("tab");

  function groups() {
    if (groupsCache && groupsCache.every(live)) return groupsCache;
    groupsCache = [...document.querySelectorAll("tab-group:not(zen-library *)")].filter(g =>
      !g.isZenFolder && !nativeManaged(g) && !g.hasAttribute("split-view-group") && live(g));
    return groupsCache;
  }

  const parentOf = (g) => g?.parentElement?.closest("tab-group") ?? null;
  const wsOf = (el) => el?.getAttribute?.("zen-workspace-id") || null;
  function wsOfEl(el) {
    const a = wsOf(el);
    if (a) return a;
    const sec = el?.closest?.("zen-workspace")?.id || null;
    return sec;
  }

  function findChild(name, parent, ws) {
    return groups().find(g =>
      matchesPart(g, name) &&
      parentOf(g) === parent &&
      (parent || !ws || wsOfEl(g) === ws)) ?? null;
  }

  function rootGroupsNamed(name) {
    const want = name.trim().toLowerCase();
    return groups().filter(g =>
      !parentOf(g) && (g.label ?? "").trim().toLowerCase() === want);
  }

  function healWorkspace(tab) {
    if (!tab.group) return;
    const root = ancestorsOf(tab).at(-1);
    const gws = wsOfEl(root);
    if (gws && wsOf(tab) !== gws) {
      tab.setAttribute("zen-workspace-id", gws);
      try { gBrowser.tabContainer._invalidateCachedTabs(); } catch {}
      note(`healed workspace id on "${tab.label}" -> group's workspace`);
    }
  }

  function groupPart(g) {
    const key = g.getAttribute("data-zzrouter-subject");
    return key ? { label: (g.label ?? "").trim(), key, ctx: Number(g.getAttribute("data-zzrouter-context")),
      picture: g.getAttribute("data-zzrouter-picture") || "" } : (g.label ?? "").trim();
  }
  const chainOf = tab => ancestorsOf(tab).reverse().map(groupPart);
  const matchesPart = (g, part) => samePath([groupPart(g)], [part]);

  const samePath = (a, b) =>
    a.length === b.length && a.every((s, i) => typeof b[i] === "object"
      ? typeof s === "object" && s.ctx === b[i].ctx && subjectKey(s.key, s.ctx) === subjectKey(b[i].key, b[i].ctx)
      : partLabel(s).toLowerCase() === partLabel(b[i]).toLowerCase());

  function allTabs() {
    return [...document.querySelectorAll(".tabbrowser-tab:not(zen-library *)")];
  }

  function ancestorsOf(tab) {
    const out = [];
    let g = tab.group ?? null;
    while (g && g.tagName === "tab-group") { out.push(g); g = parentOf(g); }
    return out;
  }

  function ungroupFully(tab) {
    for (let i = 0; i < 12 && tab.group; i++) {
      const g = tab.group;
      try { gBrowser.ungroupTab(tab); } catch (e) { note(`ungroup threw on "${g.label}": ${e}`); return false; }
      if (tab.group === g) { note(`ungroup made no progress on "${g.label}"`); return false; }
    }
    return !tab.group;
  }

  const startsWithPath = (chain, want) =>
    want.length && chain.length >= want.length && samePath(chain.slice(0, want.length), want) &&
    !(chain.slice(want.length).some(p => typeof p === "object" && nexusURLFrom(p.key)?.author) &&
      chain.slice(want.length).every(p => typeof p === "object"));

  function duplicateChannelGroup(tab, want) {
    const group = tab?.group, key = group?.getAttribute("data-zzrouter-subject");
    if (!channelKey(key) || !group.hasAttribute("data-zzrouter-created") ||
        window.Groupflow?.automaticPictureAllowed?.(group) === false ||
        !want?.length || !samePath(chainOf(tab), want) ||
        group.label?.trim().toLowerCase() !== partLabel(want.at(-1))?.toLowerCase()) return null;
    const first = findChild(want.at(-1), parentOf(group), wsOfEl(group));
    return first && first !== group && first.hasAttribute("data-zzrouter-created") &&
      first.label?.trim().toLowerCase() === group.label.trim().toLowerCase() ? first : null;
  }

  function queueChannelDuplicates() {
    if (!bool("enabled", false) || !bool("refile-mismatched", true)) return;
    for (const tab of allTabs()) {
      if (channelKey(tab.group?.getAttribute("data-zzrouter-subject")) &&
          duplicateChannelGroup(tab, targetPath(tab, false))) queueRoute(tab, "channel identity");
    }
  }

  function placedInPath(chain, want, tab) {
    if (startsWithPath(chain, want)) return !duplicateChannelGroup(tab, want);
    let at = 0;
    while (at < chain.length && at < want.length && samePath([chain[at]], [want[at]])) at++;
    return at > 0 && typeof chain[at] === "string" && typeof want[at] === "object";
  }

  const deferredContainers = new WeakSet();
  async function placeInPath(tab, parts) {
    if (!parts?.length) return false;
    const nx = nexusURL(tab);
    if (nx?.author && !nexusGame(tab, false) && tab.group) return false;
    const provenance = nx?.author && savedNexus(tab);
    const gameGroup = provenance?.parent && document.getElementById?.(provenance.parent);
    if (gameGroup && live(gameGroup) && wsOfEl(gameGroup) === provenance.ws &&
        gameGroup.getAttribute("data-zzrouter-subject") === nexusGame(tab, false)?.key &&
        Number(gameGroup.getAttribute("data-zzrouter-context")) === contextOf(tab) &&
        parts.some(p => typeof p === "object" && p.key === gameGroup.getAttribute("data-zzrouter-subject"))) {
      parts = [...chainOf({ group: gameGroup }), ...parts.slice(parts.findIndex(p =>
        typeof p === "object" && p.key === gameGroup.getAttribute("data-zzrouter-subject")) + 1)];
    }
    const cap = num("max-depth", 0);
    if (cap > 0) parts = parts.slice(0, cap);

    const chain = chainOf(tab);
    const filed = placedInPath(chain, parts, tab);

    const dest = resolveDestination(tab, parts);
    const tabWs = wsOf(tab) || window.gZenWorkspaces?.activeWorkspace;
    const relocate = filed && !bool("skip-grouped", true) && dest.explicit && dest.ws && dest.ws !== tabWs;
    const haveCtx = parseInt(tab.getAttribute("usercontextid") || "0", 10);
    if ((!filed || relocate) && !canCreateGroups() && !findChild(parts[0], null, dest.ws || tabWs)) {
      note(`"${parts[0]}" does not exist and group creation is switched off`);
      return false;
    }

    if (bool("follow-containers", true) && dest.ctx != null && dest.ctx !== haveCtx) {
      if (tab.hasAttribute("busy")) {
        deferredContainers.add(tab);
      } else {
        const fresh = await reopenInContainer(tab, dest.ctx, dest.ws);
        if (!fresh) return false;
        deferredContainers.delete(tab);
        if (fresh !== tab) {
          bustGroups();
          return file(fresh, (filed ? chain : parts).map(part => typeof part === "object"
            ? { ...part, ctx: contextOf(fresh) } : part));
        }
      }
    } else deferredContainers.delete(tab);
    if (filed && !relocate) { healWorkspace(tab); return false; }
    if (dest.ws && dest.ws !== tabWs) {
      try {
        window.gZenWorkspaces.moveTabToWorkspace(tab, dest.ws);
        note(`moved "${tab.label}" to ${dest.why}`);
      } catch (e) {
        note(`workspace move failed: ${e}; filing in current workspace instead`);
      }
    }
    return file(tab, filed ? chain : parts);
  }

  function resolveDestination(tab, parts) {
    const nx = nexusURL(tab), provenance = nx?.author && savedNexus(tab);
    if (nx?.author) return { ws: provenance?.ws || wsOf(tab), ctx: contextOf(tab), why: "the originating game" };
    let ws = null, ctx = null, why = "", stay = false, explicit = false;
    try {
      const url = tab.linkedBrowser?.currentURI?.spec;
      const m = window.gZenSpaceRoutingManager;
      if (url && m?.getAllRoutes && m?.isRouteMatching) {
        for (const route of m.getAllRoutes()) {
          if (!m.isRouteMatching(url, route)) continue;
          if (route.openIn === "most-recent-space") { stay = true; break; }
          const w = window.gZenWorkspaces?.getWorkspaceFromId?.(route.openIn);
          if (w) {
            explicit = true;
            ws = w.uuid ?? route.openIn;
            if (typeof w.containerTabId === "number") ctx = w.containerTabId;
            why = "the workspace named by a Zen route";
          }
          break;
        }
      }
    } catch (e) { note(`route lookup failed: ${e}`); }

    const tabWs = wsOf(tab) || window.gZenWorkspaces?.activeWorkspace;
    const roots = rootGroupsNamed(partLabel(parts[0]));
    const root = ws ? roots.find(g => wsOfEl(g) === ws)
      : roots.find(g => wsOfEl(g) === tabWs) ?? (stay ? null : roots[0] ?? null);
    if (!ws && !stay && root && wsOfEl(root) !== tabWs) {
      ws = wsOfEl(root);
      why = `the workspace holding "${parts[0]}"`;
    }
    if (ctx == null && root) ctx = majorityContext(root);

    if (!ws) ws = tabWs;
    if (ctx == null) {
      try {
        const w = window.gZenWorkspaces?.getWorkspaceFromId?.(ws);
        if (typeof w?.containerTabId === "number") ctx = w.containerTabId;
      } catch {}
    }
    return { ws, ctx, why, explicit };
  }

  function majorityContext(group) {
    const counts = new Map();
    for (const t of group.querySelectorAll(".tabbrowser-tab")) {
      if (deferredContainers.has(t)) continue;
      const c = parseInt(t.getAttribute("usercontextid") || "0", 10);
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    let context = null, most = 0;
    for (const [c, count] of counts) {
      if (count > most) { context = c; most = count; }
    }
    return context;
  }

  async function reopenInContainer(tab, wantCtx, targetWs) {
    if (tab.hasAttribute("zzgf-page-tab")) return tab;
    const url = (() => { try { return tab.linkedBrowser?.currentURI?.spec; } catch { return null; } })();
    if (!url || !/^https?:/i.test(url)) return tab;
    if (tab.hasAttribute("busy")) return null;
    try {
      await gBrowser.prepareDiscardBrowser(tab);
      if (retired || window[INSTANCE_KEY] !== instance || !bool("enabled", false) || skip(tab)) return null;
      if (tab.linkedBrowser.currentURI.spec !== url) {
        queueRoute(tab, "navigation changed while routing");
        return null;
      }
      if (tab.hasAttribute("busy")) return null;
      const state = JSON.parse(window.SessionStore.getTabState(tab));
      const entry = state.entries?.[0];
      const hasPost = e => !!e && (!!e.postdata || e.children?.some(hasPost));
      if (state.entries?.length !== 1 || state.formdata || state.storage ||
          hasPost(entry)) {
        note(`kept container for "${tab.label}": page has session state`);
        return tab;
      }
    } catch (e) { note(`container state check failed: ${e}`); return tab; }
    return replaceInContainer(tab, url, wantCtx, targetWs);
  }

  function replaceInContainer(tab, url, wantCtx, targetWs, loadOptions = {}) {
    let fresh;
    const wasSelected = tab.selected;
    try {
      fresh = gBrowser.addTab(url, {
        triggeringPrincipal: tab.linkedBrowser?.contentPrincipal ||
          Services.scriptSecurityManager.createNullPrincipal({}),
        ...loadOptions,
        userContextId: wantCtx,
        inBackground: !wasSelected,
        skipRoute: true,
      });
    } catch (e) { note(`container reopen failed: ${e}`); return tab; }
    if (!fresh) return tab;
    if (passedTabs.has(tab)) passedTabs.add(fresh);
    const provenance = savedNexus(tab);
    if (provenance) saveNexus(fresh, { ...provenance, ctx: wantCtx, ws: targetWs || wsOf(tab) });
    try {
      if (targetWs) window.gZenWorkspaces.moveTabToWorkspace(fresh, targetWs);
    } catch (error) { warnOnce("moving the tab to its workspace", error); }
    try { gBrowser.removeTab(tab); } catch (error) { warnOnce("closing the replaced tab", error); }
    if (tab.isConnected && !tab.closing) {
      try { gBrowser.removeTab(fresh); } catch (error) { warnOnce("closing the unused tab", error); }
      return tab;
    }
    if (wasSelected) gBrowser.selectedTab = fresh;
    note(`reopened "${url.slice(0, 60)}" in container ${wantCtx}`);
    return fresh;
  }

  function levelPages(tab, parts) {
    const host = hostOf(tab), base = host && baseDomain(host);
    const sub = host && host.length > base.length ? host.slice(0, host.length - base.length - 1).replace(/^www(\.|$)/i, "") : "";
    const subs = sub ? sub.split(".").reverse() : [];
    return parts.map((part, i) => {
      if (typeof part === "object") return /^https:\/\/[^/]+/.test(part.key || "") ? part.key : null;
      if (!base || typeof part !== "string") return null;
      if (i === 0 && part.toLowerCase() === domainName(base).toLowerCase()) return frontPage(base);
      const at = subs.findIndex(s => prettify(s).toLowerCase() === part.toLowerCase());
      return at >= 0 ? `https://${subs.slice(0, at + 1).reverse().join(".")}.${base}/` : null;
    });
  }
  const searchHomes = new Map([["brave.com", "search.brave.com"], ["yahoo.com", "search.yahoo.com"], ["aol.com", "search.aol.com"]]);
  async function learnSearchHomes() {
    try {
      let search = Services.search;
      if (!search) search = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService;
      for (const engine of await search.getVisibleEngines()) {
        const host = new URL(engine.searchForm).hostname.toLowerCase().replace(/^www\./, ""), base = baseDomain(host);
        if (base && host !== base) searchHomes.set(base, host);
      }
    } catch (e) { note(`search engines unavailable: ${e}`); }
    if (!retired) backfillSoon();
  }
  const frontPage = base => `https://${searchHomes.get(base) || base}/`;
  function backfillPages() {
    if (retired) return;
    const hosts = new Map();
    for (const tab of allTabs()) {
      const url = tabURL(tab);
      const host = URL.canParse(url) ? new URL(url).hostname.toLowerCase() : null;
      if (!host) continue;
      for (const g of ancestorsOf(tab)) { if (!hosts.has(g)) hosts.set(g, new Set()); hosts.get(g).add(host); }
    }
    let changed = false;
    for (const g of groups()) {
      if (g.hasAttribute("data-zzrouter-page")) {
        const was = /^https:\/\/([^/]+)\/$/.exec(g.getAttribute("data-zzrouter-page"))?.[1];
        if (was && !parentOf(g) && searchHomes.has(was)) { g.setAttribute("data-zzrouter-page", frontPage(was)); changed = true; }
        continue;
      }
      const subject = g.getAttribute("data-zzrouter-subject");
      let page = /^https:\/\/[^/]+/.test(subject || "") ? subject : null;
      const label = (g.label || "").trim().toLowerCase();
      if (!page && label) for (const host of hosts.get(g) || []) {
        const base = baseDomain(host);
        if (!parentOf(g) && domainName(base).toLowerCase() === label) { page = frontPage(base); break; }
        const sub = host.length > base.length ? host.slice(0, host.length - base.length - 1).replace(/^www(\.|$)/i, "") : "";
        const subs = sub ? sub.split(".").reverse() : [];
        const at = subs.findIndex(x => prettify(x).toLowerCase() === label);
        if (at >= 0 && parentOf(g)) { page = `https://${subs.slice(0, at + 1).reverse().join(".")}.${base}/`; break; }
      }
      if (page) { g.setAttribute("data-zzrouter-page", page); changed = true; }
    }
    if (changed) window.dispatchEvent(new CustomEvent("ZzRouterPagesChanged"));
  }
  let backfillTimer = null;
  const backfillSoon = () => { if (!retired && backfillTimer === null) backfillTimer = setTimeout(() => { backfillTimer = null; backfillPages(); }, 400); };
  const canCreateGroups = () => bool("create-groups", true);

  function file(tab, parts) {
    if (nativeManaged(tab)) return false;
    const ws = wsOf(tab) || window.gZenWorkspaces?.activeWorkspace || null;

    let parent = null, depth = 0;
    const levels = [];
    for (const name of parts) {
      const g = findChild(name, parent, parent ? null : ws);
      if (!g) break;
      parent = g; depth++; levels.push(g);
    }

    if (parent) {
      if (tab.group !== parent) {
        try { parent.addTabs([tab]); }
        catch (e) { note(`addTabs failed on "${parent.label}": ${e}`); return false; }
        if (tab.group !== parent) { note(`addTabs did not move "${tab.label}" into "${parent.label}"`); return false; }
      }
    } else if (tab.group && !ungroupFully(tab)) {
      return false;
    }

    for (const name of parts.slice(depth)) {
      if (!canCreateGroups()) { note(`"${name}" does not exist and group creation is switched off`); return depth > 0; }
      let g;
      try { g = gBrowser.addTabGroup([tab], { label: partLabel(name), insertBefore: tab, isUserTriggered: true }); }
      catch (e) { note(`addTabGroup("${name}") threw: ${e}`); return depth > 0; }
      if (!g) { note(`addTabGroup("${name}") returned nothing`); return depth > 0; }
      g.setAttribute("data-zzrouter-created", Date.now());
      if (typeof name === "object") {
        g.setAttribute("data-zzrouter-subject", name.key);
        g.setAttribute("data-zzrouter-context", name.ctx);
        g.setAttribute("data-zzrouter-picture", name.picture || "");
      }
      if (!parent && ws && !wsOf(g)) g.setAttribute("zen-workspace-id", ws);
      if (parent && parentOf(g) !== parent) note(`"${name}" did not nest under "${parent.label}" on this build`);
      bustGroups();
      note(`created group "${name}"${parent ? ` under "${parent.label}"` : ""}`);
      parent = g; depth++; levels.push(g);
    }
    let paged = false;
    levelPages(tab, parts).forEach((page, i) => {
      if (page && levels[i] && !levels[i].hasAttribute("data-zzrouter-page")) { levels[i].setAttribute("data-zzrouter-page", page); paged = true; }
    });
    if (paged) window.dispatchEvent(new CustomEvent("ZzRouterPagesChanged"));
    captureNexus(tab);
    stampIcons(false, ancestorsOf(tab));
    return true;
  }


  function orderCmp(mode) {
    return (a, b) => {
      if (mode === 1) {
        const ca = +(a.getAttribute("data-zzrouter-created") || 0);
        const cb = +(b.getAttribute("data-zzrouter-created") || 0);
        if (ca !== cb) return ca - cb;
      }
      return (a.label || "").localeCompare(b.label || "", undefined, { sensitivity: "base" });
    };
  }

  const domOrder = (els) => els.slice().sort((a, b) =>
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);

  function mvEl(el, fn) {
    try { gBrowser.zenHandleTabMove(el, fn); }
    catch (e) { note(`order move failed on "${el.label ?? el.className}": ${e}`); }
  }

  const sameOrder = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  function reorderBlock(parentNode, els, sorted) {
    if (els.length < 2 || els.some(g => g.hasAttribute("data-zzrouter-locked") || g.tabs?.some(placementLocked))) return;
    const current = domOrder(els);
    if (sameOrder(current, sorted)) return;
    const members = new Set(els);
    let cursor = current[0];
    for (const el of sorted) {
      while (cursor && !members.has(cursor)) cursor = cursor.nextSibling;
      if (el === cursor) cursor = cursor.nextSibling;
      else mvEl(el, () => parentNode.insertBefore(el, cursor));
    }
  }

  function applyOrder() {
    const mode = num("sort-mode", 0);
    const tabsFirst = bool("tabs-first", true);
    if (mode === 2 && !tabsFirst) return;
    const cmp = orderCmp(mode);
    const all = groups().filter(g => !g.pinned);

    if (mode !== 2) {
      const byParent = new Map();
      for (const g of all) {
        if (parentOf(g)) continue;
        const p = g.parentElement;
        if (!p) continue;
        if (!byParent.has(p)) byParent.set(p, []);
        byParent.get(p).push(g);
      }
      for (const [p, gs] of byParent) reorderBlock(p, gs, gs.slice().sort(cmp));
    }

    for (const g of all) {
      if (g.hasAttribute("data-zzrouter-locked") || g.tabs?.some(placementLocked)) continue;
      const c = g.groupContainer ?? g.querySelector(".tab-group-container");
      if (!c) continue;
      const subs = [...c.children].filter(el => el.tagName === "tab-group" && live(el));
      if (!subs.length) continue;
      const sorted = mode === 2 ? subs : subs.slice().sort(cmp);
      if (tabsFirst) {
        const tail = [...c.children].slice(-subs.length);
        if (!sameOrder(tail, sorted) && !subs.some(g => g.hasAttribute("data-zzrouter-locked") || g.tabs?.some(placementLocked))) {
          let next = null;
          for (const sg of sorted.slice().reverse()) {
            if (sg.nextSibling !== next) mvEl(sg, () => c.insertBefore(sg, next));
            next = sg;
          }
        }
      } else {
        reorderBlock(c, subs, sorted);
      }
    }
  }

  const swiping = () => !!document.getElementById?.("tabbrowser-arrowscrollbox")?.hasAttribute("swipe-gesture");
  const sliding = () => !!document.getElementById?.("navigator-toolbox")?.hasAttribute("animating-background") || swiping();
  let orderTimer = null;
  const startupTimers = [];
  const MAX_ORDER_DEFER_MS = 10000;
  let orderDeferredSince = 0;
  function scheduleOrder() {
    clearTimeout(orderTimer);
    orderTimer = setTimeout(() => {
      if (sliding()) {
        if (!orderDeferredSince) orderDeferredSince = Date.now();
        if (Date.now() - orderDeferredSince < MAX_ORDER_DEFER_MS) {
          scheduleOrder();
          return;
        }
        note("animation marker stuck; ordering anyway");
      }
      orderDeferredSince = 0;
      try { applyOrder(); } catch (e) { note(`applyOrder: ${e}`); }
      try { stampIcons(true); } catch (e) { note(`stampIcons: ${e}`); }
    }, num("order-delay-ms", 150));
  }

  function heldElsewhere(tab) {
    if (!tab.id || tab._zenContentsVisible) return false;
    try {
      if (window.gZenWorkspaces?.privateWindowOrDisabled) return false;
      if (!Services.prefs.getBoolPref("zen.window-sync.enabled", true)) return false;
      if (Services.prefs.getBoolPref("zen.window-sync.sync-only-pinned-tabs", true) && !tab.pinned) return false;
      const e = Services.wm.getEnumerator("navigator:browser");
      while (e.hasMoreElements()) {
        const w = e.getNext();
        if (w === window || w.closed) continue;
        if (w.document?.getElementById(tab.id)?._zenContentsVisible) return true;
      }
    } catch {}
    return false;
  }

  const LOCK = "zzrouterLocked";
  function placementLocked(tab) {
    try { if (window.SessionStore.getCustomTabValue(tab, LOCK) === "true") return true; } catch {}
    for (let g = tab?.group; g; g = g.parentElement?.closest("tab-group, zen-folder"))
      if (g.hasAttribute("data-zzrouter-locked")) return true;
    return false;
  }
  function setPlacementLock(scope, locked) {
    if (retired || !scope?.isConnected || scope.closest?.("zen-library, [zen-library-copy]")) return;
    if (scope.matches?.("tab-group, zen-folder")) {
      scope.toggleAttribute("data-zzrouter-locked", locked);
      scope.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
    } else {
      if (locked) window.SessionStore.setCustomTabValue(scope, LOCK, "true");
      else window.SessionStore.deleteCustomTabValue(scope, LOCK);
    }
    if (!locked) for (const tab of scope.matches?.("tab-group, zen-folder") ? scope.tabs : [scope]) queueRoute(tab, "resume routing");
  }

  function skip(tab, precomputedParts) {
    if (!tab || !tab.isConnected || tab.closing) return "gone";
    if (nativeManaged(tab)) return "live folder";
    if (placementLocked(tab)) return "placement locked";
    if (heldElsewhere(tab)) return "held by another window";
    if (tab.hasAttribute("zen-glance-tab")) return "glance";
    if (tab.hasAttribute("zen-empty-tab")) return "empty tab";
    if (tab.hasAttribute("split-view") ||
        tab.group?.hasAttribute("split-view-group")) return "split view";
    if (bool("skip-essentials", true) && tab.getAttribute("zen-essential") === "true") return "essential";
    if (bool("skip-pinned", true) && tab.pinned) return "pinned";
    if (bool("skip-grouped", true) && tab.group) {
      if (deferredContainers.has(tab) && !tab.hasAttribute("busy")) return null;
      if (bool("refile-mismatched", true)) {
        const want = precomputedParts !== undefined ? precomputedParts : targetPath(tab);
        const have = chainOf(tab);
        if (want?.length && have.length) {
          if (!placedInPath(have, want, tab)) return null;
          const ctx = bool("follow-containers", true) ? resolveDestination(tab, want).ctx : null;
          if (ctx != null && ctx !== parseInt(tab.getAttribute("usercontextid") || "0", 10)) return null;
        }
      }
      return "already in a group";
    }
    return null;
  }

  const TOAST = "zzrouter-toast";
  function toast(text, undo = null) {
    const manager = window.gZenUIManager;
    if (!manager?.showToast) return;
    const button = undo && { id: "zzrouter-undo", command: () => { manager.hideToast(TOAST); undo(); } };
    manager.showToast(TOAST, { timeout: undo ? 6000 : 2000, button });
    const box = [...(document.getElementById("zen-toast-container")?.children || [])].find(n => n._messageId === TOAST);
    const label = box?.querySelector("label");
    if (!label) return;
    label.removeAttribute("data-l10n-id");
    label.textContent = text;
    box.querySelector("toolbarbutton")?.setAttribute("label", "Undo");
  }

  let filedMoves = [], filedTimer = null;
  function offerUndo(tab, before) {
    if (!bool("undo-toast", true) || tab.closing || !tab.isConnected || tab.group === before.group) return;
    filedMoves.push({ tab, ...before });
    clearTimeout(filedTimer);
    filedTimer = setTimeout(() => {
      const moves = filedMoves.filter(m => m.tab.isConnected && !m.tab.closing);
      filedMoves = [];
      if (retired || !moves.length) return;
      const where = moves.length === 1 ? folderPath(moves[0].tab.group).join(SEP()) : "";
      toast(where ? `Filed in ${where}` : `Filed ${moves.length} tabs`, () => undoFiling(moves));
    }, 250);
  }
  function undoFiling(moves) {
    for (const { tab, group, index, workspace } of [...moves].reverse()) {
      if (retired || !tab.isConnected || tab.closing) continue;
      try {
        window.SessionStore.setCustomTabValue(tab, LOCK, "true");
        if (group?.isConnected) group.addTabs([tab]);
        else if (ungroupFully(tab)) gBrowser.moveTabTo(tab, { tabIndex: Math.min(index, gBrowser.tabs.length - 1) });
        if (workspace && wsOf(tab) !== workspace) window.gZenWorkspaces.moveTabToWorkspace(tab, workspace);
      } catch (e) { note(`undo failed on ${tab.label}: ${e}`); }
    }
  }

  const routing = new WeakSet();
  const reroute = new WeakMap();
  async function route(tab, why) {
    if (retired || !presentable(tab)) return;
    captureNexus(tab);
    updatePicture(tab);
    stampIcons(false, ancestorsOf(tab));
    if (!bool("enabled", false)) return;
    if (routing.has(tab)) { reroute.set(tab, why); return; }
    const s = skip(tab);
    if (s) {
      if (s === "already in a group") {
        healWorkspace(tab);
      }
      note(`skip ${tab.label}: ${s}`); return;
    }
    const parts = targetPath(tab);
    if (!parts?.length) { note(`no rule for ${hostOf(tab) ?? tab.label}`); return; }
    const host = hostOf(tab);
    routing.add(tab);
    try {
      const before = { group: tab.group ?? null, index: tab._tPos, workspace: wsOf(tab) };
      if (await placeInPath(tab, parts)) {
        offerUndo(tab, before);
        note(`${why}: ${host} -> ${parts.map(partLabel).join(SEP())}`);
        scheduleOrder();
      }
    } catch (e) {
      note(`failed routing ${tab.label}: ${e}`);
    } finally {
      routing.delete(tab);
      const again = reroute.get(tab);
      reroute.delete(tab);
      if (again) queueRoute(tab, again);
    }
  }

  const LINKS_VERSION = "1.51.1", OPEN_PAGES = "zzrouter:open-pages", PAGE_TABS = "zzrouter:page-tabs";
  const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi)$/i;
  const YOUTUBE_NOISE = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi|t|start|feature|pp)$/i;
  const pageKeys = new Map();
  function pageKey(url) {
    if (typeof url !== "string") return pageKeyOf(url);
    let key = pageKeys.get(url);
    if (key === undefined) {
      if (pageKeys.size >= 4000) pageKeys.clear();
      pageKeys.set(url, key = pageKeyOf(url));
    }
    return key;
  }
  function pageKeyOf(url) {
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
  const switchOn = () => bool("switch-to-open", true);
  const lazyURLs = new WeakMap();
  function tabURL(tab) {
    let url = "";
    try { url = tab.linkedBrowser?.currentURI?.spec || ""; } catch {}
    if ((!url || url === "about:blank") && (tab.hasAttribute?.("pending") ||
        (tab.ownerDocument?.defaultView || window).SessionStore?.isTabRestoring?.(tab))) {
      let saved = lazyURLs.get(tab);
      if (saved === undefined) {
        try {
          const state = JSON.parse((tab.ownerDocument?.defaultView || window).SessionStore.getTabState(tab));
          saved = state.entries?.[(state.index || state.entries.length) - 1]?.url || "";
        } catch { saved = ""; }
        if (saved) lazyURLs.set(tab, saved);
      }
      url = saved || url;
    }
    return url;
  }
  const forgetLazy = event => lazyURLs.delete(event.target);
  const forgetURL = tab => { lazyURLs.delete(tab); };
  const eligibleTab = tab => tab && !tab.closing && tab.linkedBrowser && !tab.hasAttribute("zen-glance-tab") &&
    !tab.hasAttribute("zen-empty-tab");
  const windowTabs = w => w.gZenWorkspaces?.allStoredTabs ?? w.gBrowser.tabs;
  function littleWindow(w) { try { return !!w?.document?.documentElement?.hasAttribute("zen-little-window"); } catch { return false; } }
  const privateWindows = new WeakMap();
  function isPrivateWin(w) {
    if (!w || typeof w !== "object") return privateWindow;
    if (!privateWindows.has(w)) {
      let value = false;
      try { value = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(w); } catch {}
      privateWindows.set(w, value);
    }
    return privateWindows.get(w);
  }
  function* sameKindWindows(both = false) {
    yield window;
    for (const w of Services.wm.getEnumerator("navigator:browser"))
      if (w !== window && !w.closed && w.gBrowser && !littleWindow(w) && (both || isPrivateWin(w) === privateWindow)) yield w;
  }
  function* allWindowTabs(both = false) {
    for (const w of sameKindWindows(both)) yield* windowTabs(w);
  }
  const kindOf = w => isPrivateWin(w) ? "p" : "";
  const firstKeys = new WeakMap();
  function keyOf(tab) {
    const url = tabURL(tab);
    if (url && url !== "about:blank") return pageKey(url);
    return firstKeys.get(tab) ?? null;
  }
  const unloaded = t => t.hasAttribute("pending") || (t.linkedBrowser?.currentURI?.spec || "about:blank") === "about:blank";
  function liveTwin(tab) {
    if (!tab?.id || !unloaded(tab)) return tab;
    const home = tab.ownerDocument?.defaultView;
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      if (w === home || w.closed || !w.gBrowser || littleWindow(w) || isPrivateWin(w) !== isPrivateWin(home)) continue;
      for (const t of windowTabs(w)) if (t.id === tab.id && !t.closing && !unloaded(t)) return t;
    }
    return tab;
  }
  function openTabFor(ctx, key, except = null, accept = null) {
    let fallback = null;
    for (const tab of allWindowTabs()) {
      if (tab === except || !eligibleTab(tab) || (ctx !== null && contextOf(tab) !== ctx) || (accept && !accept(tab))) continue;
      if (keyOf(tab) !== key) continue;
      const live = liveTwin(tab);
      if (live !== tab && (live === except || keyOf(live) !== key)) continue;
      if (!unloaded(live)) return live;
      fallback ??= live;
    }
    return fallback;
  }
  const FOLDERS = "tab-group:not([split-view-group]), zen-folder";
  const folderTabs = group => group.tabs?.filter?.(t => !t.closing && !t.hasAttribute("zen-empty-tab")) || [];
  function* folderPages(both = false) {
    for (const w of sameKindWindows(both)) {
      if (w.closed || !w.Groupflow?.folderPage) continue;
      for (const group of w.document.querySelectorAll(FOLDERS)) {
        if (group.closest("zen-library, [zen-library-copy]")) continue;
        let page = null;
        try { page = w.Groupflow.folderPage(group); } catch {}
        const key = page && pageKey(page);
        if (!key) continue;
        const tabs = folderTabs(group);
        const first = tabs.find(t => t.getAttribute("zzgf-page-of") !== group.id) || tabs[0];
        yield { win: w, group, page, key, ctx: first ? contextOf(first) : 0 };
      }
    }
  }
  function folderFor(ctx, key) {
    for (const f of folderPages()) if ((ctx === null || f.ctx === ctx) && f.key === key) return f;
    return null;
  }
  function openTargetFor(ctx, key, except = null) {
    for (const where of [ctx, null]) {
      const folder = folderFor(where, key);
      if (folder && except?.getAttribute?.("zzgf-page-of") !== folder.group.id) return { folder };
      const tab = openTabFor(where, key, except);
      if (tab) return { tab };
    }
    return null;
  }
  function cameFrom(target, from) {
    const tab = target?.tab;
    if (!tab || !from || tab === from || from.closing || tab.ownerDocument !== from.ownerDocument) return;
    try { tab.dispatchEvent(new CustomEvent("ZzRouterSwitchedTo", { bubbles: true, detail: { from } })); } catch {}
  }
  function goTo(target, requestedKey) {
    if (target.tab) return switchTo(target.tab, requestedKey);
    const { win, group, page, key, ctx } = target.folder;
    const tabs = folderTabs(group), own = tabs.find(t => t.getAttribute("zzgf-page-of") === group.id);
    const stray = own && contextOf(own) !== ctx && !tabs.some(t => t !== own && contextOf(t) === contextOf(own));
    if (own && !stray) {
      const tab = liveTwin(own);
      const selected = switchTo(tab);
      if (!tab.hasAttribute("pending") && pageKey(tab.linkedBrowser?.currentURI?.spec || "") !== key) {
        try { tab.linkedBrowser.fixupAndLoadURIString(page, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); }
        catch (e) { note(`folder page load failed: ${e}`); return false; }
      }
      return selected;
    }
    if (win.Groupflow?.ensureFolderPage) {
      const tab = win.Groupflow.ensureFolderPage(group);
      return tab ? switchTo(liveTwin(tab)) : false;
    }
    if (win.Groupflow?.openFolderPage?.(group)) {
      const opened = folderTabs(group).find(t => t.getAttribute("zzgf-page-of") === group.id);
      if (opened && opened !== own) return switchTo(liveTwin(opened));
      const selected = win.gBrowser?.selectedTab;
      return !!selected && pageKey(tabURL(selected)) === key;
    }
    const opened = (win.TabRouter?.openPage || openPage)(page, group, ctx);
    return opened ? switchTo(opened) : false;
  }
  function switchTo(tab, requestedKey) {
    const win = tab.ownerDocument?.defaultView || window, here = Services.focus.activeWindow;
    if (tab.closing || tab.isConnected === false || win.closed) return false;
    if (win !== here) {
      if (win.windowState === win.STATE_MINIMIZED && win.restore) win.restore();
      win.focus();
    }
    const switching = win.gZenWorkspaces?.switchTabIfNeeded ? win.gZenWorkspaces.switchTabIfNeeded(tab)
      : (win.gBrowser.selectedTab = tab);
    if (here && win !== here) {
      win.TabRouter?.markArrival?.(tab, switching);
      here.TabRouter?.markDeparture?.();
    }
    const selected = () => !win.closed && !tab.closing && tab.isConnected !== false && win.gBrowser.selectedTab === tab &&
      (win === window || Services.focus.activeWindow === win) &&
      (!requestedKey || keyOf(tab) === requestedKey);
    if (selected()) return true;
    return Promise.resolve(switching).then(() => {
      if (win === window || win.closed || Services.focus.activeWindow === win || !win.addEventListener) return selected();
      return new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          win.removeEventListener("activate", finish);
          win.removeEventListener("unload", finish);
          resolve(selected());
        };
        const timer = setTimeout(finish, 500);
        win.addEventListener("activate", finish);
        win.addEventListener("unload", finish);
      });
    }, () => false);
  }
  const tabSwitched = () => new Promise(resolve => {
    if (!gBrowser?._switcher) { resolve(); return; }
    const done = () => { clearTimeout(timer); gBrowser.removeEventListener("TabSwitchDone", done); resolve(); };
    const timer = setTimeout(done, 1500);
    gBrowser.addEventListener("TabSwitchDone", done);
  });
  const ZEN_LOADING = "var(--zen-loading-progress-bar-color, color-mix(in srgb, var(--zen-primary-color), " +
    "light-dark(rgba(0, 0, 0, 0.5), rgba(255, 255, 255, 0.5)) 70%))";
  function loadingColours(near) {
    const root = document.documentElement, set = name => !!getComputedStyle(root).getPropertyValue(name).trim();
    const read = (value, host = root) => {
      const probe = host.appendChild(document.createElementNS("http://www.w3.org/1999/xhtml", "div"));
      probe.style.color = value;
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    };
    if (set("--blended-addressbar-dynamic-loadbar-color")) {
      const main = read("var(--blended-addressbar-dynamic-loadbar-color)");
      return [main, read(`color-mix(in srgb, ${main} 25%, white)`)];
    }
    if (set("--mod-detaloadingbar-primarycolor-final")) {
      const main = read("var(--mod-detaloadingbar-primarycolor-final)");
      return [main, read(`var(--mod-detaloadingbar-secondarycolor-final, ${main})`)];
    }
    const c = read(ZEN_LOADING, document.getElementById("zen-loading-progress-bar") || near || root);
    return [c, c];
  }
  const arrivals = new Set();
  const arriving = new WeakMap();
  function markArrival(tab, switching) {
    arriving.set(tab, performance.now());
    Promise.resolve(switching).catch(() => {}).then(tabSwitched).then(() => new Promise(r => setTimeout(r, 120)))
      .then(() => requestAnimationFrame(() => drawGleams(tab, "in")));
  }
  let following = null;
  function followLoad(tab) {
    const handle = tab.hasAttribute("busy") && drawGleams(tab, "follow");
    if (!handle) { if (!tab.hasAttribute("busy")) drawGleams(tab, "in"); return; }
    const { STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener, browser = tab.linkedBrowser;
    let progress = 0.08, ended = false;
    const end = finished => {
      if (ended) return;
      ended = true;
      clearInterval(creep); clearTimeout(limit);
      try { gBrowser.removeTabsProgressListener(listener); } catch {}
      if (following?.end === end) following = null;
      if (finished) { handle.progress(1); handle.finish(); } else handle.cancel();
    };
    const listener = {
      onStateChange(b, webProgress, request, flags) {
        if (b === browser && webProgress.isTopLevel && flags & STATE_IS_WINDOW && flags & STATE_STOP) end(true);
      },
      onProgressChange(b, webProgress, request, curSelf, maxSelf, curTotal, maxTotal) {
        if (b === browser && maxTotal > 0) handle.progress(progress = Math.max(progress, Math.min(0.95, curTotal / maxTotal)));
      },
    };
    const creep = setInterval(() => handle.progress(progress += Math.max(0, 0.9 - progress) * 0.08), 250);
    const limit = setTimeout(() => end(true), 30000);
    gBrowser.addTabsProgressListener(listener);
    handle.progress(progress);
    following = { end };
  }
  function tabSwitchCue(event) {
    const tab = event.target, mode = num("tab-switch-cue", 1);
    if (!mode || retired || !tab?.linkedBrowser) return;
    setTimeout(() => {
      if (performance.now() - (arriving.get(tab) ?? -1e9) < 500 || gBrowser.selectedTab !== tab) return;
      following?.end(false);
      for (const line of arrivals) line.remove();
      arrivals.clear();
      const play = () => requestAnimationFrame(() => {
        if (gBrowser.selectedTab !== tab) return;
        if (mode === 4) { followLoad(tab); return; }
        drawGleams(tab, mode === 1 ? "in" : "out");
        if (mode === 3) setTimeout(() => { if (gBrowser.selectedTab === tab) drawGleams(tab, "in"); }, 600);
      });
      if (stillShowingOther(tab)) shownSoon(tab).then(play); else play();
    }, 0);
  }
  const stillShowingOther = tab => { try { const v = gBrowser._switcher?.visibleTab; return !!v && v !== tab; } catch { return false; } };
  const shownSoon = tab => new Promise(resolve => {
    const until = performance.now() + 1500;
    const check = () => (!stillShowingOther(tab) || performance.now() > until || gBrowser.selectedTab !== tab) ? resolve() : requestAnimationFrame(check);
    requestAnimationFrame(check);
  });
  function markDeparture() {
    const tab = gBrowser.selectedTab;
    if (tab) requestAnimationFrame(() => drawGleams(tab, "out"));
  }
  function drawGleams(tab, kind) {
    const root = document.documentElement, out = kind === "out", follow = kind === "follow";
    if (retired || !root || tab.closing || !tab.isConnected) return null;
    const [light, head] = loadingColours(tab.linkedBrowser?.closest(".browserSidebarContainer"));
    const brief = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const div = () => document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    const gleams = (el, holder, thickness, gap = 0) => {
      const r = el?.getBoundingClientRect(), h = holder?.getBoundingClientRect();
      if (!r?.width || !r.height || !h || getComputedStyle(holder).position === "static") return;
      const style = getComputedStyle(el), room = gap ? Math.max(gap, 10) : 6;
      const inset = Math.min(r.width / 4, Math.max(parseFloat(style.borderBottomLeftRadius) || 0, parseFloat(style.borderBottomRightRadius) || 0));
      const width = r.width - 2 * inset, mid = width / 2, length = Math.round(Math.min(160, Math.max(28, width * 0.22)));
      const lead = 24;
      const line = div();
      line.setAttribute("aria-hidden", "true");
      Object.assign(line.style, { position: "absolute", left: `${r.left - h.left - holder.clientLeft + inset}px`,
        top: `${r.bottom - h.top - holder.clientTop + (gap ? (gap - room) / 2 : -room)}px`, width: `${width}px`, height: `${room}px`,
        overflow: "clip", pointerEvents: "none", zIndex: "1" });
      const glow = gap ? `0 0 5px color-mix(in srgb, ${light} 50%, transparent)` : "";
      const pill = props => Object.assign(line.appendChild(div()).style, { position: "absolute",
        bottom: `${gap ? (room - thickness) / 2 : 1}px`, height: `${thickness}px`, borderRadius: `${thickness}px`, boxShadow: glow, ...props });
      const merged = Math.round(length * 1.4);
      pill({ left: `${mid - merged / 2}px`, width: `${merged}px`, opacity: brief ? "1" : "0",
        background: `linear-gradient(to right, transparent, ${light} 25%, ${head}, ${light} 75%, transparent)` });
      const splash = line.lastChild;
      const runners = [];
      if (!brief) {
        for (const [side, sign] of [["left", 1], ["right", -1]]) {
          pill({ [side]: `${-length - lead}px`, width: `${length}px`, transformOrigin: side === "left" ? "right" : "left",
            background: `linear-gradient(to ${side === "left" ? "right" : "left"}, transparent, ${light} 60%, ${head})` });
          const travel = sign * (mid + thickness + lead), end = `translateX(${travel}px)`;
          runners.push({ el: line.lastChild, travel });
          if (follow) {
            Object.assign(line.lastChild.style, { transform: "translateX(0)", transition: "transform .3s ease-out" });
            continue;
          }
          line.lastChild.animate(out ? [
            { transform: `${end} scaleX(.6)`, opacity: 0 },
            { transform: `${end} scaleX(.6)`, opacity: 0, offset: 0.24 },
            { transform: `${end} scaleX(1.1)`, opacity: 1, offset: 0.32, easing: "cubic-bezier(.25, .6, .4, 1)" },
            { transform: "translateX(0) scaleX(.55)", opacity: 1, offset: 0.88, easing: "ease-in" },
            { transform: "translateX(0) scaleX(.55)", opacity: 0 }] : [
            { transform: "translateX(0) scaleX(.55)", opacity: 1, easing: "cubic-bezier(.4, .05, .75, .4)" },
            { transform: `${end} scaleX(1.1)`, opacity: 1, offset: 0.5, easing: "ease-out" },
            { transform: `${end} scaleX(.6)`, opacity: 0, offset: 0.62 },
            { transform: `${end} scaleX(.6)`, opacity: 0 }], { duration: 1000, easing: "linear" });
        }
      }
      holder.appendChild(line);
      arrivals.add(line);
      const done = () => { arrivals.delete(line); line.remove(); };
      if (follow && !brief) {
        const merge = [{ opacity: 0, transform: "scaleX(.3)", easing: "cubic-bezier(.2, .8, .3, 1)" },
          { opacity: 1, transform: "scaleX(1)", offset: 0.27 }, { opacity: 1, transform: "scaleX(1)", offset: 0.54, easing: "ease-in-out" },
          { opacity: 0, transform: "scaleX(1.08)" }];
        return {
          progress(p) {
            const share = Math.min(1, Math.max(0, (p - 0.08) / 0.87));
            for (const { el, travel } of runners) el.style.transform = `translateX(${travel * share}px)`;
          },
          finish() {
            for (const { el, travel } of runners) el.style.transform = `translateX(${travel}px)`;
            setTimeout(() => {
              for (const { el } of runners) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
              splash.animate(merge, { duration: 520, easing: "linear" }).finished.then(done, done);
            }, 280);
          },
          cancel: done,
        };
      }
      const under = `translateY(${(room + thickness) / 2}px)`;
      splash.animate(brief ? [{ opacity: 1 }, { opacity: 1, offset: 0.7, easing: "ease-in-out" }, { opacity: 0 }]
        : out ? [{ opacity: 0, transform: `${under} scaleX(.4)`, easing: "cubic-bezier(.2, .8, .3, 1)" },
          { opacity: 1, transform: "translateY(0) scaleX(1)", offset: 0.18 }, { opacity: 1, transform: "translateY(0) scaleX(1)", offset: 0.24, easing: "ease-in" },
          { opacity: 0, transform: "translateY(0) scaleX(.3)", offset: 0.36 }, { opacity: 0, transform: "translateY(0) scaleX(.3)" }]
        : [{ opacity: 0, transform: "scaleX(.3)" }, { opacity: 0, transform: "scaleX(.3)", offset: 0.48, easing: "cubic-bezier(.2, .8, .3, 1)" },
          { opacity: 1, transform: "scaleX(1)", offset: 0.62 }, { opacity: 1, transform: "scaleX(1)", offset: 0.75, easing: "ease-in-out" },
          { opacity: 0, transform: "scaleX(1.08)" }], { duration: brief ? 700 : 1000, easing: "linear" }).finished.then(done, done);
    };
    const tabbox = document.getElementById("tabbrowser-tabbox");
    const container = tab.linkedBrowser?.closest(".browserSidebarContainer");
    const page = container || document.getElementById("tabbrowser-tabpanels");
    const below = innerHeight - (page?.getBoundingClientRect().bottom ?? innerHeight);
    return below >= 4 && tabbox ? gleams(page, tabbox, 4, Math.min(below, 16)) : gleams(page, container || tabbox, 3);
  }
  let publishTimer = null;
  function publishOpen() {
    publishTimer = null;
    if (retired) return;
    const open = new Set(), pageTabs = new Set();
    const switchingEnabled = switchOn();
    for (const tab of allWindowTabs(true)) {
      if (!eligibleTab(tab)) continue;
      if (tab.hasAttribute("zzgf-page-tab") && tab.linkedBrowser?.browserId) pageTabs.add(tab.linkedBrowser.browserId);
      if (!switchingEnabled) continue;
      const key = pageKey(tabURL(tab)), kind = kindOf(tab.ownerDocument.defaultView);
      if (key) open.add(`${kind}${contextOf(tab)}|${key}`).add(`${kind}*|${key}`);
    }
    if (switchingEnabled) for (const f of folderPages(true)) {
      const kind = kindOf(f.win);
      open.add(`${kind}${f.ctx}|${f.key}`).add(`${kind}*|${f.key}`);
    }
    const signature = [...open].sort().join("\n") + "\n\n" + [...pageTabs].sort().join(",");
    const owner = lookupOwner();
    if (signature === owner.published) return;
    owner.published = signature;
    try {
      Services.ppmm.sharedData.set(OPEN_PAGES, open);
      Services.ppmm.sharedData.set(PAGE_TABS, pageTabs);
      Services.ppmm.sharedData.flush();
    } catch {}
  }
  function publishSoon(event) {
    if (retired) return;
    if (event?.type === "GroupflowPageTabs") {
      clearTimeout(publishTimer);
      publishTimer = setTimeout(publishOpen, 0);
    } else if (publishTimer === null) publishTimer = setTimeout(publishOpen, 250);
  }
  const COPY_MS = 10000;
  const copyAllowed = () => lookupOwner().copies ??= new Map();
  function allowCopy(ctx, key) {
    const copies = copyAllowed(), now = Date.now();
    for (const [k, at] of copies) if (now - at >= COPY_MS) copies.delete(k);
    copies.set(`${kindOf(window)}${ctx}|${key}`, now);
  }
  function takeCopy(ctx, key) {
    const k = `${kindOf(window)}${ctx}|${key}`, at = copyAllowed().get(k);
    copyAllowed().delete(k);
    return at && Date.now() - at < COPY_MS;
  }
  function linkMessage(name, data, browser, principal, nativeParams) {
    const from = gBrowser.getTabForBrowser(browser);
    if (!from || typeof data?.href !== "string") return;
    let uri;
    try { uri = Services.io.newURI(data.href); } catch { return; }
    if (!/^https?$/.test(uri.scheme)) return;
    const ctx = contextOf(from);
    const triggeringPrincipal = principal || Services.scriptSecurityManager.createNullPrincipal({ userContextId: ctx });
    if (name === "ZzRouter:OpenFromPage") {
      if (!from.hasAttribute("zzgf-page-tab")) return;
      pageLinkOpening = true;
      try {
        window.openLinkIn(data.href, "tab", { ...nativeParams, triggeringPrincipal, userContextId: ctx, openerBrowser: browser, relatedToCurrent: true, inBackground: false });
      } finally { pageLinkOpening = false; }
      return true;
    }
    if (name !== "ZzRouter:SwitchTo") return false;
    const key = pageKey(data.href);
    const target = switchOn() && openTargetFor(ctx, key, from);
    if (!target) return false;
    cameFrom(target, from);
    return goTo(target, key);
  }
  let copyNext = false, pageLinkOpening = false, linkClicking = false;
  const placesSwitchOn = () => switchOn() && bool("switch-from-places", false);
  const fromPlaces = () => {
    const e = window.event, t = e?.target;
    if (!t?.closest || !/^(?:click|command|keypress|keydown|mouseup)$/.test(e.type)) return false;
    return !!(t._placesNode || t.closest("[placespopup], #PlacesToolbarItems, #bookmarks-menu-button, #history-menu"));
  };
  const clickedOpen = () => {
    const e = window.event;
    return !!e && (/^(?:click|auxclick|mouseup)$/.test(e.type) ? e.button === 1 || e.ctrlKey || e.metaKey : e.type === "command" && (e.ctrlKey || e.metaKey));
  };
  function selectOpenPage(url, ctx = 0, except = null) {
    if (!switchOn() || typeof url !== "string") return false;
    const key = pageKey(url);
    if (!key) return false;
    if (copyNext) { allowCopy(ctx, key); return false; }
    const target = openTargetFor(ctx, key, except);
    if (!target) return false;
    cameFrom(target, except);
    return goTo(target, key);
  }
  function switchIfOpen(url, ctx = 0, except = null) {
    const selected = selectOpenPage(url, ctx, except);
    return !selected?.then && !!selected;
  }
  function previewTab(url, ctx, opener) {
    const uri = Services.io.newURI(url), ws = opener?.getAttribute("zen-workspace-id") || window.gZenWorkspaces?.activeWorkspace || null;
    return { linkedBrowser: { currentURI: uri }, label: "", group: null, pinned: false, isConnected: false, selected: false,
      getAttribute: k => k === "usercontextid" ? String(ctx) : k === "zen-workspace-id" ? ws : null,
      hasAttribute: () => false };
  }
  function planNewTab(url, ctx, opener) {
    if (!bool("enabled", false)) return null;
    let preview;
    try { preview = previewTab(url, ctx, opener); } catch { return null; }
    if (!hostOf(preview)) return null;
    try {
      const parts = targetPath(preview, false);
      if (!parts?.length) return null;
      const dest = resolveDestination(preview, parts);
      const plan = { ctx: null, group: null };
      if (bool("follow-containers", true) && Number.isInteger(dest.ctx) && dest.ctx >= 0 && dest.ctx !== ctx) plan.ctx = dest.ctx;
      const ws = dest.ws || preview.getAttribute("zen-workspace-id");
      for (const name of parts) {
        const g = findChild(name, plan.group, plan.group ? null : ws);
        if (!g) break;
        plan.group = g;
      }
      return plan;
    } catch (e) { note(`new tab plan failed: ${e}`); return null; }
  }
  let placing = null, passOpened = false;
  function placeOpened(event) {
    const tab = event.target, plan = placing;
    if (passOpened) passedTabs.add(tab);
    if (!plan || plan.claimed || tab.pinned || tab.hasAttribute("zen-essential")) return;
    plan.claimed = true;
    queueMicrotask(() => {
      if (retired || !plan.group.isConnected || tab.closing || tab.group === plan.group) return;
      try { plan.group.addTabs([tab]); note(`placed new tab in "${plan.group.label}"`); } catch (e) { note(`new tab placement failed: ${e}`); }
    });
  }
  const OPENERS = ["openLinkIn", "openTrustedLinkIn", "openWebLinkIn"];
  const nativeOpeners = new Map(OPENERS.map(name => [name, window[name]]));
  let replayingOpen = false;
  const wrapOpener = name => function (url, where, params = {}) {
    let plan = null, passing = false, openInto = null;
    try {
      if (where === "current" && !replayingOpen && !params?.private && placesSwitchOn() && fromPlaces()) {
        const opener = gBrowser.selectedTab, href = typeof url === "string" ? url : url?.spec;
        const ctx = Number.isInteger(params?.userContextId) && params.userContextId >= 0 ? params.userContextId : opener ? contextOf(opener) : 0;
        const selected = typeof href === "string" ? selectOpenPage(href, ctx, opener) : false;
        if (selected?.then) {
          const onMiss = () => {
            if (window.closed) return;
            replayingOpen = true;
            try { window[name].call(this, url, where, params); } finally { replayingOpen = false; }
          };
          selected.then(ok => { if (!ok) onMiss(); }, onMiss);
          return null;
        }
        if (selected) return null;
      }
      if ((where === "tab" || where === "tabshifted") && !params?.private) {
        const opener = params?.openerBrowser ? gBrowser.getTabForBrowser(params.openerBrowser) : null;
        if (opener?.hasAttribute("zzgf-page-tab")) openInto = opener.group;
        const href = typeof url === "string" ? url : url?.spec;
        const ctx = Number.isInteger(params?.userContextId) && params.userContextId >= 0 ? params.userContextId
          : opener ? contextOf(opener) : gBrowser.selectedTab ? contextOf(gBrowser.selectedTab) : 0;
        const here = opener || gBrowser.selectedTab;
        const samePage = !!here && typeof href === "string" && keyOf(here) === pageKey(href);
        if (!samePage && !replayingOpen && (pageLinkOpening || linkClicking || clickedOpen())) {
          const source = params.openerBrowser;
          const documentAtClick = source?.browsingContext?.currentWindowGlobal;
          const onMiss = () => {
            if (window.closed || (source && (!source.isConnected || source.browsingContext?.currentWindowGlobal !== documentAtClick))) return;
            replayingOpen = true;
            try { window[name].call(this, url, where, params); } finally { replayingOpen = false; }
          };
          const selected = selectOpenPage(href, ctx, opener);
          if (selected?.then) {
            selected.then(ok => { if (!ok) onMiss(); }, onMiss);
            return null;
          }
          if (selected) return null;
        }
        else passing = switchOn();
        if (!copyNext && typeof href === "string") plan = planNewTab(href, ctx, opener);
        if (plan?.ctx != null) params = { ...params, userContextId: plan.ctx };
      }
    } catch (e) { note(`open check failed: ${e}`); }
    placing = plan?.group ? plan : openInto?.isConnected ? { group: openInto } : null;
    passOpened = passing;
    try { return nativeOpeners.get(name).call(this, url, where, params); }
    finally { placing = null; passOpened = false; }
  };
  const wrappedOpeners = new Map(OPENERS.map(name => [name, wrapOpener(name)]));
  const openLinkIn = wrappedOpeners.get("openLinkIn");
  function openPage(url, group, ctx = 0, select = true) {
    const key = pageKey(url);
    if (!key || !group?.isConnected) return null;
    const ws = group.closest("zen-workspace")?.id || group.getAttribute("zen-workspace-id");
    let tab = switchOn() ? openTabFor(ctx, key, null, t => !t.hasAttribute("zen-essential")) : null;
    if (tab && !tab.group && !tab.pinned && (!ws || tab.getAttribute("zen-workspace-id") === ws)) {
      try { group.addTabs([tab]); } catch (error) { warnOnce("moving the folder page tab", error); }
    }
    if (!tab) {
      allowCopy(ctx, key);
      try {
        tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          userContextId: ctx, tabGroup: group, skipRoute: true });
      } catch (e) { note(`folder page failed: ${e}`); return null; }
      if (tab && tab.group !== group) { try { group.addTabs([tab]); } catch (error) { warnOnce("adding the folder page tab", error); } }
    }
    if (tab && select) switchTo(tab);
    return tab;
  }
  const CLICK_MARK = Symbol.for("zzrouter.contentAreaClick");
  function patchClicks() {
    try {
      const { ClickHandlerParent } = ChromeUtils.importESModule("resource:///actors/ClickHandlerParent.sys.mjs");
      const proto = ClickHandlerParent.prototype;
      if (proto.contentAreaClick?.[CLICK_MARK] && proto.contentAreaClick.delegates) return;
      const original = proto.contentAreaClick?.[CLICK_MARK] || proto.contentAreaClick;
      const patched = function (data) {
        const win = this.manager?.browsingContext?.top?.embedderElement?.ownerDocument?.defaultView;
        const run = () => original.call(this, data);
        if (typeof win?.TabRouter?.contentClick === "function") return win.TabRouter.contentClick(data, run);
        return data?.altKey && typeof win?.TabRouter?.copyWhile === "function" ? win.TabRouter.copyWhile(run) : run();
      };
      patched[CLICK_MARK] = original;
      patched.delegates = true;
      proto.contentAreaClick = patched;
    } catch (e) { note(`click handler patch failed: ${e}`); }
  }
  function unpatchClicks() {
    if ([...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && w.TabRouter?.copyWhile)) return;
    try {
      const { ClickHandlerParent } = ChromeUtils.importESModule("resource:///actors/ClickHandlerParent.sys.mjs");
      const proto = ClickHandlerParent.prototype, original = proto.contentAreaClick?.[CLICK_MARK];
      if (original) proto.contentAreaClick = original;
    } catch (error) { warnOnce("restoring Zen's link click handling", error); }
  }
  const SWITCH_MARK = Symbol.for("zzrouter.switchToTabHavingURI");
  const loadingHelper = () => ChromeUtils.importESModule("resource:///modules/URILoadingHelper.sys.mjs").URILoadingHelper;
  function patchSwitchToTab() {
    try {
      const helper = loadingHelper();
      if (helper.switchToTabHavingURI?.[SWITCH_MARK]) return;
      const original = helper.switchToTabHavingURI;
      const patched = function (...args) {
        const outer = patched.switchingFrom;
        patched.switchingFrom = Services.focus.activeWindow;
        try { return original.apply(this, args); } finally { patched.switchingFrom = outer; }
      };
      patched[SWITCH_MARK] = original;
      helper.switchToTabHavingURI = patched;
    } catch (e) { note(`switch to tab patch failed: ${e}`); }
  }
  function unpatchSwitchToTab() {
    if ([...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && w.TabRouter?.copyWhile)) return;
    try {
      const helper = loadingHelper(), original = helper.switchToTabHavingURI?.[SWITCH_MARK];
      if (original) helper.switchToTabHavingURI = original;
    } catch (error) { warnOnce("restoring Zen's tab switching", error); }
  }
  const workspaces = window.gZenWorkspaces, nativeSwitchIfNeeded = workspaces?.switchIfNeeded;
  function switchIfNeeded(browser) {
    const from = loadingHelper().switchToTabHavingURI.switchingFrom;
    const own = from === window && gBrowser.getTabForBrowser(browser), live = own && liveTwin(own);
    if (live && live !== own && live.linkedBrowser?.currentURI?.spec === browser.currentURI?.spec) {
      return Promise.resolve(switchTo(live)).then(selected =>
        selected ? undefined : nativeSwitchIfNeeded.apply(this, arguments));
    }
    const switching = nativeSwitchIfNeeded.apply(this, arguments);
    const tab = from && from !== window && gBrowser.getTabForBrowser(browser);
    if (tab) { markArrival(tab, switching); from.TabRouter?.markDeparture?.(); }
    return switching;
  }
  function copyWhile(fn) {
    copyNext = true;
    try { return fn(); } finally { copyNext = false; }
  }
  function contentClick(data, run) {
    if (data?.altKey) return copyWhile(run);
    linkClicking = true;
    try { return run(); } finally { linkClicking = false; }
  }
  const passedTabs = new WeakSet();
  const pendingSwitches = new WeakMap();
  function switchFirstRequest(tab, channel) {
    if (!switchOn() || tab.hasAttribute("zen-glance-tab")) return false;
    if (tab.hasAttribute("zzgf-page-of") || passedTabs.has(tab)) return false;
    const key = pageKey(channel.URI.spec), ctx = contextOf(tab);
    if (!key) return false;
    if (tab.openerTab && keyOf(tab.openerTab) === key) { firstKeys.set(tab, key); return false; }
    if (takeCopy(ctx, key)) { passedTabs.add(tab); firstKeys.set(tab, key); return false; }
    const target = openTargetFor(ctx, key, tab);
    if (!target) { firstKeys.set(tab, key); return false; }
    if (tab.linkedBrowser.browsingContext?.name) return false;
    const browser = tab.linkedBrowser;
    pendingSwitches.set(tab, channel);
    const stillOpening = () => pendingSwitches.get(tab) === channel && !retired && tab.isConnected && !tab.closing && tab.linkedBrowser === browser &&
      (browser.currentURI?.spec === "about:blank" || pageKey(browser.currentURI?.spec) === key);
    setTimeout(async () => {
      try {
        if (!stillOpening() || !switchOn()) return;
        const current = openTargetFor(ctx, key, tab);
        if (!current) return;
        cameFrom(current, tab.owner || tab.openerTab);
        const destination = current.tab?.ownerDocument?.defaultView || current.folder?.win;
        if (await goTo(current, key) && stillOpening() &&
            (destination && destination !== window ? Services.focus.activeWindow === destination : gBrowser.selectedTab !== tab))
          gBrowser.removeTab(tab, { animate: false });
      } catch (e) { note(`switch failed: ${e}`); }
      finally { if (pendingSwitches.get(tab) === channel) pendingSwitches.delete(tab); }
    }, 0);
    return false;
  }
  function registerLinks() {
    const owner = lookupOwner();
    if (owner.linksVersion === LINKS_VERSION) return;
    try {
      const id = /^chrome:\/\/sine\/content\/([^/]+)\//.exec(Components.stack.filename)?.[1] || "zz-tab-router";
      let modUri;
      try {
        modUri = Cc["@mozilla.org/chrome/chrome-registry;1"].getService(Ci.nsIChromeRegistry)
          .convertChromeURL(Services.io.newURI(`chrome://sine/content/${id}/`));
      } catch {
        const dir = Services.dirsvc.get("ProfD", Ci.nsIFile);
        for (const seg of ["chrome", "sine-mods", id]) dir.append(seg);
        modUri = Services.io.newFileURI(dir);
      }
      const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
      if (!res.hasSubstitution("zz-tab-router")) res.setSubstitution("zz-tab-router", modUri);
      try { ChromeUtils.unregisterWindowActor("ZzRouterLinks"); } catch {}
      ChromeUtils.registerWindowActor("ZzRouterLinks", {
        parent: { esModuleURI: `resource://zz-tab-router/links-parent.sys.mjs?v=${LINKS_VERSION}` },
        child: {
          esModuleURI: `resource://zz-tab-router/links-child.sys.mjs?v=${LINKS_VERSION}`,
          events: { click: { capture: true } },
        },
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      owner.linksVersion = LINKS_VERSION;
    } catch (e) { note(`link actor failed: ${e}`); }
  }
  function unregisterLinks() {
    const others = [...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && w.TabRouter?.linkMessage);
    if (others) return;
    try { ChromeUtils.unregisterWindowActor("ZzRouterLinks"); } catch {}
    try { Services.ppmm.sharedData.delete(OPEN_PAGES); Services.ppmm.sharedData.delete(PAGE_TABS); Services.ppmm.sharedData.flush(); } catch {}
    try { const owner = lookupOwner(); delete owner.published; delete owner.linksVersion; } catch {}
  }

  const initialPosts = new WeakSet();
  const initialNavigations = new WeakMap();
  const initialRequest = { observe(subject) {
    if (retired) return;
    try {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      const info = channel.loadInfo;
      if (info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
      const context = info.browsingContext;
      const browser = context?.embedderElement;
      if (!browser) return;
      const tab = gBrowser.getTabForBrowser(browser);
      if (!tab) return;
      pendingSwitches.delete(tab);
      if (window.SessionStore.isTabRestoring(tab)) return;
      const original = channel.originalURI?.spec ?? channel.URI.spec;
      if (context.currentWindowGlobal?.isInitialDocument) initialNavigations.set(tab, original);
      else if (initialNavigations.get(tab) !== original || browser.currentURI?.spec !== "about:blank") return;
      if (channel.requestMethod !== "GET" || info.isFormSubmission) {
        initialPosts.add(tab); return;
      }
      if (!initialPosts.has(tab)) switchFirstRequest(tab, channel);
      if (tab.hasAttribute("zzgf-page-of")) return;
      if (initialPosts.has(tab) || !bool("enabled", false) || !bool("follow-containers", true)) return;
      const why = skip(tab, []);
      if (why && !(why === "already in a group" && bool("refile-mismatched", true))) return;
      const url = channel.URI.spec;
      const dest = window.gZenSpaceRoutingManager.onBeforeAddTab(url, {}, window);
      if (!dest.isRouteFound || !Number.isInteger(dest.userContextId) || dest.userContextId < 0 ||
          dest.userContextId === parseInt(tab.getAttribute("usercontextid") || "0", 10)) return;
      const fresh = replaceInContainer(tab, url, dest.userContextId, dest.targetRoute, {
        triggeringPrincipal: info.triggeringPrincipal,
        referrerInfo: channel.referrerInfo,
      });
      if (fresh !== tab) channel.cancel(Components.results.NS_BINDING_ABORTED);
    } catch (e) { note(`initial container route failed: ${e}`); }
  } };

  const pendingRoute = new Map();
  function queueRoute(tab, why) {
    if (retired || pendingRoute.has(tab)) return;
    const id = setTimeout(() => {
      pendingRoute.delete(tab);
      route(tab, why);
    }, 0);
    pendingRoute.set(tab, id);
  }
  const progress = {
    onStateChange(browser, wp, _req, flags) {
      if (!wp?.isTopLevel || !(flags & Ci.nsIWebProgressListener.STATE_STOP) ||
          !(flags & Ci.nsIWebProgressListener.STATE_IS_NETWORK)) return;
      const tab = gBrowser.getTabForBrowser(browser);
      if (tab) {
        if (!tab.hasAttribute("busy")) initialNavigations.delete(tab);
        firstKeys.delete(tab);
        queueRoute(tab, "loaded");
      }
    },
    onLocationChange(browser, wp, _req, _loc, _flags) {
      if (!wp?.isTopLevel) return;
      const tab = gBrowser.getTabForBrowser(browser);
      if (tab) {
        if (browser.currentURI?.spec !== "about:blank") { initialNavigations.delete(tab); firstKeys.delete(tab); }
        for (const request of inFlight.values()) request?.waiters?.delete(tab);
        captureNexus(tab);
        updatePicture(tab, false);
        queueRoute(tab, "navigate");
        publishSoon();
      }
    },
  };

  function onTabEvent(event) {
    const grouping = event.type === "TabGrouped" || event.type === "TabUngrouped";
    const tab = grouping ? event.detail : event.detail?.tab || event.target;
    if (!tab || tab.closest?.("zen-library, [zen-library-copy]")) return;
    updateOpenMenu();
    if (event.type === "TabClose") {
      for (const request of inFlight.values()) request?.waiters?.delete(tab);
      clearTimeout(pendingRoute.get(tab)); pendingRoute.delete(tab);
      return;
    }
    if (!presentable(tab)) return;
    if (event.type === "TabOpen") {
      const source = tab.openerTab;
      if (source && presentable(source)) captureNexus(source);
      captureNexus(tab, source);
    }
    if (grouping) {
      captureNexus(tab);
      updatePicture(tab, false);
      return;
    }
    if (event.type === "ZenTabIconChanged") updatePicture(tab, false);
    else queueRoute(tab, event.type);
  }
  function onAttrModified(event) {
    if (!event.detail?.changed?.includes("label")) return;
    const tab = event.target;
    if (tab?.linkedBrowser) queueRoute(tab, "retitle");
  }

  async function sweepAll(why = "sweep") {
    let n = 0;
    for (const tab of allTabs()) {
      const before = tab.group;
      await route(tab, why);
      if (tab.group !== before) n++;
    }
    note(`${why}: moved ${n}`);
    if (n) scheduleOrder();
    return n;
  }


  function suggestRules(opts = {}) {
    const { minTabs = 1, subdomains = false, copy = true } = opts;
    const separator = opts.separator ?? SEP();

    const tree = new Map();
    for (const tab of allTabs()) {
      if (!presentable(tab)) continue;
      const host = hostOf(tab);
      if (!host) continue;
      const base = baseDomain(host);
      if (!tree.has(base)) tree.set(base, new Map());
      const hosts = tree.get(base);
      hosts.set(host, (hosts.get(host) || 0) + 1);
    }

    const lines = [];
    const skipped = [];
    const ordered = [...tree.entries()].sort((a, b) => {
      const ca = [...a[1].values()].reduce((x, y) => x + y, 0);
      const cb = [...b[1].values()].reduce((x, y) => x + y, 0);
      return cb - ca || a[0].localeCompare(b[0]);
    });

    for (const [base, hosts] of ordered) {
      const total = [...hosts.values()].reduce((x, y) => x + y, 0);
      if (total < minTabs) { skipped.push(`${base} (${total})`); continue; }
      const parent = domainName(base);

      if (!subdomains) {
        lines.push(`${base} > ${parent}`);
        continue;
      }

      const subs = [...hosts.entries()]
        .filter(([h]) => h !== base && h !== "www." + base)
        .sort((a, b) => b[0].split(".").length - a[0].split(".").length || b[1] - a[1] || a[0].localeCompare(b[0]));

      for (const [host] of subs) {
        const leaf = host.slice(0, host.length - base.length - 1)
                         .split(".").reverse().map(prettify).join(separator);
        lines.push(`${host} > ${parent}${separator}${leaf}`);
      }
      lines.push(`${base} > ${parent}`);
    }

    const text = lines.join("\n");
    if (copy) {
      console.log("--- suggested rules ---\n" + text);
      try { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text); } catch (error) { warnOnce("copying to the clipboard", error); }
    }
    return text;
  }

  const purgeObserver = () => { try { pageKeys.clear(); forgetAll(); } catch {} };
  const forgetSite = (_subject, _topic, data) => {
    const domain = String(data || "").toLowerCase().replace(/^\./, "");
    if (!domain) return;
    cancelLookups();
    pageKeys.clear();
    lookupOwner().metadata.clear(); privateMetadata.clear();
    const video = ["youtube.com", "youtu.be", "ytimg.com"].includes(domain), gone = new Set();
    for (const [slot, cover] of covers) {
      const host = /^\d+:([^/?#:]+)/.exec(slot)?.[1] || "";
      if (host !== domain && !host.endsWith("." + domain) && !(video && cover.kind === "video")) continue;
      covers.delete(slot); gone.add(slot);
    }
    for (const tab of allTabs()) if (gone.has(coverSlot(tab))) paintBanner(tab, null);
  };
  const privateEnded = () => {
    try {
      pageKeys.clear();
      const copies = lookupOwner().copies;
      if (copies) for (const k of [...copies.keys()]) if (k.startsWith("p")) copies.delete(k);
      publishSoon();
    } catch {}
  };
  function forgetAll() {
    cancelLookups();
    lookupOwner().metadata.clear(); privateMetadata.clear();
    creatorCache = new Map(); iconCache = new Map(); learnedCache = new Map();
    saveCreators(); saveIcons(); saveLearned();
    covers.clear(); coverFailed.clear();
    if (!privateWindow) persist("covers", {});
    stampIcons();
    refreshPictures(false);
    targetGen++;
    log = [];
  }

  const liveScope = scope => !retired && !!scope?.isConnected && !scope.closing && !scope.closest?.("zen-library, [zen-library-copy]") && !nativeManaged(scope) &&
    (scope.matches?.("tab-group:not([split-view-group]), zen-folder") || !!scope.linkedBrowser && gBrowser.getTabForBrowser(scope.linkedBrowser) === scope);
  function refreshSubject(scope) {
    if (!liveScope(scope) || noLookups()) return null;
    const group = scope.matches?.("tab-group, zen-folder");
    if (group ? !window.Groupflow?.automaticPictureAllowed?.(scope) : scope.zenStaticIcon) return null;
    const key = group ? scope.getAttribute("data-zzrouter-picture") : pictureSubject(scope, false)?.key;
    if (!key || !(channelKey(key) || nexusURLFrom(key)?.game === key)) return null;
    const host = /^https:\/\/([^/]+)/.exec(key)?.[1];
    if (!picturesEnabled(host)) return null;
    const ctx = group ? Number(scope.getAttribute("data-zzrouter-context")) : contextOf(scope);
    if (!Number.isInteger(ctx) || ctx < 0) return null;
    const slot = "icon:" + scoped(key, ctx);
    if (inFlight.has(slot) || lookupOwner().refreshes?.has(scoped(key, ctx)) || recentlyFailed(slot)) return null;
    try { if (!lookupURIAllowed(Services.io.newURI(key))) return null; } catch { return null; }
    return { key, ctx };
  }
  function repaintSubjects(keys) {
    const affected = allTabs().filter(tab => keys.has(scoped(pictureSubject(tab, false)?.key, contextOf(tab))));
    for (const tab of affected) updatePicture(tab, false);
    const ancestors = new Set(affected.flatMap(ancestorsOf));
    stampIcons(false, groups().filter(g => keys.has(scoped(g.getAttribute("data-zzrouter-picture"), Number(g.getAttribute("data-zzrouter-context")))) || ancestors.has(g)));
  }
  function liveCacheKeys() {
    const avatars = new Set(), covers = new Set();
    for (const tab of allTabs()) {
      if (tab.closing) continue;
      try { const key = pictureOf(tab, false).key; if (key) avatars.add(key); } catch {}
      const slot = coverSlot(tab); if (slot) covers.add(slot);
    }
    for (const g of document.querySelectorAll("tab-group, zen-folder")) {
      const key = g.getAttribute("data-zzrouter-picture"), ctx = Number(g.getAttribute("data-zzrouter-context"));
      if (!key || !Number.isInteger(ctx)) continue;
      avatars.add(scoped(key, ctx));
      try { avatars.add(scoped(subjectKey(key, ctx), ctx)); } catch {}
    }
    return { avatars, covers };
  }
  const windowPrivate = w => {
    try { return ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(w); }
    catch { return false; }
  };
  function pruneCaches(keepOwn) {
    if (privateWindow || !fileCache) return;
    const live = { avatars: new Set(), covers: new Set() };
    const windows = new Set([...Services.wm.getEnumerator("navigator:browser")].filter(w => w !== window && !w.closed && !littleWindow(w)));
    if (keepOwn) windows.add(window);
    for (const w of windows) {
      if (windowPrivate(w)) continue;
      const keys = w === window ? liveCacheKeys() : w.TabRouter?.liveCacheKeys?.();
      if (!keys) return;
      for (const k of keys.avatars) live.avatars.add(k);
      for (const k of keys.covers) live.covers.add(k);
    }
    for (const key of ["avatars", "covers"]) {
      const data = readCache(key);
      persist(key, Object.fromEntries(Object.entries(data).filter(([id]) => live[key].has(id))));
    }
    flushWrites();
    iconCache = null;
  }
  let quitting = false;
  const quitObserver = () => {
    if (quitting) return;
    quitting = true;
    try { pruneCaches(true); } catch (e) { console.error("[TabRouter] Pruning pictures failed:", e); }
  };
  function pruneOnClose() {
    if (retired || quitting || Services.startup.shuttingDown) return;
    const others = [...Services.wm.getEnumerator("navigator:browser")].some(w => w !== window && !w.closed && !windowPrivate(w) && !littleWindow(w));
    try { pruneCaches(!others); } catch (e) { console.error("[TabRouter] Pruning pictures failed:", e); }
  }
  function folderPath(group) {
    const labels = [];
    for (let g = group; g; g = g.parentElement?.closest("tab-group, zen-folder")) labels.unshift((g.label || "").trim());
    return labels;
  }
  const ruleHost = tab => hostOf(tab)?.replace(/^www\./, "") || null;
  const ownRule = (entry, host, want) => {
    const at = entry.indexOf(">");
    return at >= 0 && entry.slice(0, at).trim().toLowerCase() === host &&
      entry.slice(at + 1).trim().toLowerCase() === want.toLowerCase();
  };
  function siteRule(tab) {
    const host = ruleHost(tab), path = folderPath(tab.group);
    if (!host || !path.length || path.some(p => !p || /[;\n]/.test(p) || p.includes(SEP()))) return null;
    const want = path.join(SEP()), first = rules().find(r => r.domains.some(d => host === d || host.endsWith("." + d)));
    const on = first?.group.toLowerCase() === want.toLowerCase();
    return { host, want, on, shared: on && !(first.domains.length === 1 && first.domains[0] === host) };
  }
  function toggleSiteRule(tab) {
    const rule = siteRule(tab);
    if (!rule || rule.shared) return;
    const parts = rulesText().split(/([;\n])/), kept = [];
    for (let i = 0; i < parts.length; i += 2) if (!ownRule(parts[i], rule.host, rule.want)) kept.push(parts[i].trim());
    const rest = kept.filter(Boolean).join("\n");
    Services.prefs.setStringPref(P + "rules", rule.on ? rest : `${rule.host} > ${rule.want}` + (rest ? "\n" + rest : ""));
    toast(rule.on ? `No longer always filing ${rule.host} in ${rule.want}` : `Always filing ${rule.host} in ${rule.want}`);
  }
  function toggleLock(tab) {
    if (!liveScope(tab)) return;
    const locked = window.SessionStore.getCustomTabValue(tab, LOCK) !== "true";
    setPlacementLock(tab, locked);
    toast(locked ? "Keep here: on" : "Keep here: off");
  }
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
    const bound = binding(str("key.keep-here", ""));
    if (!bound) return;
    keyset = document.createXULElement("keyset");
    const key = document.createXULElement("key");
    key.id = "zzrouter-key-keep-here";
    for (const [name, value] of Object.entries(bound)) key.setAttribute(name, value);
    key.addEventListener("command", () => { if (!retired) toggleLock(gBrowser.selectedTab); });
    keyset.append(key);
    document.documentElement.append(keyset);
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
  const menuNodes = new Set();
  function updateOpenMenu() {
    for (const node of menuNodes) {
      if (!node.isConnected || node.zzrouterEligible?.()) continue;
      const popup = node.closest("menupopup, panel");
      const focused = document.activeElement === node;
      node.remove(); menuNodes.delete(node);
      if (focused) ([...popup.querySelectorAll("menuitem, toolbarbutton")].find(n => !n.hidden && !n.disabled && n.getClientRects().length) || popup.anchorNode)?.focus();
    }
  }
  function routingMenu(event) {
    const popup = event.target;
    const panel = popup.matches?.(".tab-group-editor-panel");
    if (!panel && !["tabContextMenu", "zenFolderActions", "menu_ToolsPopup"].includes(popup.id)) return;
    for (const node of menuNodes) node.remove(); menuNodes.clear();
    if (!panel) separateItems(popup);
    const container = panel ? popup.querySelector(".tab-group-edit-actions") : popup;
    if (!container) return;
    const submenu = (id, label) => {
      const menu = document.createXULElement("menu");
      menu.setAttribute("label", label); menu.setAttribute("data-zz-action", "tab-router--" + id);
      const list = menu.appendChild(document.createXULElement("menupopup"));
      menu.zzrouterEligible = () => !retired && !!list.children.length;
      menuNodes.add(menu);
      return { menu, list };
    };
    const item = (id, label, eligible, action, parent = container) => {
      if (!eligible()) return;
      const node = document.createXULElement(panel ? "toolbarbutton" : "menuitem");
      node.zzrouterEligible = eligible;
      node.setAttribute("data-zz-action", "tab-router--" + id);
      node.setAttribute("label", label); if (panel) node.setAttribute("class", "subviewbutton");
      node.addEventListener("command", () => { if (!retired && eligible()) action(); });
      parent.appendChild(node); menuNodes.add(node); return node;
    };
    const show = (title, value) => Services.prompt.alert(window, title, JSON.stringify(value, null, 2));
    if (popup.id === "menu_ToolsPopup") {
      const rules = submenu("routing-rules", "Routing rules");
      item("generate-routing-rules", "Generate from open tabs…", () => true, () => editRules(suggestRules({subdomains: true, copy: false})), rules.list);
      item("validate-routing-rules", "Validate", () => true, () => show("Routing rules", validateRules(rulesText())), rules.list);
      const edit = item("edit-routing-rules", "Edit…", () => true, () => editRules(rulesText()), rules.list);
      rules.menu.setAttribute("data-zz-split", "true");
      rules.menu.addEventListener("click", click => {
        if (click.target === rules.menu && click.button === 0 && edit) popup.activateItem(edit);
      });
      container.appendChild(rules.menu);
      return;
    }
    const scope = panel ? gBrowser.tabGroupMenu.activeGroup : popup.id === "tabContextMenu"
      ? (popup.triggerNode?.closest?.(".tabbrowser-tab") || popup.anchorNode?.closest?.(".tabbrowser-tab") || window.TabContextMenu?.contextTab) : popup.triggerNode?.closest?.("zen-folder, tab-group");
    const eligible = () => liveScope(scope);
    if (!eligible()) return;
    const group = scope.matches?.("tab-group, zen-folder");
    const tabs = () => group ? [...scope.tabs].filter(liveScope) : [scope];
    const info = panel ? null : submenu("sorting-info", "Sorting info");
    if (info) {
      info.menu.setAttribute("data-zz-split", "true");
      info.menu.addEventListener("click", click => {
        if (click.target === info.menu && click.button === 0 && info.list.firstElementChild) popup.activateItem(info.list.firstElementChild);
      });
    }
    const infoList = info ? info.list : container;
    const place = (node, order) => { if (node && !panel) placeItem(container, node, order); };
    item("why-here", "Why here?", eligible, () => show("Why here?", tabs().map(tab => window.TabRouter.explain(tab))), infoList);
    item("preview-sorting", "Preview sorting", eligible, () => show("Preview sorting — no tabs moved", window.TabRouter.preview(tabs())), infoList);
    const ownLock = () => group ? scope.hasAttribute("data-zzrouter-locked") : window.SessionStore.getCustomTabValue(scope, LOCK) === "true";
    const locked = ownLock();
    const keep = item(locked ? "resume-routing" : "keep-here", !panel ? "Keep here (no auto-sorting)" : locked ? "Resume routing" : "Keep here", () => eligible() && ownLock() === locked, () => setPlacementLock(scope, !locked));
    if (!panel) {
      keep?.setAttribute("type", "checkbox");
      keep?.setAttribute("checked", String(locked));
      place(keep, 140);
    }
    const rule = !group && siteRule(scope);
    if (rule) {
      const node = item("always-here", `Always file ${rule.host} in this folder` + (rule.shared ? " (set in rules)" : bool("enabled", false) ? "" : " (routing is off)"),
        () => eligible() && !!siteRule(scope), () => toggleSiteRule(scope));
      node?.setAttribute("type", "checkbox");
      node?.setAttribute("checked", String(rule.on));
      if (rule.shared) node?.setAttribute("disabled", "true");
      place(node, 150);
    }
    const subject = refreshSubject(scope);
    if (subject) item("refresh-automatic-picture", "Refresh automatic picture", () => {
      const next = refreshSubject(scope); return next?.key === subject.key && next.ctx === subject.ctx;
    }, () => fetchSectionIcon(subject.key, subject.key, subject.ctx, channelKey(subject.key) ? "round" : "square", true), infoList);
    if (panel) return;
    for (const order of [100, 200]) {
      const line = document.createXULElement("menuseparator");
      line.zzrouterEligible = eligible;
      menuNodes.add(line); placeItem(container, line, order);
    }
    placeItem(container, info.menu, 220);
    separateItems(container);
  }

  const searchPictures = { onQueryResults() {
    queueMicrotask(() => {
      if (retired) return;
      for (const row of window.gURLBar?.view.panel.querySelectorAll(".urlbarView-row") || []) {
        const result = row.result, payload = result?.payload;
        if (!payload) continue;
        let icon = null;
        if (payload.zenFolderId && !payload.userIcon) {
          const group = document.getElementById(payload.zenFolderId);
          icon = window.Groupflow?.pictureForSearch?.(group);
        } else if (row.getAttribute("type") === "switchtab") {
          const ctx = payload.userContext?.id ?? payload.userContextId ?? 0;
          const matches = allTabs().filter(tab => contextOf(tab) === ctx && tab.linkedBrowser?.currentURI?.spec === payload.url);
          if (matches.length && matches.every(tab => !tab.zenStaticIcon)) {
            const pictures = new Set(matches.map(tab => tab.getAttribute("data-zzrouter-tab-icon")));
            if (pictures.size === 1) icon = [...pictures][0];
          }
        }
        if (!icon) continue;
        const image = row._elements?.get("icon") || row._elements?.get("favicon") || row.querySelector(".urlbarView-favicon");
        if (image) image.setAttribute("src", icon);
      }
    });
  } };

  function pictureReady() { if (!retired) { stampIcons(); refreshPictures(); queueChannelDuplicates(); } }

  function start() {
    Services.obs.addObserver(prefObserver, "zzrouter-cache-changed");
    window.addEventListener("GroupflowReady", pictureReady);
    window.addEventListener("popupshowing", routingMenu);
    bindKeys();
    window.addEventListener("DOMContentLoaded", watchRuleSettings, true);
    for (const browser of gBrowser.browsers) { try { watchRuleSettings({target: browser.contentDocument}); } catch {} }
    window.gURLBar?.controller.addListener(searchPictures);
    gBrowser.addTabsProgressListener(progress);
    gBrowser.tabContainer.addEventListener("TabAttrModified", onAttrModified);
    const tabEvents = ["TabOpen", "TabClose", "SSTabRestored", "ZenTabIconChanged", "TabGrouped", "TabUngrouped"];
    for (const event of tabEvents) window.addEventListener(event, onTabEvent, true);
    try { Services.prefs.addObserver(P, prefObserver); } catch {}
    try { Services.obs.addObserver(purgeObserver, "browser:purge-session-history"); } catch {}
    try { Services.obs.addObserver(forgetSite, "browser:purge-session-history-for-domain"); } catch {}
    try { Services.obs.addObserver(privateEnded, "last-pb-context-exited"); } catch {}
    try { Services.obs.addObserver(quitObserver, "quit-application-granted"); } catch {}
    try { Services.obs.addObserver(quitObserver, "browser-lastwindow-close-granted"); } catch {}
    Services.obs.addObserver(initialRequest, "http-on-modify-request");
    registerLinks();
    for (const [name, wrapped] of wrappedOpeners) if (typeof nativeOpeners.get(name) === "function") window[name] = wrapped;
    window.addEventListener("TabOpen", placeOpened, true);
    const backfillEvents = ["TabGrouped", "TabGroupCreate", "TabGroupUpdate", "SSTabRestored", "GroupflowReady"];
    for (const ev of backfillEvents) window.addEventListener(ev, backfillSoon, true);
    backfillSoon();
    learnSearchHomes();
    loadCovers();
    window.addEventListener("SSTabRestoring", forgetLazy, true);
    window.addEventListener("SSTabRestored", forgetLazy, true);
    gBrowser.tabContainer.addEventListener("TabSelect", tabSwitchCue);
    patchClicks();
    patchSwitchToTab();
    if (typeof nativeSwitchIfNeeded === "function") workspaces.switchIfNeeded = switchIfNeeded;
    const openEvents = ["TabOpen", "TabClose", "TabSelect", "GroupflowPageTabs"];
    for (const ev of openEvents) window.addEventListener(ev, publishSoon, true);
    publishSoon();
    const groupEvents = ["TabGroupCreate", "TabGroupRemoved", "TabGroupRemovedFromDOM",
                         "TabGroupUpdate", "TabGrouped", "TabUngrouped"];
    for (const ev of groupEvents) window.addEventListener(ev, bustGroups, true);

    window.TabRouter = {
      confirmsLinkSelection: true, linkMessage, republishOpen: () => publishSoon(), liveCacheKeys, selectOpenPage, switchIfOpen, copyWhile, contentClick, openPage, tabURL, forgetURL, markArrival, markDeparture,
      sortAll: () => sweepAll("manual"),
      setPlacementLock,
      pictureCounts: () => ({ creators: creatorMap().size, icons: iconMap().size, inFlight: inFlight.size, refreshOperations }),
      preview(tabs = allTabs()) {
        return tabs.map(t => {
          const parts = targetPath(t, false), why = skip(t, parts);
          const dest = parts?.length ? resolveDestination(t, parts) : null;
          return { title: t.label, host: hostOf(t) ?? "-",
            workspace: dest?.ws, container: dest?.ctx, locked: placementLocked(t),
            currentGroup: chainOf(t).map(partLabel).join(SEP()) || "-",
            wouldGo: why ? `skipped (${why})` : (parts?.map(partLabel).join(SEP()) ?? "no rule") };
        });
      },
      rules,
      suggestRules, validateRules,
      groups: () => groups().map(g => chainOf({ group: g }).map(partLabel).join(SEP())),

      suggestAliases() {
        const seen = new Map();
        for (const t of allTabs()) {
          const host = hostOf(t);
          if (!host) continue;
          let path = "";
          try { path = t.linkedBrowser?.currentURI?.filePath ?? ""; } catch { continue; }
          const skipW = new Set(str("auto-path-ignore", "").split(",")
            .map(s => s.trim().toLowerCase()).filter(Boolean));
          const seg = path.split("/").map(s => { try { return decodeURIComponent(s).trim(); } catch { return s.trim(); } })
            .filter(Boolean).filter(s => !skipW.has(s.toLowerCase()))
            .filter(s => !/^\d+$/.test(s) && !/\.[a-z0-9]{2,4}$/i.test(s))[0];
          if (!seg) continue;
          const slug = seg.toLowerCase();
          if (seen.has(slug)) continue;
          let name = (t.label || "").split(/\s+[-|\u2013\u2014\u00b7]\s+/)[0].trim();
          name = name.replace(/\s+(Mods|Mod|Wiki|Home|Official Site)$/i, "").trim();
          if (!name || name.toLowerCase() === slug) continue;
          seen.set(slug, name);
        }
        const text = [...seen].map(([k, v]) => `${k} = ${v}`).join("\n");
        console.log("--- suggested aliases ---\n" + text +
          "\n\nPaste into 'Path name aliases'. Edit freely: these come from page" +
          "\ntitles, so a deep page may propose the wrong name for its section.");
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper).copyString(text);
          console.log("(copied to clipboard)");
        } catch (error) { warnOnce("copying to the clipboard", error); }
        return text;
      },

      groupTree() {
        const lines = [];
        const all = groups();
        const walk = (parent, depth) => {
          for (const g of all.filter(x => parentOf(x) === parent)) {
            const tabs = [...(g.tabs ?? [])].filter(t => gBrowser.isTab?.(t)).length;
            lines.push(`${"  ".repeat(depth)}- ${JSON.stringify(g.label)} tabs=${tabs}`);
            walk(g, depth + 1);
          }
        };
        walk(null, 0);
        const text = lines.join("\n") || "(no groups)";
        console.log(text);
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper).copyString(text);
          console.log("(copied to clipboard)");
        } catch (error) { warnOnce("copying to the clipboard", error); }
        return text;
      },

      explain(tabOrIndex) {
        const t = typeof tabOrIndex === "number"
          ? allTabs()[tabOrIndex] : (tabOrIndex || gBrowser.selectedTab);
        if (!t) return "no tab";
        let uri = "";
        try { uri = t.linkedBrowser?.currentURI?.spec ?? ""; } catch {}
        const parts = targetPath(t, false), why = skip(t, parts);
        const dest = parts?.length ? resolveDestination(t, parts) : null;
        return {
          title: t.label,
          url: uri.slice(0, 90),
          host: hostOf(t),
          base: hostOf(t) ? baseDomain(hostOf(t)) : null,
          matchedRule: rules().find(rule => rule.domains.some(domain => hostOf(t) === domain || hostOf(t)?.endsWith("." + domain))) || "automatic / no matching rule",
          placementLocked: placementLocked(t),
          nativePolicy: "Keep here suppresses Router relocation only; native Zen routes still apply to navigation/new tabs.",
          destinationReason: dest?.why || "current workspace and destination container policy",
          routingEnabled: bool("enabled", false),
          pathDepthPref: num("auto-path-depth", 0),
          pathSegments: pathParts(t, false).map(partLabel),
          currentGroup: chainOf(t).map(partLabel).join(SEP()) || null,
          currentContainer: parseInt(t.getAttribute("usercontextid") || "0", 10),
          targetContainer: bool("follow-containers", true) ? dest?.ctx ?? null : null,
          currentWorkspace: wsOf(t),
          targetWorkspace: dest?.ws ?? null,
          pendingContainerCheck: deferredContainers.has(t),
          wouldGo: why ? `skipped (${why})` : parts?.map(partLabel).join(SEP()),
        };
      },
      diag() {
        const tab = gBrowser.selectedTab;
        const before = chainOf(tab);
        const g = tab.group;
        const r = {
          zen: Services.appinfo?.version,
          tab: tab.label,
          chainBefore: before.map(partLabel).join(" > ") || "(none)",
          groupTag: g?.tagName ?? null,
          api: {
            ungroupTab: typeof gBrowser.ungroupTab,
            moveTabToExistingGroup: typeof gBrowser.moveTabToExistingGroup,
            addTabGroup: typeof gBrowser.addTabGroup,
            removeTabGroup: typeof gBrowser.removeTabGroup,
            addTabs: g ? typeof g.addTabs : "(no group)",
            ungroupTabs: g ? typeof g.ungroupTabs : "(no group)",
          },
        };
        if (before.length) {
          ungroupFully(tab);
          r.chainAfterEject = chainOf(tab).map(partLabel).join(" > ") || "(none -- eject works)";
        } else {
          r.chainAfterEject = "(tab was not in a group; put it in one and rerun)";
        }
        const text = JSON.stringify(r, null, 2);
        console.log(text);
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper).copyString(text);
          console.log("(copied to clipboard)");
        } catch (error) { warnOnce("copying to the clipboard", error); }
        return r;
      },
      applyOrder,
      learned: () => Object.fromEntries(learnedMap()),
      forget(slug) {
        if (slug) learnedMap().delete(slug.toLowerCase());
        else learnedCache = new Map();
        saveLearned();
        targetGen++;
        return slug ? `forgot "${slug}"` : "forgot all learned names";
      },
      creators: () => Object.fromEntries(creatorMap()),
      forgetCreators(id) {
        cancelLookups();
        if (id) {
          for (const key of creatorMap().keys()) if (key === id || key.slice(key.indexOf(":") + 1) === id) creatorMap().delete(key);
        } else { creatorCache = new Map(); iconCache = new Map(); saveIcons(); }
        saveCreators();
        stampIcons(); refreshPictures(false);
        targetGen++;
        return id ? `forgot "${id}"` : "forgot every remembered creator and picture";
      },
      forgetAll() { forgetAll(); return "forgot every learned name, creator and picture"; },
      log: formatLog,

      status() {
        const reasons = {};
        const stalled = [];
        let withTarget = 0;
        for (const t of allTabs()) {
          const parts = targetPath(t, false);
          if (parts?.length) withTarget++;
          const why = skip(t, parts);
          if (why) { reasons[why] = (reasons[why] ?? 0) + 1; continue; }
          if (!parts?.length) { reasons["no rule"] = (reasons["no rule"] ?? 0) + 1; continue; }
          const have = chainOf(t);
          if (!placedInPath(have, parts, t)) {
            stalled.push({
              tab: t.label,
              host: hostOf(t),
              is: have.map(partLabel).join(SEP()) || "(ungrouped)",
              wants: parts.map(partLabel).join(SEP()),
            });
          }
        }

        const r = {
          version: LINKS_VERSION,
          zen: Services.appinfo?.version,
          enabled: bool("enabled", false),
          instanceGeneration: instance.generation,
          groupsCached: groupsCache ? groupsCache.length : "(cold)",
          creatorsRemembered: creatorMap().size,
          sectionIconsRemembered: iconMap().size,
          creatorLookupsInFlight: inFlight.size,
          tabs: allTabs().length,
          tabsWithATarget: withTarget,
          skipped: reasons,
          stalled,
          recentLog: formatLog().slice(-40),
        };
        const text = JSON.stringify(r, null, 2);
        console.log(text);
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper).copyString(text);
          console.log("(copied to clipboard)");
        } catch (error) { warnOnce("copying to the clipboard", error); }
        return r;
      },
    };

    if (bool("sort-on-startup", false)) startupTimers.push(setTimeout(() => sweepAll("startup"), num("startup-delay-ms", 2500)));
    pictureReady();
    window.gZenStartup?.promiseInitialized.then(pictureReady).catch(() => {});
    note("loaded");

    const closing = event => { if (event.target === document) pruneOnClose(); };
    window.addEventListener("unload", closing, { capture: true });
    const cleanup = () => {
      if (retired) return;
      flushWrites();
      retired = true;
      Services.obs.removeObserver(prefObserver, "zzrouter-cache-changed");
      window.removeEventListener("unload", cleanup);
      cancelLookups();
      window.removeEventListener("GroupflowReady", pictureReady);
      window.removeEventListener("popupshowing", routingMenu);
      keyset?.remove(); keyset = null;
      clearTimeout(filedTimer); filedMoves = [];
      window.removeEventListener("DOMContentLoaded", watchRuleSettings, true);
      for (const doc of settingsDocs) { doc.removeEventListener("change", validateRuleEdit, true); doc.removeEventListener("input", validateRuleEdit, true); }
      settingsDocs.clear();
      window.gURLBar?.controller.removeListener(searchPictures);
      for (const node of menuNodes) node.remove(); menuNodes.clear();
      stampIcons(); refreshPictures(false);
      for (const event of tabEvents) window.removeEventListener(event, onTabEvent, true);
      try { delete window.TabRouter; } catch {}
      clearTimeout(orderTimer); orderTimer = null;
      for (const id of pendingRoute.values()) clearTimeout(id);
      pendingRoute.clear();
      for (const id of startupTimers) clearTimeout(id);
      startupTimers.length = 0;
      try { gBrowser.removeTabsProgressListener(progress); } catch {}
      try { gBrowser.tabContainer.removeEventListener("TabAttrModified", onAttrModified); } catch {}
      try { Services.prefs.removeObserver(P, prefObserver); } catch {}
      try { Services.obs.removeObserver(purgeObserver, "browser:purge-session-history"); } catch {}
      try { Services.obs.removeObserver(forgetSite, "browser:purge-session-history-for-domain"); } catch {}
      try { Services.obs.removeObserver(privateEnded, "last-pb-context-exited"); } catch {}
      try { Services.obs.removeObserver(quitObserver, "quit-application-granted"); } catch {}
      try { Services.obs.removeObserver(quitObserver, "browser-lastwindow-close-granted"); } catch {}
      window.removeEventListener("unload", closing, { capture: true });
      try { Services.obs.removeObserver(initialRequest, "http-on-modify-request"); } catch {}
      for (const ev of openEvents) window.removeEventListener(ev, publishSoon, true);
      clearTimeout(publishTimer); publishTimer = null;
      unregisterLinks();
      for (const [name, wrapped] of wrappedOpeners) if (window[name] === wrapped) window[name] = nativeOpeners.get(name);
      window.removeEventListener("TabOpen", placeOpened, true);
      for (const ev of backfillEvents) window.removeEventListener(ev, backfillSoon, true);
      window.removeEventListener("SSTabRestoring", forgetLazy, true);
      window.removeEventListener("SSTabRestored", forgetLazy, true);
      gBrowser.tabContainer.removeEventListener("TabSelect", tabSwitchCue);
      following?.end(false);
      clearTimeout(backfillTimer); backfillTimer = null;
      unpatchClicks();
      unpatchSwitchToTab();
      if (workspaces?.switchIfNeeded === switchIfNeeded) {
        delete workspaces.switchIfNeeded;
        if (workspaces.switchIfNeeded !== nativeSwitchIfNeeded) workspaces.switchIfNeeded = nativeSwitchIfNeeded;
      }
      for (const line of arrivals) line.remove();
      arrivals.clear();
      for (const w of Services.wm.getEnumerator("navigator:browser")) if (w !== window) try { w.TabRouter?.republishOpen?.(); } catch {}
      for (const ev of groupEvents) {
        try { window.removeEventListener(ev, bustGroups, true); } catch {}
      }
    };
    window.addEventListener("unload", cleanup, { once: true });
    try { window.addUnloadListener?.(cleanup); } catch {}
    instance.retire = cleanup;
  }


  const MOD_ID = "zz-tab-router";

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

  const startOnce = async () => {
    if (started || window[INSTANCE_KEY] !== instance) return;
    if (littleWindow(window)) { started = true; stopWaiting(); return; }
    started = true;
    stopWaiting();
    try {
      const { openRouterCache } = ChromeUtils.importESModule("chrome://sine/content/zz-tab-router/router-cache.sys.mjs");
      const { JSONFile } = ChromeUtils.importESModule("resource://gre/modules/JSONFile.sys.mjs");
      fileCache = await openRouterCache({ Services, IOUtils, PathUtils, JSONFile });
    } catch (error) { console.error("[TabRouter] Retaining legacy caches; disk store unavailable:", error); }
    if (window.closed || retired || window[INSTANCE_KEY] !== instance) return;
    try { start(); } catch (e) {
      console.error("[TabRouter] failed to start:", e);
    }
  };

  const windowReady = () => {
    try { return !!(window.gBrowserInit ?? gBrowserInit)?.delayedStartupFinished; }
    catch { return false; }
  };

  instance.retire = () => { retired = true; stopWaiting(); };
  try { window.addUnloadListener?.(() => instance.retire()); } catch {}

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
