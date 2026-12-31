const OPEN_PAGES = "zzrouter:open-pages", PAGE_TABS = "zzrouter:page-tabs";

const warned = new Set();
const warnOnce = (what, error) => { if (!warned.has(what)) { warned.add(what); console.warn(`[Tab Router] ${what} failed:`, error); } };
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi)$/i;
const YOUTUBE_NOISE = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi|t|start|feature|pp)$/i;

export function pageKey(url) {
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

const MAX = 500;
const text = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX) : "";
const first = value => [].concat(value || [])[0];
function authorsFromJSON(node, out, types, depth = 0) {
  if (!node || typeof node !== "object" || depth > 6 || out.length > 8) return;
  if (Array.isArray(node)) { for (const item of node) authorsFromJSON(item, out, types, depth + 1); return; }
  if (depth <= 2 && types.length < 20) for (const type of [].concat(node["@type"] || [])) if (typeof type === "string") types.push(text(type));
  for (const field of ["author", "creator"]) {
    for (const who of [].concat(node[field] || [])) {
      if (typeof who === "string") out.push({ name: text(who), url: "" });
      else if (who && typeof who === "object") {
        const image = first(who.image);
        out.push({ name: text(who.name || who.alternateName), url: text(who.url || who["@id"] || first(who.sameAs)),
          image: text(typeof image === "string" ? image : image?.url) });
      }
    }
  }
  for (const value of Object.values(node)) if (value && typeof value === "object") authorsFromJSON(value, out, types, depth + 1);
}
function readMeta(doc) {
  const meta = name => text(doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content"));
  const href = selector => { const el = doc.querySelector(selector); return el ? text(el.href || el.getAttribute("content") || "") : ""; };
  const authors = [], types = [];
  for (const script of [...doc.querySelectorAll('script[type="application/ld+json"]')].slice(0, 12)) {
    const raw = script.textContent;
    if (!raw || raw.length > 200000) continue;
    try { authorsFromJSON(JSON.parse(raw), authors, types); } catch (error) { if (!(error instanceof SyntaxError)) warnOnce("reading a page's author data", error); }
  }
  for (const el of [...doc.querySelectorAll('[itemprop~="author"], [itemprop~="creator"]')].slice(0, 4)) {
    const link = el.matches("a[href], link[href]") ? el : el.querySelector('[itemprop~="url"][href], [itemprop~="url"][content], a[href], link[href]');
    const name = el.querySelector('[itemprop~="name"]');
    authors.push({ name: text(name?.getAttribute("content") || name?.textContent || (el.matches("a") ? el.textContent : "")),
      url: text(link?.href || link?.getAttribute("content") || "") });
  }
  for (const el of [...doc.querySelectorAll("[itemtype]")].slice(0, 6)) {
    const type = /schema\.org\/(\w+)/.exec(el.getAttribute("itemtype") || "")?.[1];
    if (type && types.length < 20) types.push(type);
  }
  const rel = doc.querySelector('a[rel~="author"][href], link[rel~="author"][href]');
  if (rel) authors.push({ name: text(rel.textContent || rel.getAttribute("title")), url: text(rel.href) });
  const named = meta("author") || meta("article:author");
  if (named) authors.push(/^https?:/i.test(named) ? { name: "", url: named } : { name: named, url: "" });
  return {
    url: text(doc.documentURI), title: text(doc.title),
    siteName: meta("og:site_name"), ogTitle: meta("og:title"), ogImage: meta("og:image"), ogType: meta("og:type"),
    canonical: href('link[rel="canonical"]') || meta("og:url"),
    oembed: href('link[type="application/json+oembed"]'),
    touchIcon: href('link[rel~="apple-touch-icon"]'),
    twitterCreator: meta("twitter:creator"),
    authors: authors.filter(a => a.name || a.url).slice(0, 8), types,
  };
}

const ZEN_LINK_ACTIONS = ["zen.glance.activation-method", "zen.splitView.link-activation-method",
  "zen.little-window.link-activation-method"];
const MODIFIERS = ["ctrl", "alt", "shift", "meta"];
function zenTakesClick(event) {
  let accel = "ctrl";
  try { if (Services.appinfo.OS === "Darwin") accel = "meta"; } catch {}
  return ZEN_LINK_ACTIONS.some(name => {
    let value = "";
    try { value = Services.prefs.getStringPref(name, ""); } catch {}
    const wanted = new Set(value.split("+").map(n => n.trim().toLowerCase()).filter(Boolean).map(n => n === "accel" ? accel : n));
    if (!wanted.size || [...wanted].some(n => !MODIFIERS.includes(n))) return false;
    return MODIFIERS.every(n => !!event[`${n}Key`] === wanted.has(n));
  });
}

function sameSection(source, href, control) {
  try {
    const a = new URL(source), b = new URL(href);
    if (a.origin !== b.origin || !/^https?:$/.test(a.protocol)) return false;
    const route = u => /^#!?\//.test(u.hash) ? u.hash : "";
    if (route(a) !== route(b)) return false;
    const path = u => u.pathname.replace(/\/+$/, "");
    const base = p => p.replace(/^(.*\/\d+)\/(?:overview|description|files|images|videos|posts|comments|discussion|bugs|logs|stats|changelog|versions|reviews|details|articles|docs)$/i, "$1");
    if (control) return true;
    if (base(path(a)) !== base(path(b))) return false;
    const params = u => {
      const q = new URLSearchParams(u.search);
      for (const k of [...q.keys()]) if (/^(?:tab|subtab|section|panel|view|activeTab|utm_[a-z]+|fbclid|gclid|msclkid)$/i.test(k)) q.delete(k);
      q.sort();
      return q.toString();
    };
    return params(a) === params(b);
  } catch { return false; }
}

export class ZzRouterLinksChild extends JSWindowActorChild {
  receiveMessage(message) {
    if (message.name !== "ZzRouter:Meta") return null;
    try { return this.document ? readMeta(this.document) : null; } catch { return null; }
  }
  handleEvent(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey) return;
    if ((event.ctrlKey || event.metaKey) && zenTakesClick(event)) return;
    const link = event.composedPath().find(node =>
      (node?.localName === "a" || node?.localName === "area") && typeof node.href === "string" && node.href);
    if (!link || link.hasAttribute("download")) return;
    if (this.document.sandboxFlags || this.browsingContext.sandboxFlags) return;
    const target = (link.target || this.document.querySelector?.("base[target]")?.target || "_self").toLowerCase();
    if (!["_self", "_blank", "_top", "_parent"].includes(target) ||
        link.relList?.contains("opener") ||
        (link.hasAttribute("ping") && Services.prefs.getBoolPref("browser.send_pings", false))) return;
    const href = link.href, key = pageKey(href);
    if (!key || key === pageKey(this.document.documentURI)) return;
    const attrs = this.browsingContext.originAttributes || {};
    const ctx = (attrs.privateBrowsingId ? "p" : "") + (attrs.userContextId || 0);
    const any = (attrs.privateBrowsingId ? "p" : "") + "*";
    const newTab = event.ctrlKey || event.metaKey || target === "_blank";
    let open = null, pageTabs = null;
    try { open = Services.cpmm.sharedData.get(OPEN_PAGES); pageTabs = Services.cpmm.sharedData.get(PAGE_TABS); } catch {}
    if (!newTab && sameSection(this.document.documentURI, href, link.closest?.('[role="tab"], [role="tablist"], [data-toggle="tab"], [data-bs-toggle="tab"]'))) return;
    let name;
    if (open?.has?.(`${ctx}|${key}`) || open?.has?.(`${any}|${key}`)) name = "ZzRouter:SwitchTo";
    else if (!newTab && pageTabs?.has?.(this.browsingContext.browserId)) name = "ZzRouter:OpenFromPage";
    else return;
    try {
      const referrer = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
      referrer.initWithElement(link);
      const { E10SUtils } = ChromeUtils.importESModule("resource://gre/modules/E10SUtils.sys.mjs");
      this.sendAsyncMessage(name, { href, newTab,
        ...(this.document.policyContainer && { policyContainer: E10SUtils.serializePolicyContainer(this.document.policyContainer) }),
        referrerInfo: E10SUtils.serializeReferrerInfo(referrer),
        background: newTab && (event.ctrlKey || event.metaKey ? Services.prefs.getBoolPref("browser.tabs.loadInBackground", true)
          : Services.prefs.getBoolPref("browser.tabs.loadDivertedInBackground", false)) });
    } catch { return; }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}
