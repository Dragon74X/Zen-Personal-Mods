import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';

const root = new URL('../', import.meta.url);
const css = await readFile(new URL('iconflow/userChrome.css', root), 'utf8');
const glass = await readFile(new URL('glassflow/userChrome.css', root), 'utf8');
const rule = selector => {
  const start = css.indexOf(selector + ' {');
  assert.ok(start >= 0, 'missing rule: ' + selector);
  const body = css.slice(start + selector.length + 2, css.indexOf('}', start));
  return Object.fromEntries(body.split(';').map(d => d.trim()).filter(Boolean)
    .map(d => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
};
const FAVORITE_MINUS = ':root .tabbrowser-tab[zen-essential] > .tab-stack > .tab-content > .tab-reset-button';
const FAVORITE_PAINT = ':root .tabbrowser-tab[zen-essential] .tab-reset-button[zzicon-motion="image"]:not(#zzicon-own)';

test('a Favorite minus shown by a theme takes no slot beside the Favorite icon', () => {
  assert.deepEqual(rule(FAVORITE_MINUS), {position: 'absolute !important'});
});

test('the Favorite Morph minus repeats the shared strip paint at ID weight', () => {
  const shared = rule(':root [zzicon-motion="image"],\n:root [zzicon-motion="before"]::before');
  const favorite = rule(FAVORITE_PAINT);
  assert.deepEqual(Object.keys(favorite).sort(), ['background-clip', 'background-image', 'background-origin', 'background-position', 'background-repeat', 'background-size']);
  for (const [property, value] of Object.entries(favorite)) assert.equal(value, shared[property], property);
  assert.doesNotMatch(JSON.stringify(favorite), /transform|scale|translate|background-color/);
});

test('the Library button grows from Zen\'s own size in the icons\' proportion', () => {
  const sizes = [...css.matchAll(/--zzicon-box: (\d+)px; --zzicon-scale: ([\d.]+);/g)].map(m => [+m[1], +m[2]]);
  assert.deepEqual(sizes.map(([box]) => box), [16, 18, 20, 22]);
  for (const [box, scale] of sizes) assert.equal(scale, box / 16, box + 'px');
  assert.deepEqual(rule('    #zen-library-button .zen-library-sprite'), {zoom: 'var(--zzicon-scale) !important'});
  assert.doesNotMatch(css, /#zen-library-button \{ --zen-library-sprite-size: calc\(var\(--zzicon-box\) \* 1\.125\) !important; \}\n  \}/, 'the fixed 18:16 size is kept only for Circuit stack');
  const stack = css.slice(css.indexOf('@media (-moz-pref("zzicon.library.style", 12)) or'));
  assert.match(stack, /^@media \(-moz-pref\("zzicon\.library\.style", 12\)\)[^{]+\{\n\s*#zen-library-button \{ --zen-library-sprite-size: calc\(var\(--zzicon-box\) \* 1\.125\) !important; \}\n\s*#zen-library-button \.zen-library-sprite \{ zoom: 1 !important; \}/);
});

test('the close X scale-in targets what draws the X, not the hit target', () => {
  const motion = glass.slice(glass.indexOf('@media (-moz-pref("zzglass.motion.enabled")) {\n  :root #urlbar:not([breakout-extend])'), glass.indexOf('@media (-moz-pref("zzglass.tabs.close-left")) {\n  :root[zen-sidebar-expanded="true"] #tabbrowser-tabs .tabbrowser-tab:not([pinned], [zen-essential]) {\n    & .tab-content { position: relative;'));
  assert.doesNotMatch(motion, /\.tab-close-button image/);
  assert.match(motion, /& \.tab-close-button::before, & \.tab-close-button::after \{\n\s*scale: \.65;/);
  assert.match(motion, /\n\s*& \.tab-close-button::before, & \.tab-close-button::after \{ scale: 1; \}/, 'hover grows the lines');
  assert.match(motion, /transition: scale var\(--zzg-motion-time\) var\(--zzg-motion-ease\), rotate \.12s ease, width \.12s ease !important;/);
  assert.doesNotMatch(motion, /& \.tab-close-button \{[^}]*\bscale\b/, 'the hit target is not scaled');
});

test('native hover: Favorites keep their icon in place; the close X grows in on its slot', {skip: !process.env.ZEN_BINARY, timeout: 200000}, () => {
  const out = execFileSync('python3', [new URL('tools/zen1241-iconflow-hover.py', root).pathname, '--zen', process.env.ZEN_BINARY], {timeout: 190000, encoding: 'utf8', maxBuffer: 4e6});
  console.log(out.split('\n').filter(line => !line.startsWith('FAVORITES')).join('\n').trim());
  assert.match(out, /^PASS \d+ hover checks$/m);
});
