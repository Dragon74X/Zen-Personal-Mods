import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

const source = await readFile(new URL("../tab-router/tab-router.uc.js", import.meta.url), "utf8");

test("Always file this site here adds its own rule first and removes only that rule", () => {
  const body = source.slice(source.indexOf("  function folderPath("), source.indexOf("  function toggleLock("));
  let text = "github.com > Dev ; youtube.com > Watch";
  const rules = () => text.split(/[;\n]/).filter(e => e.includes(">")).map(e => {
    const [domains, group] = e.split(">");
    return { domains: domains.split(",").map(d => d.trim()), group: group.trim() };
  });
  const group = { label: "Play", parentElement: null };
  const ctx = vm.createContext({ P: "zzrouter.", SEP: () => " / ", rules, rulesText: () => text, hostOf: () => "www.youtube.com",
    toast: () => {}, Services: { prefs: { setStringPref: (_, v) => { text = v; } } } });
  vm.runInContext(body + "\nthis.toggleSiteRule = toggleSiteRule; this.siteRule = siteRule;", ctx);
  ctx.toggleSiteRule({ group });
  assert.equal(text, "youtube.com > Play\ngithub.com > Dev\nyoutube.com > Watch");
  assert.ok(ctx.siteRule({ group }).on);
  ctx.toggleSiteRule({ group });
  assert.equal(text, "github.com > Dev\nyoutube.com > Watch", "the rule that was there before works again");
  text = "youtube.com, vimeo.com > Play";
  assert.ok(ctx.siteRule({ group }).shared);
  ctx.toggleSiteRule({ group });
  assert.equal(text, "youtube.com, vimeo.com > Play");
});
