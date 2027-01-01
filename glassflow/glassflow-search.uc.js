// ==UserScript==
// @name           Glassflow settings search
// @description    One search box above all installed mods on Sine's settings page.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  const KEY = "__zzGlassflowSearch", ROW = ".sineItemPreferenceDialogContent > [id]";
  if (window[KEY]) return;
  const pages = new Map();
  const note = (what, error) => console.error(`[Glassflow] ${what} failed:`, error);
  const CSS = `
    #zz-search { display: flex; flex-direction: column; gap: 4px; margin-block: 8px; }
    #zz-search > input { font: inherit; padding: 8px 10px; margin: 0; border: 1px solid color-mix(in srgb, CanvasText 35%, Canvas); border-radius: 8px; background: Field; color: FieldText; }
    #zz-search-results { max-height: 45vh; overflow: auto; }
    #zz-search-results h3 { margin: 10px 0 2px; font-size: 1em; }
    #zz-search-results button { display: block; width: 100%; margin: 2px 0; padding: 6px 10px; text-align: start; font: inherit; color: inherit; background: none; border: 0; border-radius: 6px; cursor: pointer; }
    #zz-search-results button:hover, #zz-search-results button:focus-visible { background: color-mix(in srgb, CanvasText 10%, transparent); }
    .zz-search-hit { outline: 2px solid AccentColor; outline-offset: 2px; }
  `;

  const textOf = row => `${row.querySelector("moz-toggle")?.label ?? ""} ${row.textContent}`;
  const nameOf = row => (row.querySelector("moz-toggle")?.label ||
    row.querySelector(".zzsettings-name, .sineItemPreferenceLabel, .separator-label")?.textContent || row.textContent).trim();

  function find(doc, words) {
    const found = [];
    for (const card of doc.querySelectorAll("#sineModsList > .sineItem")) {
      let section = "";
      const hits = [];
      for (const row of card.querySelectorAll(ROW)) {
        if (row.querySelector(".zzsettings-heading, .separator-label")) { section = row.textContent.trim(); continue; }
        const text = `${section} ${textOf(row)}`.toLowerCase();
        if (words.every(word => text.includes(word))) hits.push({ row, section });
      }
      if (hits.length) found.push({ card, title: card.querySelector(".sineItemTitle").textContent, hits });
    }
    return found;
  }

  function reveal(card, row) {
    const dialog = card.querySelector("dialog"), before = row.style.display;
    if (!dialog.open) dialog.showModal();
    row.style.display = "flex";
    row.classList.add("zz-search-hit");
    row.scrollIntoView({ block: "center" });
    row.querySelector("input, select, moz-toggle")?.focus();
    dialog.addEventListener("close", () => {
      row.classList.remove("zz-search-hit");
      if (row.style.display === "flex") row.style.display = before;
    }, { once: true });
  }

  function mount(doc, list) {
    const el = (tag, id) => { const node = doc.createElementNS("http://www.w3.org/1999/xhtml", tag); if (id) node.id = id; return node; };
    const box = el("div", "zz-search"), input = el("input"), results = el("div", "zz-search-results"), style = el("style");
    input.type = "search";
    input.placeholder = "Search mod settings";
    input.setAttribute("aria-label", "Search mod settings");
    results.setAttribute("aria-live", "polite");
    style.textContent = CSS;
    const render = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      results.replaceChildren();
      if (!words.length) return;
      const found = find(doc, words);
      if (!found.length) results.textContent = "No setting of an enabled mod matches.";
      for (const { card, title, hits } of found) {
        const heading = el("h3");
        heading.textContent = title;
        results.append(heading);
        for (const { row, section } of hits) {
          const button = el("button");
          button.type = "button";
          button.textContent = section ? `${section}: ${nameOf(row)}` : nameOf(row);
          button.addEventListener("click", () => { try { reveal(card, row); } catch (error) { note("opening a setting", error); } });
          results.append(button);
        }
      }
    };
    input.addEventListener("input", () => { try { render(); } catch (error) { note("searching settings", error); } });
    box.append(style, input, results);
    list.before(box);
    return box;
  }

  function watch(event) {
    const doc = event.target;
    if (!/^about:(preferences|settings)/.test(doc?.documentURI ?? "") || pages.has(doc)) return;
    const page = { box: null, observer: null };
    const attach = () => {
      const list = doc.getElementById("sineModsList");
      if (!list) return false;
      page.observer?.disconnect();
      page.box = mount(doc, list);
      return true;
    };
    pages.set(doc, page);
    if (!attach()) {
      page.observer = new doc.defaultView.MutationObserver(attach);
      page.observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
    doc.defaultView.addEventListener("unload", () => { page.observer?.disconnect(); pages.delete(doc); }, { once: true });
  }

  function retire() {
    window.removeEventListener("DOMContentLoaded", watch, true);
    for (const page of pages.values()) { page.observer?.disconnect(); page.box?.remove(); }
    pages.clear();
    delete window[KEY];
  }

  window[KEY] = { retire };
  window.addEventListener("DOMContentLoaded", watch, true);
  for (const browser of gBrowser.browsers) {
    try { if (browser.contentDocument) watch({ target: browser.contentDocument }); } catch (error) { note("watching an open settings page", error); }
  }
  window.addEventListener("unload", retire, { once: true });
  window.addUnloadListener?.(retire);
})();
