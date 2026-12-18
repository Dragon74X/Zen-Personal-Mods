// Tab Router: switch to an already open page instead of opening a copy.
// Runs in each page's top frame. Only a real click on a link is considered:
// back/forward, reloads, form submissions, redirects and script navigation
// never pass through here. Holding Alt opens a copy as usual.
const OPEN_PAGES = "zzrouter:open-pages", PAGE_TABS = "zzrouter:page-tabs";
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi)$/i;
const YOUTUBE_NOISE = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi|t|start|feature|pp)$/i;

// Same page: address without #anchor, tracking parameters, www. or a
// trailing slash. Groupflow's folder pages use the same rule.
export function pageKey(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    let host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^(www|m)\./, ""), path = u.pathname.replace(/%[0-9a-f]{2}/gi, e => e.toUpperCase());
    let drop = TRACKING;
    // One video, however its link was written: youtu.be/ID, /watch?v=ID with a start time.
    if (host === "youtu.be") { host = "youtube.com"; const id = path.slice(1); path = "/watch"; if (id) u.searchParams.set("v", id); }
    if (host === "youtube.com" || host === "music.youtube.com") drop = YOUTUBE_NOISE;
    const query = [...u.searchParams].filter(([k]) => !drop.test(k)).sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0);
    const search = query.length ? "?" + new URLSearchParams(query).toString() : "";
    // Hash-based applications put the destination path after #/ or #!/.
    const route = /^#!?\//.test(u.hash) ? u.hash : "";
    return host + (u.port ? ":" + u.port : "") + (path.replace(/\/+$/, "") || "") + search + route;
  } catch { return null; }
}

// Who made this page, read from the page itself when Tab Router asks: works
// for any site, signed in or age-gated, with no request of its own. Only
// inert markup is read (structured data, meta and link tags); every value is
// bounded here and checked again by the parent, which treats it as untrusted.
const MAX = 500;
const text = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX) : "";
// Structured data gives a value, or a list of them.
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
    try { authorsFromJSON(JSON.parse(raw), authors, types); } catch {}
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

// Zen's own link clicks (Glance, split view and, from 1.25, Little Zen) each
// use a modifier set chosen in its settings, e.g. "alt" or "ctrl+alt". A click
// holding exactly one of those sets belongs to Zen, whichever actor hears it first.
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

export class ZzRouterLinksChild extends JSWindowActorChild {
  receiveMessage(message) {
    if (message.name !== "ZzRouter:Meta") return null;
    try { return this.document ? readMeta(this.document) : null; } catch { return null; }
  }
  handleEvent(event) {
    // Middle-clicks never reach this listener; Tab Router checks them in the
    // parent, where Firefox opens the new tab, before the tab exists. Alt
    // opens a deliberate copy and Shift a new window.
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey) return;
    if ((event.ctrlKey || event.metaKey) && zenTakesClick(event)) return;
    const link = event.composedPath().find(node =>
      (node?.localName === "a" || node?.localName === "area") && typeof node.href === "string" && node.href);
    if (!link || link.hasAttribute("download")) return;
    if (this.document.sandboxFlags || this.browsingContext.sandboxFlags) return;
    const target = (link.target || this.document.querySelector?.("base[target]")?.target || "_self").toLowerCase();
    // Named frames/windows and explicit opener relationships belong to Firefox.
    if (!["_self", "_blank", "_top", "_parent"].includes(target) ||
        link.relList?.contains("opener") ||
        (link.hasAttribute("ping") && Services.prefs.getBoolPref("browser.send_pings", false))) return;
    const href = link.href, key = pageKey(href);
    if (!key || key === pageKey(this.document.documentURI)) return;   // same page, #anchor or not a web page
    const attrs = this.browsingContext.originAttributes || {};
    // A private window's pages are listed apart ("p" keys): a link here only
    // ever matches a page open in the same kind of window.
    const ctx = (attrs.privateBrowsingId ? "p" : "") + (attrs.userContextId || 0);
    const any = (attrs.privateBrowsingId ? "p" : "") + "*";
    const newTab = event.ctrlKey || event.metaKey || target === "_blank";
    let open = null, pageTabs = null;
    try { open = Services.cpmm.sharedData.get(OPEN_PAGES); pageTabs = Services.cpmm.sharedData.get(PAGE_TABS); } catch {}
    // Open in this container, or in any other.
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
    } catch { return; }   // Actor teardown leaves the original event with Firefox.
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}
