import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../glassflow/userChrome.css", import.meta.url), "utf8");
const names = ["a", "b", "dir", "spread", "edge-top", "edge-ring", "edge-angle", "edge-width", "ring-width", "state-glow", "sheen-level"];

test("tab state values reach the tab background only, not every descendant of the tab", () => {
  const chain = css.match(/\.tabbrowser-tab > \.tab-stack,\s*[^{]*\.tabbrowser-tab > \.tab-stack > \.tab-background \{([^}]*)\}/)?.[1];
  assert.ok(chain, "missing the tab to tab-background inherit rule");
  for (const name of names) {
    assert.match(css, new RegExp(`@property --zzg-${name} \\{[^}]*inherits: false;`), name);
    assert.ok(chain.includes(`--zzg-${name}: inherit;`), `${name} does not reach the tab background`);
  }
});
