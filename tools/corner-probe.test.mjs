import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {test} from 'node:test';

const source = await readFile(new URL('./corner-probe.js', import.meta.url), 'utf8');

test('Corner probe parses as one console expression', () => {
  new vm.Script(source);
  assert.match(source.trim(), /^\/\/[\s\S]*\(async \(\) => \{[\s\S]*\}\)\(\);$/);
});

test('Corner probe runs unattended and puts everything back', () => {
  assert.doesNotMatch(source, /\b(prompt|confirm|alert)\(/, 'no questions');
  assert.doesNotMatch(source, /'F8'|"F8"|keydown|>Begin<|'Begin'|'Next'/, 'no keys or phase buttons');
  assert.match(source, /setTimeout\(\(\) => abort\('deadline reached'\), 90000\)/, 'bounded');
  assert.match(source, /Stop \+ copy/, 'optional stop');
  assert.match(source, /clipboardhelper[\s\S]*copyString\(text\)/, 'auto-copies');
  for (const cleanup of [/unregisterSheet\(uri, ss\.USER_SHEET\)/, /removeAttribute\('zz-corner-probe'\)/, /removeProperty\('--zz-corner-probe-radius'\)/,
    /removeTab\(fixture/, /selectedTab = originalTab/, /IOUtils\.remove\(directory, \{ recursive: true \}\)/, /writeUTF8\(PathUtils\.join\(directory, 'stop'\)/])
    assert.match(source, cleanup);
  // The sidebar's own attributes go through attr(), which records and restores them.
  assert.match(source, /attr\(toolbox, 'zen-user-show', 'true'\)/);
  assert.match(source, /attr\(toolbox, 'zen-user-show', null\); attr\(toolbox, 'zen-has-hover', null\)/);
  assert.doesNotMatch(source, /toolbox\.removeAttribute|toolbox\.setAttribute/);
});

test('Corner probe captures only its own window, through the screen', () => {
  assert.match(source, /titleMatches=\$title\.ToString\(\)\.Contains\(\$q\.marker\)/);
  assert.match(source, /processMatches=\(\$owner -eq \$q\.pid\)/);
  assert.match(source, /CopyFromScreen/);
  assert.doesNotMatch(source, /drawSnapshot|drawWindow/, 'no redrawn copies stand in for the screen');
  // Sidebar contents (tab titles) stay hidden while photographed.
  assert.match(source, /#titlebar > :not\(#zen-toolbar-background\)[^}]*visibility: hidden !important/);
});

test('Every variant rule is scoped to its variant and wins', () => {
  const start = source.indexOf('  const PANEL = '), end = source.indexOf('  const run = async');
  const css = vm.runInNewContext(source.slice(start, end) + '\nvariantCSS();');
  const names = vm.runInNewContext(source.slice(start, end) + '\nVARIANTS.map(v => v[0]);');
  assert.deepEqual([...names], ['installed', 'no-panel-shadow', 'no-panel-blur', 'no-edge-shade', 'no-panel-pseudos', 'round-corners', 'panel-clipped', 'magenta-behind', 'sidebar-hidden']);
  const rules = css.split('\n');
  assert.ok(rules.length >= 9);
  for (const rule of rules) {
    const [selectors, body] = rule.split(' { ');
    for (const sel of selectors.split(/,\s*(?![^()]*\))/)) assert.match(sel, /^:root\[zz-corner-probe="[a-z-]+"\]/, sel);
    for (const decl of body.replace(/ \}$/, '').split('; ')) assert.match(decl, / !important$/, decl);
  }
  // Panel rules carry four ids: Glassflow's own panel selector has three.
  const panelRule = rules.find(r => r.includes('no-panel-shadow'));
  assert.equal((panelRule.split(' { ')[0].match(/#[\w-]+/g) || []).length >= 5, true);
});
