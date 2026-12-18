import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

const groupflow = await readFile(new URL("../groupflow/groupflow.uc.js", import.meta.url), "utf8");
const router = await readFile(new URL("../tab-router/tab-router.uc.js", import.meta.url), "utf8");

function node(attrs = {}, extra = {}) {
  const a = new Map(Object.entries(attrs));
  return { isConnected: true, closing: false, matches: () => true, closest: () => null,
    getAttribute: k => a.get(k) ?? null, hasAttribute: k => a.has(k), setAttribute: (k, v) => a.set(k, String(v)),
    removeAttribute: k => a.delete(k), toggleAttribute: (k, on = !a.has(k)) => { if (on) a.set(k, ""); else a.delete(k); return on; }, ...extra };
}
// Groupflow's folder pages, run with their tabs and groups. A group's tabs
// include its subfolders' tabs, as Zen's do.
function folderPages(tabs, groups, TabRouter = null, removeTab = () => {}, browser = {}) {
  const inside = (t, g) => { for (let p = t.group; p; p = p.group) if (p === g) return true; return false; };
  for (const g of groups) Object.defineProperty(g, "tabs", { get: () => tabs.filter(t => inside(t, g)) });
  const start = groupflow.indexOf("  const PAGE_KEY =");
  const source = groupflow.slice(start, groupflow.indexOf("\n  }\n", groupflow.indexOf("  function startFolderPages() {")) + 4);
  const frames = [], events = [];
  let progress = null;
  const ctx = vm.createContext({ URL, URLSearchParams, console, PREFIX: "zzgroup.", bool: (_k, d) => d,
    readGroupData: () => null, writeGroupData() {}, isCopy: () => false,
    SessionStore: { getCustomTabValue: () => "", setCustomTabValue() {}, deleteCustomTabValue() {},
      getTabState: t => t.state ?? "{}", setTabState: (t, state) => { t.state = state; } },
    ChromeUtils: { importESModule: () => ({ E10SUtils: { serializePrincipal: () => "principal" } }) },
    Services: { prefs: { addObserver() {}, removeObserver() {} }, io: { newURI: spec => ({ spec }) },
      scriptSecurityManager: { getSystemPrincipal: () => "system", createContentPrincipal: () => ({}) } }, CustomEvent: class { constructor(type) { this.type = type; } },
    requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
    document: { querySelectorAll: () => groups },
    gBrowser: { ...browser, tabs, removeTab, addTabsProgressListener: listener => { progress = listener; },
      getTabForBrowser: browser => tabs.find(t => t.linkedBrowser === browser) },
    window: { Groupflow: {}, TabRouter, addEventListener() {}, removeEventListener() {}, dispatchEvent: event => events.push(event.type) } });
  const headerClick = vm.runInContext(source + "\nstartFolderPages();\npageHeaderClick", ctx);
  return { events, progress, headerClick, gBrowser: ctx.gBrowser, groupflow: ctx.window.Groupflow, settle: () => { while (frames.length) frames.shift()(); } };
}
const tabAt = (spec, extra = {}) => node(extra.attrs, { linkedBrowser: { currentURI: { spec } }, ...extra });
// A left click on a folder's name, and on its icon.
const nameClick = group => ({ button: 0, defaultPrevented: false, clientX: 0, clientY: 0, preventDefault() {}, stopImmediatePropagation() {},
  target: { closest: sel => (sel === ".tab-group-label-container" ? { parentElement: group, querySelector: () => null } : null) } });
const iconClick = group => ({ ...nameClick(group),
  target: { closest: sel => (sel === ".tab-group-label-container" ? { parentElement: group, querySelector: () => null } :
    sel === ".zzgf-icon, .tab-group-folder-icon" ? {} : null) } });

test("Folder pages treat an address as the same page without anchors, tracking, www. or a trailing slash", () => {
  const ctx = vm.createContext({ URL, URLSearchParams });
  vm.runInContext(groupflow.slice(groupflow.indexOf("  const TRACKING ="), groupflow.indexOf("  function startFolderPages()")) + "\nthis.pageKey = pageKey;", ctx);
  const same = (a, b) => assert.equal(ctx.pageKey(a), ctx.pageKey(b), `${a} ~ ${b}`);
  same("https://www.youtube.com/@creator/", "https://youtube.com/@creator#about");
  same("https://www.nexusmods.com/games/crimsondesert?utm_source=x&fbclid=1", "https://nexusmods.com/games/crimsondesert");
  same("https://youtu.be/abc?si=share", "https://youtu.be/abc");
  assert.notEqual(ctx.pageKey("https://www.youtube.com/watch?v=a"), ctx.pageKey("https://www.youtube.com/watch?v=b"), "real query parameters still count");
  assert.notEqual(ctx.pageKey("https://music.youtube.com/"), ctx.pageKey("https://youtube.com/"), "subdomains are different sites");
  assert.equal(ctx.pageKey("about:blank"), null);
  assert.equal(ctx.pageKey("not a url"), null);
});

test("Tab Router gives each level its page: site, subdomain, channel, game, author or section", () => {
  const ctx = vm.createContext({
    hostOf: tab => tab.host,
    baseDomain: host => host.split(".").slice(-2).join("."),
    domainName: base => base.split(".")[0].replace(/^\w/, c => c.toUpperCase()),
    prettify: seg => seg.replace(/^\w/, c => c.toUpperCase()),
  });
  vm.runInContext(router.slice(router.indexOf("  function levelPages(tab, parts) {"), router.indexOf("  const canCreateGroups = () =>")) + "\nthis.levelPages = levelPages;", ctx);
  const pages = (host, parts) => JSON.parse(JSON.stringify(ctx.levelPages({ host }, parts)));
  assert.deepEqual(pages("www.youtube.com", ["Youtube", { key: "https://www.youtube.com/@creator", label: "Creator" }]),
    ["https://youtube.com/", "https://www.youtube.com/@creator"]);
  assert.deepEqual(pages("music.youtube.com", ["Youtube", "Music", { key: "https://music.youtube.com/channel/x", label: "Artist" }]),
    ["https://youtube.com/", "https://music.youtube.com/", "https://music.youtube.com/channel/x"]);
  assert.deepEqual(pages("www.nexusmods.com", ["Nexusmods", { key: "https://www.nexusmods.com/games/crimsondesert", label: "Crimson Desert" },
    { key: "https://www.nexusmods.com/profile/author", label: "Author" }]),
    ["https://nexusmods.com/", "https://www.nexusmods.com/games/crimsondesert", "https://www.nexusmods.com/profile/author"]);
  // A search engine's folder opens its search, not the company's front page.
  assert.deepEqual(pages("search.brave.com", ["Brave", "Search"]), ["https://search.brave.com/", "https://search.brave.com/"]);
  assert.deepEqual(pages("brave.com", ["Brave"]), ["https://search.brave.com/"], "even from the company's own pages");
  assert.deepEqual(pages("www.google.com", ["Google"]), ["https://google.com/"], "an engine searching on its front page keeps it");
  assert.deepEqual(pages("github.com", ["Dev", "Work"]), [null, null], "a rule's own group names have no page");
  assert.deepEqual(pages("github.com", [{ key: "", label: "No key" }]), [null]);
});

test("A folder's page tab is hidden from the moment it is marked, and stays its page when the site moves on", () => {
  const group = node({ "data-zzrouter-page": "https://www.example.com/" }, { id: "g1" });
  const other = tabAt("https://example.com/more", { group }), tabs = [other];
  let page = null;
  const f = folderPages(tabs, [group], { openPage: url => { page = tabAt(url, { group }); tabs.push(page); return page; } });
  assert.ok(!other.hasAttribute("zzgf-page-of") && !other.hasAttribute("zzgf-page-tab"), "a member on another page is not the page tab");
  assert.equal(f.groupflow.openFolderPage(group), true, "Tab Router opens the page");
  assert.equal(page.getAttribute("zzgf-page-of"), "g1");
  assert.ok(page.hasAttribute("zzgf-page-tab"), "hidden as soon as it is marked, before the next frame");
  assert.ok(f.events.includes("GroupflowPageTabs"), "and Tab Router hears of it");
  f.settle();
  page.linkedBrowser.currentURI.spec = "https://example.com/elsewhere";
  f.progress.onLocationChange(page.linkedBrowser, { isTopLevel: true }, null, { spec: page.linkedBrowser.currentURI.spec });
  f.settle();
  assert.equal(page.getAttribute("zzgf-page-of"), "g1", "the site moving on does not release it");
  assert.ok(page.hasAttribute("zzgf-page-tab"), "and it never shows as a row");
  assert.equal(f.groupflow.folderPage(group), "https://www.example.com/", "and the folder keeps its page");
});

test("A login redirect cannot replace the start URL and the selected folder icon returns home", () => {
  const home = "https://example.com/start";
  const group = node({ "data-zzrouter-page": home }, { id: "login" });
  const tabs = [], page = tabAt("about:blank", { group, selected: true });
  const f = folderPages(tabs, [group], { openPage() { tabs.push(page); return page; } });
  assert.equal(f.groupflow.openFolderPage(group), true);
  page.linkedBrowser.currentURI.spec = "https://login.example.com/signin";
  f.progress.onLocationChange(page.linkedBrowser, { isTopLevel: true }, null, page.linkedBrowser.currentURI);
  f.settle();
  assert.equal(f.groupflow.folderPage(group), home);
  const loads = [];
  page.linkedBrowser.loadURI = uri => { loads.push(uri.spec); page.linkedBrowser.currentURI = uri; };
  assert.equal(f.headerClick(iconClick(group)), true);
  assert.equal(f.headerClick(iconClick(group)), false);
  assert.deepEqual(loads, [home]);
});

test("A Favorite showing a folder's page never stands for the folder", () => {
  const group = node({ "data-zzrouter-page": "https://www.nexusmods.com/" }, { id: "g2" });
  const favorite = tabAt("https://nexusmods.com/", { group: null, pinned: true, attrs: { "zen-essential": "true" } });
  const member = tabAt("https://other.example/", { group });
  let opened = null;
  const f = folderPages([favorite, member], [group], { openPage: url => opened = tabAt(url, { group }) });
  assert.ok(!favorite.hasAttribute("zzgf-page-of") && !favorite.hasAttribute("zzgf-page-tab"));
  assert.ok(!member.hasAttribute("zzgf-page-tab"));
  assert.ok(group.hasAttribute("zzgf-has-page") && !member.hasAttribute("zzgf-page-of"), "the folder has no page tab yet");
  assert.equal(f.groupflow.openFolderPage(group), true);
  assert.ok(opened, "opening the folder's page opens its own tab, not the Favorite");
});

// YouTube's top-level folder in a space with a container: its tabs are all
// in creator subfolders, signed in to container 6, like the Favorite. Its
// page tab, when given, is in container `page`; `before` puts a tab of that
// container ahead of the others, in a subfolder of its own.
function youtubeFolder({ page = null, selected = false, before = null } = {}) {
  const top = node({ "data-zzrouter-page": "https://youtube.com/" }, { id: "yt" });
  const creator = node({}, { id: "creator", group: top }), old = node({}, { id: "old", group: top });
  const tabs = [tabAt("https://www.youtube.com/watch?v=x", { group: creator, attrs: { usercontextid: "6" } })];
  const opened = [], closed = [];
  if (before) tabs.unshift(tabAt("https://www.youtube.com/watch?v=old", { group: old, attrs: { usercontextid: before } }));
  if (page) tabs.unshift(tabAt("https://www.youtube.com/", { group: top, selected, attrs: { usercontextid: page, "zzgf-page-of": "yt" } }));
  const f = folderPages(tabs, [top, creator, old], { openPage: (url, group, ctx) => {
    opened.push(ctx);
    const t = tabAt(url, { group, attrs: { usercontextid: String(ctx) } });
    tabs.push(t);
    return t;
  } }, t => { closed.push(t); tabs.splice(tabs.indexOf(t), 1); });
  return { f, top, tabs, opened, closed, page: page && tabs[0] };
}

test("A folder holding only subfolders opens its page in their container, and replaces a page tab left in another", () => {
  let s = youtubeFolder();
  assert.equal(s.f.groupflow.openFolderPage(s.top), true);
  assert.deepEqual(s.opened, [6], "opened in the subfolders' container, where the site is signed in, not in none");

  s = youtubeFolder({ page: "0" });
  assert.ok(s.page.hasAttribute("zzgf-page-tab"), "an earlier version's page tab, in no container");
  assert.equal(s.f.groupflow.openFolderPage(s.top), true);
  assert.deepEqual(s.closed, [s.page], "it closes for real (a page tab's close is otherwise only an unload)");
  assert.ok(!s.page.hasAttribute("zzgf-page-of") && !s.page.hasAttribute("zzgf-page-tab"));
  assert.deepEqual(s.opened, [6], "and the page opens again in the folder's container");

  s = youtubeFolder({ page: "6" });
  assert.equal(s.f.groupflow.openFolderPage(s.top), true);
  assert.equal(s.f.gBrowser.selectedTab, s.page, "a page tab in the folder's container is simply shown");
  assert.deepEqual([s.closed, s.opened], [[], []]);
});

test("Clicking the icon replaces a stray page tab even while it is selected, and folds on a good one", () => {
  // Session restore selects the page tab an earlier version left in no
  // container: the click replaces it rather than folding the folder.
  let s = youtubeFolder({ page: "0", selected: true });
  assert.equal(s.f.headerClick(nameClick(s.top)), false, "the name always folds");
  assert.deepEqual([s.closed, s.opened], [[], []]);
  assert.equal(s.f.headerClick(iconClick(s.top)), true, "the icon is the folder's page, not a fold");
  assert.deepEqual([s.closed, s.opened], [[s.page], [6]], "the signed-out tab closes and the page opens in the folder's container");

  s = youtubeFolder({ page: "6", selected: true });
  assert.equal(s.f.headerClick(iconClick(s.top)), false, "on the folder's page, the click folds as usual");
  assert.deepEqual([s.closed, s.opened], [[], []]);
});

test("A page tab sharing its container with another of the folder's tabs is kept", () => {
  // Tab Router keeps the container of a tab with session state, so a folder
  // can mix containers: a no-container tab with history, refiled ahead of
  // the rest, sets the folder's container, yet the signed-in page tab stays.
  const s = youtubeFolder({ page: "6", before: "0" });
  assert.equal(s.f.groupflow.openFolderPage(s.top), true);
  assert.deepEqual([s.closed, s.opened], [[], []], "nothing closes or opens");
  assert.equal(s.f.gBrowser.selectedTab, s.page, "the page tab is shown");
  s.page.selected = true;
  assert.equal(s.f.headerClick(iconClick(s.top)), false, "and clicking the icon on it folds");
  assert.deepEqual(s.closed, []);
});

test("A folder whose page is also a Favorite opens its own tab; the Favorite is never the folder's", () => {
  const fn = name => router.slice(router.indexOf(`  function ${name}(`), router.indexOf("\n  }\n", router.indexOf(`  function ${name}(`)) + 4);
  const group = { isConnected: true, closest: () => ({ id: "ws" }), getAttribute: () => null };
  const tab = (id, url, attrs = []) => ({ id, url, closing: false, linkedBrowser: {}, group: null, pinned: false,
    hasAttribute: a => attrs.includes(a), getAttribute: () => "ws" });
  const favorite = tab("fav", "https://www.nexusmods.com/", ["zen-essential"]);
  const loose = tab("loose", "https://other.example/");
  const copies = new Map(), switched = [], added = [];
  const ctx = vm.createContext({
    tabs: [favorite, loose], copies, switched, added, group,
    eligibleTab: t => !t.closing, contextOf: () => 0, tabURL: t => t.url, switchOn: () => true,
    pageKey: u => u.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, ""),
    copyAllowed: () => copies, COPY_MS: 10000, switchTo: t => switched.push(t.id), note: () => {}, kindOf: () => "", window: {},
    Services: { scriptSecurityManager: { getSystemPrincipal: () => ({}) } },
    gBrowser: { addTab(url) { const t = { id: "new", url, group }; added.push(t); return t; } },
  });
  vm.runInContext(`function* allWindowTabs() { yield* tabs; }\nconst firstKeys = new WeakMap();\n${fn("keyOf")}\n${fn("openTabFor")}\n${fn("allowCopy")}\n${fn("openPage")}\nthis.openPage = openPage;`, ctx);
  const opened = ctx.openPage("https://nexusmods.com", group, 0);
  assert.equal(opened.id, "new", "a new tab in the folder, not the Favorite");
  assert.deepEqual(switched, ["new"]);
  assert.ok(copies.has("0|nexusmods.com"), "the new-tab check lets the folder's own tab load");
});

test("Closing a tab never lands on a folder's hidden page tab, unless nothing else is left", () => {
  const make = withOther => {
    const top = node({ "data-zzrouter-page": "https://youtube.com/" }, { id: "yt" });
    const page = tabAt("https://www.youtube.com/", { group: top, attrs: { "zzgf-page-of": "yt" } });
    const video = tabAt("https://www.youtube.com/watch?v=x", { group: top }), other = tabAt("https://other.example/");
    const tabs = withOther ? [page, video, other] : [page, video];
    // Zen's own choice: the first other tab not excluded.
    const native = function (tab, exclude = []) { return tabs.find(t => t !== tab && !exclude.includes(t)) || null; };
    const f = folderPages(tabs, [top], null, () => {}, { _findTabToBlurTo: native });
    f.settle();
    return { f, page, video, other };
  };
  let s = make(true);
  assert.ok(s.page.hasAttribute("zzgf-page-tab"));
  assert.equal(s.f.gBrowser._findTabToBlurTo(s.video), s.other, "the next real tab, not the page");
  s = make(false);
  assert.equal(s.f.gBrowser._findTabToBlurTo(s.video), s.page, "the page when it is all that is left");
});

test("Closing the page you are on closes its folder when the folder holds nothing else; otherwise it only unloads", () => {
  const make = ({ withOther = false, selected = true } = {}) => {
    const top = node({ "data-zzrouter-page": "https://youtube.com/" }, { id: "yt" });
    const page = tabAt("https://www.youtube.com/", { group: top, selected, attrs: { "zzgf-page-of": "yt" } });
    const loose = tabAt("https://other.example/");
    const tabs = withOther ? [page, tabAt("https://www.youtube.com/watch?v=x", { group: top }), loose] : [page, loose];
    const removedGroups = [], removed = [], discarded = [];
    const f = folderPages(tabs, [top], null, t => removed.push(t), {
      removeTabGroup: (g, options) => removedGroups.push([g, options]), discardBrowser: t => discarded.push(t),
      _findTabToBlurTo: tab => tabs.find(t => t !== tab && !t.hasAttribute("zzgf-page-tab")) || null });
    f.settle();
    return { f, top, page, removedGroups, removed, discarded };
  };
  let s = make();
  s.f.gBrowser.removeTab(s.page);
  assert.equal(s.removedGroups.length, 1, "the empty folder closes");
  assert.equal(s.removedGroups[0][0], s.top);
  assert.equal(s.removedGroups[0][1].isUserTriggered, true, "kept among recently closed groups");
  s = make({ withOther: true });
  s.f.gBrowser.removeTab(s.page);
  assert.deepEqual([s.removedGroups.length, s.removed.length], [0, 0], "a folder with another tab stays");
  s = make({ selected: false });
  s.f.gBrowser.removeTab(s.page);
  assert.equal(s.removedGroups.length, 0, "closing it alone in the background only unloads");
});

test("Reselecting a folder home while its session is being saved prevents a late discard", async () => {
  const group = node({ "data-zzrouter-page": "https://example.org/" }, { id: "home" });
  const page = tabAt("https://example.org/", { group, selected: false });
  const saved = Promise.withResolvers();
  let discarded = 0;
  const f = folderPages([page], [group], null, () => {}, {
    prepareDiscardBrowser: () => saved.promise, discardBrowser: () => discarded++,
  });
  f.settle();
  f.gBrowser.removeTab(page);
  page.selected = true;
  saved.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discarded, 0);
});

test("Closing several tabs at once closes a folder they empty, page and all; a folder keeping a tab keeps its page", () => {
  const top = node({ "data-zzrouter-page": "https://youtube.com/" }, { id: "yt" });
  const busy = node({ "data-zzrouter-page": "https://other.example/" }, { id: "busy" });
  const page = tabAt("https://www.youtube.com/", { group: top, attrs: { "zzgf-page-of": "yt" } });
  const video = tabAt("https://www.youtube.com/watch?v=x", { group: top });
  const busyPage = tabAt("https://other.example/", { group: busy, attrs: { "zzgf-page-of": "busy" } });
  const kept = tabAt("https://other.example/kept", { group: busy, selected: true });
  const tabs = [page, video, busyPage, kept];
  const removed = [], discarded = [];
  const f = folderPages(tabs, [top, busy], null, t => removed.push(t), { discardBrowser: t => discarded.push(t),
    _findTabToBlurTo: () => null, removeTabGroup() {},
    // Firefox's removeTabs closes each in turn through removeTab.
    removeTabs(list) { for (const t of list) this.removeTab(t); } });
  f.settle();
  f.gBrowser.removeTabs([page, video, busyPage]);
  assert.deepEqual(removed, [page, video], "the emptied folder's page closes with its tabs");
  assert.deepEqual(discarded, [busyPage], "a folder that keeps a tab only unloads its page");
});

test("Closing a folder's last tab lands on the folder's page, not a tab elsewhere", () => {
  const top = node({ "data-zzrouter-page": "https://youtube.com/" }, { id: "yt" });
  const page = tabAt("https://www.youtube.com/", { group: top, attrs: { "zzgf-page-of": "yt" } });
  const a = tabAt("https://www.youtube.com/watch?v=a", { group: top, selected: true });
  const b = tabAt("https://www.youtube.com/watch?v=b", { group: top });
  const elsewhere = tabAt("https://other.example/");
  const tabs = [page, a, b, elsewhere];
  const native = function (tab, exclude = []) { return [elsewhere, b, a, page].find(t => t !== tab && !exclude.includes(t)) || null; };
  const f = folderPages(tabs, [top], null, () => {}, { _findTabToBlurTo: native });
  f.settle();
  assert.equal(f.gBrowser._findTabToBlurTo(a), elsewhere, "with another tab left, the usual choice (never the page)");
  b.closing = true;
  assert.equal(f.gBrowser._findTabToBlurTo(a), page, "the last one: the folder's page");
});


test("An unavailable replacement preserves the folder's existing page tab", () => {
  const group = node({}, { id: "keep", group: null });
  group.setAttribute("data-zzrouter-page", "https://example.com/");
  const old = tabAt("https://example.com/", { group, attrs: { usercontextid: "1", "zzgf-page-of": "keep" } });
  const other = tabAt("https://example.com/article", { group, attrs: { usercontextid: "2" } });
  const f = folderPages([old, other], [group], { openPage: () => null }, () => assert.fail("existing page closed"));
  assert.equal(f.groupflow.openFolderPage(group), false);
  assert.equal(old.getAttribute("zzgf-page-of"), "keep");
});

test("An unloaded folder page left on another address goes home with one load, not two", () => {
  const home = "https://example.com/start";
  const group = node({ "data-zzrouter-page": home }, { id: "away" });
  const page = tabAt("about:blank", { group, attrs: { pending: "", "zzgf-page-of": "away" }, selected: false,
    state: JSON.stringify({ index: 2, entries: [{ url: home }, { url: "https://example.com/elsewhere" }] }) });
  const forgotten = [];
  const current = t => { const s = JSON.parse(t.state); return s.entries[s.index - 1].url; };
  const tabs = [page];
  const f = folderPages(tabs, [group], { tabURL: t => current(t), forgetURL: t => forgotten.push(t) });
  const loads = [];
  page.linkedBrowser.loadURI = uri => loads.push(uri.spec);
  assert.ok(f.groupflow.openFolderPage(group));
  assert.equal(f.gBrowser.selectedTab, page);
  assert.equal(current(page), home, "selecting it restores home, the last entry of its saved history");
  assert.deepEqual(loads, [], "nothing loaded over the restore");
  assert.equal(JSON.parse(page.state).entries.length, 3, "its history is kept");
  assert.deepEqual(forgotten, [page], "Tab Router drops the address it had read");
});
