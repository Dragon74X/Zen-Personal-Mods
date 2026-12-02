// Corner probe. Paste the complete IIFE into Zen's Browser Console
// (Ctrl+Shift+J) and press Enter. It starts at once and needs no clicks; it
// ends by itself within 90 s and copies a report to the clipboard ("Copied").
//
// It opens a generated bright test tab in the most recent browser window,
// shows the compact sidebar over it with the sidebar's contents hidden, and
// photographs small squares at the window's four corners and the sidebar
// panel's four corners through Windows itself (what the screen presents, not
// a redrawn copy). It does that once as installed and once per temporary
// change in VARIANTS, so the report shows which layer draws what at the
// corners. It also records the computed styles, matching rules, hit stacks,
// settings and versions that shape those corners. Afterwards it removes the
// test tab, its styles and attributes, reselects your tab and deletes its
// temporary files. Optional: the "Stop + copy" button. Nothing is sent
// anywhere. On Linux it uses ImageMagick's `import` when present; elsewhere
// it reports styles only.
(async () => {
  const w = Services.wm.getMostRecentWindow('navigator:browser');
  if (!w) throw Error('No browser window');
  await w.__zzCornerProbe?.stop?.('replaced');
  const clock = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
  const wait = ms => new Promise(resolve => clock.setTimeout(resolve, ms));
  const frames = () => new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
  const read = fn => { try { return fn(); } catch (e) { return { error: String(e).slice(0, 200) }; } };
  const P = Services.prefs, doc = w.document, root = doc.documentElement;
  const report = { probe: 'corners-v1', started: new Date().toISOString(), zen: Services.appinfo.version, os: Services.appinfo.OS,
    errors: [], limitations: 'Screen crops are presented pixels from one moment; computed styles are what Gecko resolved, not proof of what the compositor drew.' };
  const attributes = [], sheets = [];
  let stopped = '', task, worker, directory, fixture, originalTab, status, deadline;
  const abort = reason => { stopped ||= reason; };
  const guard = () => { if (stopped || w.closed) throw Error(stopped || 'window closed'); };
  const attr = (node, key, value) => {
    if (!node) return;
    attributes.push([node, key, node.getAttribute(key)]);
    if (value === null) node.removeAttribute(key); else node.setAttribute(key, value);
  };
  const ss = Cc['@mozilla.org/content/style-sheet-service;1'].getService(Ci.nsIStyleSheetService);
  const sheet = css => {
    const uri = Services.io.newURI('data:text/css,' + encodeURIComponent(css));
    ss.loadAndRegisterSheet(uri, ss.USER_SHEET); sheets.push(uri); return uri;
  };
  const describe = el => !el ? null : el.id ? '#' + el.id : el.localName + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  const pref = name => read(() => { const t = P.getPrefType(name); return t === P.PREF_BOOL ? P.getBoolPref(name) : t === P.PREF_INT ? P.getIntPref(name) : t === P.PREF_STRING ? P.getStringPref(name).slice(0, 120) : null; });
  const localFile = path => { const f = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); f.initWithPath(path); return f; };
  const api = { stop: async reason => { abort(reason || 'stopped by user'); await task; } };
  w.__zzCornerProbe = api;

  // ---- what Gecko resolved ---------------------------------------------------
  const STYLE = ['display', 'position', 'zIndex', 'overflow', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius',
    'cornerShape', 'clipPath', 'maskImage', 'backdropFilter', 'filter', 'backgroundColor', 'backgroundImage', 'boxShadow', 'outlineStyle', 'outlineWidth',
    'outlineColor', 'outlineOffset', 'opacity', 'transform', 'translate', 'scale', 'contain', 'isolation', 'mixBlendMode', 'willChange', 'visibility', 'appearance',
    'marginTop', 'marginLeft', 'paddingTop', 'paddingLeft'];
  const DEFAULTS = { position: 'static', zIndex: 'auto', overflow: 'visible', clipPath: 'none', maskImage: 'none', backdropFilter: 'none', filter: 'none',
    backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', boxShadow: 'none', outlineStyle: 'none', opacity: '1', transform: 'none', translate: 'none',
    scale: 'none', contain: 'none', isolation: 'auto', mixBlendMode: 'normal', willChange: 'auto', visibility: 'visible', appearance: 'none',
    marginTop: '0px', marginLeft: '0px', paddingTop: '0px', paddingLeft: '0px', borderTopLeftRadius: '0px', borderTopRightRadius: '0px',
    borderBottomLeftRadius: '0px', borderBottomRightRadius: '0px' };
  const style = (el, pseudo = '') => {
    const cs = w.getComputedStyle(el, pseudo || null);
    if (pseudo && (cs.content === 'none' || cs.content === 'normal')) return null;
    const out = {};
    for (const k of STYLE) {
      const v = String(cs[k] ?? '');
      if (k === 'outlineWidth' || k === 'outlineColor' || k === 'outlineOffset') { if (cs.outlineStyle !== 'none') out[k] = v; continue; }
      if (v && DEFAULTS[k] !== v) out[k] = v.length > 220 ? v.slice(0, 220) + '…' : v;
    }
    if (!pseudo) { const r = el.getBoundingClientRect(); out.rect = [r.left, r.top, r.width, r.height].map(n => Math.round(n * 10) / 10); }
    return out;
  };
  const RULE = /radius|corner|shadow|backdrop|clip|overflow|outline|mask|filter|background|opacity|inset|^(top|left|right|bottom|margin|padding)/;
  const rules = (el, pseudo = '') => read(() => {
    const out = [];
    for (const rule of InspectorUtils.getMatchingCSSRules(el, pseudo)) {
      // cssText keeps shorthands written with var(), which longhands lose.
      const decls = String(rule.style?.cssText || '').split(/;\s*(?![^()]*\))/).map(d => d.trim()).filter(d => RULE.test(d.split(':')[0].trim()));
      if (!decls.length) continue;
      const media = [];
      for (let p = rule.parentRule; p && media.length < 2; p = p.parentRule) if (p.conditionText) media.push(p.conditionText.slice(0, 90));
      out.push({ sel: String(rule.selectorText || '').slice(0, 140), src: (rule.parentStyleSheet?.href || 'inline').replace(/^.*\//, '').slice(0, 60), media, decls: decls.join('; ').replace(/\s*!\s*important/g, '!').slice(0, 240) });
    }
    return out.slice(-14);
  });
  const hits = (x, y) => read(() => doc.elementsFromPoint(x, y).slice(0, 7).map(describe));

  function resolved(withRules) {
    const panel = doc.getElementById('zen-toolbar-background'), titlebar = doc.getElementById('titlebar'), toolbox = doc.getElementById('navigator-toolbox');
    const container = w.gBrowser.selectedBrowser?.closest('.browserSidebarContainer');
    const layers = {}, add = (name, el, pseudo) => { if (el) { const s = read(() => style(el, pseudo)); if (s) layers[name] = s; } };
    for (const [name, el] of [['panel', panel], ['titlebar', titlebar], ['toolbox', toolbox]])
      for (const pseudo of ['', '::before', '::after']) add(name + pseudo, el, pseudo);
    for (const [name, el] of [['root', root], ['mainAppWrapper', doc.getElementById('zen-main-app-wrapper')], ['browser', doc.getElementById('browser')],
      ['appcontentWrapper', doc.getElementById('zen-appcontent-wrapper')], ['tabboxWrapper', doc.getElementById('zen-tabbox-wrapper')],
      ['tabbox', doc.getElementById('tabbrowser-tabbox')], ['tabpanels', doc.getElementById('tabbrowser-tabpanels')], ['container', container],
      ['browserContainer', container?.querySelector('.browserContainer')], ['stack', container?.querySelector('.browserStack')], ['page', w.gBrowser.selectedBrowser]])
      add(name, el, '');
    for (const pseudo of ['::before', '::after']) { add('root' + pseudo, root, pseudo); add('mainAppWrapper' + pseudo, doc.getElementById('zen-main-app-wrapper'), pseudo); }
    const iw = w.innerWidth, ih = w.innerHeight, out = { layers, hits: {}, rules: {} };
    for (const [k, x, y] of [['winTL', 1.5, 1.5], ['winTR', iw - 1.5, 1.5], ['winBL', 1.5, ih - 1.5], ['winBR', iw - 1.5, ih - 1.5], ['winTL4', 4, 4], ['winBR4', iw - 4, ih - 4]]) out.hits[k] = hits(x, y);
    if (panel) {
      const r = panel.getBoundingClientRect();
      for (const [k, x, y] of [['panelTL', r.left + 1.5, r.top + 1.5], ['panelTR', r.right - 1.5, r.top + 1.5], ['panelBL', r.left + 1.5, r.bottom - 1.5], ['panelBR', r.right - 1.5, r.bottom - 1.5]]) out.hits[k] = hits(x, y);
    }
    if (withRules) for (const [name, el, pseudo] of [['panel', panel, ''], ['panel::before', panel, '::before'], ['panel::after', panel, '::after'], ['titlebar', titlebar, ''],
      ['titlebar::after', titlebar, '::after'], ['toolbox', toolbox, ''], ['container', container, ''], ['page', w.gBrowser.selectedBrowser, '']])
      if (el) out.rules[name] = rules(el, pseudo);
    const vars = (el, names) => el && Object.fromEntries(names.map(n => [n, w.getComputedStyle(el).getPropertyValue(n).trim().slice(0, 160)]));
    out.vars = {
      root: vars(root, ['--zen-border-radius', '--zen-native-inner-radius', '--zen-squircle-value', '--zen-element-separation', '--zen-webview-border-radius',
        '--zzg-panel-radius', '--zzg-panel-corner', '--zzg-corner', '--zzg-corner-side', '--zzg-acrylic-flat', '--zen-big-shadow', '--zzg-edge-shade',
        '--zen-main-browser-background', '--zen-themed-toolbar-bg-transparent']),
      toolbox: vars(toolbox, ['--zen-compact-mode-no-padding-radius-fix', '--zen-compact-float', '--zen-sidebar-compact-top-offset']),
      panel: vars(panel, ['--zzg-pa', '--zzg-pb', '--zzg-pbase', '--zzglass-sidebar-blur-radius-corner']),
    };
    return out;
  }

  // ---- what the screen presents ------------------------------------------------
  // A bounded local Windows worker: one request file in, PNG crops and one
  // reply out, only for the generated tab's window while it is in front.
  const capturePS = String.raw`param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference = 'Stop'
$stage = 'initialize'
try {
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class CornerWindow {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }
 [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; public Point(int x,int y){X=x;Y=y;} }
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w,out uint p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr w,StringBuilder s,int n);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr w,out Rect r);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w,out Rect r);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr w,ref Point p);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr w,uint f);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
 [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr w,int a,out int v,int s);
 [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr w,int a,out Rect v,int s);
}
'@
$null = [CornerWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
$utf8 = New-Object System.Text.UTF8Encoding($false)
$end = [DateTime]::UtcNow.AddSeconds(120)
$nextId = 1
$fixtureHandle = [IntPtr]::Zero
while ([DateTime]::UtcNow -lt $end -and !(Test-Path (Join-Path $Directory 'stop'))) {
 $requestPath = Join-Path $Directory ('request-{0:D2}.json' -f $nextId)
 $responsePath = Join-Path $Directory ('response-{0:D2}.json' -f $nextId)
 if (!(Test-Path $requestPath)) { Start-Sleep -Milliseconds 40; continue }
 $stage = 'read-request'
 $q = Get-Content -Raw -Encoding UTF8 -LiteralPath $requestPath | ConvertFrom-Json
 if ($q.id -ne $nextId) { throw 'Capture request id mismatch' }
 $answer = @{id=$q.id;files=@();error=$null}
 try {
  $stage = 'verify-window'
  $wait = [Diagnostics.Stopwatch]::StartNew()
  do {
   $handle = [CornerWindow]::GetForegroundWindow()
   [uint32]$owner = 0
   $null = [CornerWindow]::GetWindowThreadProcessId($handle,[ref]$owner)
   $title = New-Object System.Text.StringBuilder(1024)
   $null = [CornerWindow]::GetWindowText($handle,$title,1024)
   $identity = @{processMatches=($owner -eq $q.pid);titleMatches=$title.ToString().Contains($q.marker);windowMatches=($fixtureHandle -eq [IntPtr]::Zero -or $handle -eq $fixtureHandle)}
   if ($identity.processMatches -and $identity.titleMatches -and $identity.windowMatches) { break }
   if (Test-Path (Join-Path $Directory 'stop')) { throw 'Capture stopped' }
   if ($wait.ElapsedMilliseconds -ge 5000) { $answer.identity=$identity; throw 'The test window is not in front; capture refused' }
   Start-Sleep -Milliseconds 25
  } while ($true)
  if ($fixtureHandle -eq [IntPtr]::Zero) { $fixtureHandle=$handle }
  $client = New-Object CornerWindow+Rect
  $origin = New-Object CornerWindow+Point(0,0)
  if (![CornerWindow]::GetClientRect($handle,[ref]$client) -or ![CornerWindow]::ClientToScreen($handle,[ref]$origin)) { throw 'Cannot resolve physical client coordinates' }
  $win = New-Object CornerWindow+Rect
  $null = [CornerWindow]::GetWindowRect($handle,[ref]$win)
  $frame = New-Object CornerWindow+Rect
  $null = [CornerWindow]::DwmGetWindowAttribute($handle,9,[ref]$frame,16)
  [int]$cornerPref = -1
  $null = [CornerWindow]::DwmGetWindowAttribute($handle,33,[ref]$cornerPref,4)
  $answer.geometry=@{client=@($origin.X,$origin.Y,($client.R-$client.L),($client.B-$client.T));window=@($win.L,$win.T,$win.R,$win.B);frame=@($frame.L,$frame.T,$frame.R,$frame.B);cornerPreference=$cornerPref}
  $stage = 'coordinate-scale'
  $sx = ($client.R-$client.L)/[double]$q.width
  $sy = ($client.B-$client.T)/[double]$q.height
  if ([Math]::Abs($sx-$sy) -gt .03 -or $sx -lt .5 -or $sx -gt 4) { throw 'Client/CSS scale mismatch; capture refused' }
  foreach ($roi in $q.rois) {
   $stage = 'crop-geometry'
   $x=[int][Math]::Round($origin.X+$roi.x*$sx); $y=[int][Math]::Round($origin.Y+$roi.y*$sy)
   $cw=[int][Math]::Round($roi.width*$sx); $ch=[int][Math]::Round($roi.height*$sy)
   if ($cw -lt 8 -or $ch -lt 8 -or $cw -gt 200 -or $ch -gt 200) { throw 'Invalid crop size' }
   $stage = 'check-occlusion'
   $hit=[CornerWindow]::GetAncestor([CornerWindow]::WindowFromPoint([CornerWindow+Point]::new(($x+[int]($cw/2)), ($y+[int]($ch/2)))),2)
   if ($hit -ne $handle) { throw 'A crop is covered by another window; capture refused' }
   $stage = 'capture-pixels'
   $bitmap=New-Object System.Drawing.Bitmap($cw,$ch)
   $graphics=[System.Drawing.Graphics]::FromImage($bitmap)
   try {
    $graphics.CopyFromScreen($x,$y,0,0,$bitmap.Size,[System.Drawing.CopyPixelOperation]::SourceCopy)
    $name='{0:D2}-{1}.png' -f [int]$q.id,[string]$roi.name
    $bitmap.Save((Join-Path $Directory $name),[System.Drawing.Imaging.ImageFormat]::Png)
    $answer.files += @{name=$name;roi=[string]$roi.name;width=$cw;height=$ch}
   } finally { $graphics.Dispose(); $bitmap.Dispose() }
  }
  $answer.scale=$sx
 } catch {
  $answer.error=$_.Exception.Message
  $answer.failure=@{stage=$stage;id=$_.FullyQualifiedErrorId;line=$_.InvocationInfo.ScriptLineNumber}
 }
 $stage = 'write-response'
 $tmp=Join-Path $Directory ('response-{0:D2}.tmp' -f $nextId)
 [IO.File]::WriteAllText($tmp,($answer|ConvertTo-Json -Depth 6),$utf8)
 [IO.File]::Move($tmp,$responsePath)
 $nextId++
}
} catch {
 [IO.File]::WriteAllText((Join-Path $Directory 'fatal.json'),(@{error=$_.Exception.Message;failure=@{stage=$stage;id=$_.FullyQualifiedErrorId;line=$_.InvocationInfo.ScriptLineNumber}}|ConvertTo-Json))
 exit 1
}
`;
  let requestId = 0, marker = '';
  const readMessage = path => IOUtils.readJSON(path).catch(e => { if (e.name === 'NotFoundError') return null; throw e; });
  async function captureWindows(rois) {
    const id = ++requestId, n = String(id).padStart(2, '0');
    await IOUtils.writeUTF8(PathUtils.join(directory, 'request-' + n + '.json'),
      JSON.stringify({ id, pid: Services.appinfo.processID, marker, width: w.innerWidth, height: w.innerHeight, rois }), { tmpPath: PathUtils.join(directory, 'request-' + n + '.tmp') });
    for (let i = 0; i < 200; i++) {
      guard();
      const reply = await readMessage(PathUtils.join(directory, 'response-' + n + '.json'));
      if (reply) { if (reply.id !== id) throw Error('Capture reply id mismatch'); return reply; }
      if (!worker.isRunning) {
        const fatal = await readMessage(PathUtils.join(directory, 'fatal.json'));
        if (fatal) report.workerFailure = fatal;
        throw Error(fatal?.error || 'Windows capture worker exited before replying');
      }
      await wait(50);
    }
    throw Error('Windows capture timed out');
  }
  async function captureLinux(rois) {
    const id = ++requestId, scale = w.devicePixelRatio, files = [];
    for (const roi of rois) {
      const name = String(id).padStart(2, '0') + '-' + roi.name + '.png', x = Math.round((w.mozInnerScreenX + roi.x) * scale), y = Math.round((w.mozInnerScreenY + roi.y) * scale);
      const cw = Math.round(roi.width * scale), ch = Math.round(roi.height * scale);
      const p = Cc['@mozilla.org/process/util;1'].createInstance(Ci.nsIProcess);
      p.init(localFile('/usr/bin/import'));
      const args = ['-window', 'root', '-crop', cw + 'x' + ch + '+' + x + '+' + y, '+repage', PathUtils.join(directory, name)];
      p.run(true, args, args.length);
      files.push({ name, roi: roi.name, width: cw, height: ch });
    }
    return { id, files, scale };
  }
  // Pixels come back as RRGGBB hex: the diagonal from the crop's outer
  // corner inward; for the installed look (and the window corners with
  // magenta behind) also the whole crop as base64 RGB, row by row.
  const hex = (d, i) => [d[i], d[i + 1], d[i + 2]].map(v => v.toString(16).padStart(2, '0')).join('');
  async function pixels(file, corner, whole) {
    const bytes = await IOUtils.read(PathUtils.join(directory, file.name));
    const bitmap = await w.createImageBitmap(new w.Blob([bytes], { type: 'image/png' }));
    const canvas = new w.OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const right = corner.includes('R'), bottom = corner.includes('B'), diagonal = [];
    for (let i = 0; i < Math.min(width, height); i++) diagonal.push(hex(data, ((bottom ? height - 1 - i : i) * width + (right ? width - 1 - i : i)) * 4));
    const out = { size: [width, height], diagonal: diagonal.join('') };
    if (whole) {
      let rgb = '';
      for (let i = 0; i < data.length; i += 4) rgb += String.fromCharCode(data[i], data[i + 1], data[i + 2]);
      out.rgb = w.btoa(rgb);
    }
    return out;
  }

  // Each variant is one temporary change; the installed look comes first.
  // Selectors carry four ids so they outrank every mod's panel rule.
  const PANEL = '#navigator-toolbox #titlebar #zen-toolbar-background:is(#zen-toolbar-background, #zz-corner-probe)';
  const VARIANTS = [
    ['installed', []],
    ['no-panel-shadow', [[PANEL, 'box-shadow: none']]],
    ['no-panel-blur', [[PANEL, 'backdrop-filter: none']]],
    ['no-edge-shade', [['#navigator-toolbox #titlebar:is(#titlebar, #zz-corner-probe)::after', 'display: none']]],
    ['no-panel-pseudos', [[PANEL + '::before', 'display: none'], [PANEL + '::after', 'display: none']]],
    ['round-corners', [[PANEL, 'corner-shape: round'], [PANEL + '::before', 'corner-shape: round'], [PANEL + '::after', 'corner-shape: round'],
      ['#navigator-toolbox #titlebar:is(#titlebar, #zz-corner-probe)::after', 'corner-shape: round']]],
    ['panel-clipped', [[PANEL, 'clip-path: inset(0 round var(--zz-corner-probe-radius))']]],
    ['magenta-behind', [['', 'background: #ff00ff; --zen-main-browser-background: #ff00ff'],
      ['#zen-main-app-wrapper:is(#zen-main-app-wrapper, #zz-corner-probe), #browser:is(#browser, #zz-corner-probe), #zen-appcontent-wrapper:is(#zen-appcontent-wrapper, #zz-corner-probe)', 'background: #ff00ff']]],
    ['sidebar-hidden', []],
  ];
  const variantCSS = () => VARIANTS.flatMap(([name, list]) => list.map(([selectors, body]) => {
    const scope = ':root[zz-corner-probe="' + name + '"]';
    const sel = selectors ? selectors.split(/,\s*(?![^()]*\))/).map(s => scope + ' ' + s).join(', ') : scope;
    return sel + ' { ' + body.split(';').map(d => d.trim() + ' !important').join('; ') + ' }';
  })).join('\n');

  const run = async () => {
    const modsPath = PathUtils.join(PathUtils.profileDir, 'chrome', 'sine-mods', 'mods.json');
    report.mods = await IOUtils.readJSON(modsPath).then(m => Object.fromEntries(Object.entries(m).filter(([id]) => /^zz-/.test(id)).map(([id, x]) => [id, (x.version || '?') + (x.enabled === false ? ' off' : '')]))).catch(e => String(e).slice(0, 120));
    const gfx = read(() => Cc['@mozilla.org/gfx/info;1'].getService(Ci.nsIGfxInfo).getFeatures());
    report.graphics = { compositor: gfx?.compositor, webrender: gfx?.webrender?.status, layerManager: read(() => w.windowUtils.layerManagerType), dpr: w.devicePixelRatio };
    report.window = { inner: [w.innerWidth, w.innerHeight], outer: [w.outerWidth, w.outerHeight], screen: [w.screenX, w.screenY], innerScreen: [w.mozInnerScreenX, w.mozInnerScreenY],
      private: read(() => w.PrivateBrowsingUtils.isWindowPrivate(w)),
      attrs: Object.fromEntries(['sizemode', 'customtitlebar', 'tabsintitlebar', 'zen-compact-mode', 'zen-no-padding', 'zen-single-toolbar', 'zen-right-side',
        'zen-sidebar-expanded', 'zen-private-window', 'zen-should-be-dark-mode', 'lwtheme', 'inFullscreen'].map(a => [a, root.getAttribute(a)])) };
    report.media = Object.fromEntries(['(-moz-windows-mica)', '(-moz-windows-mica-popups)', '(-moz-windows-accent-color-in-titlebar)', '(prefers-color-scheme: dark)',
      '(prefers-reduced-transparency: reduce)', '(prefers-contrast)', '(forced-colors)', '(-moz-platform: windows)'].map(q => [q, read(() => w.matchMedia(q).matches)]));
    report.prefs = {};
    for (const prefix of ['zzglass.sidebar.', 'zzglass.corner.', 'zen.theme.', 'zen.view.', 'widget.windows.mica', 'gfx.webrender.'])
      for (const name of P.getChildList(prefix)) if (!prefix.startsWith('gfx.') || P.prefHasUserValue(name)) report.prefs[name] = pref(name);
    for (const name of ['browser.tabs.allow_transparent_browser', 'layout.css.corner-shape.enabled', 'browser.theme.windows.accent-color-in-tabs.enabled']) report.prefs[name] = pref(name);

    marker = 'ZZCORNERS-' + Date.now();
    originalTab = w.gBrowser.selectedTab;
    const html = '<!doctype html><title>' + marker + '</title><style>html,body{margin:0;height:100%;background:#ffc800!important;color-scheme:only light}</style><body>';
    fixture = w.gBrowser.addTab('data:text/html,' + encodeURIComponent(html), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), skipAnimation: true });
    w.gBrowser.selectedTab = fixture;
    w.addEventListener('unload', () => abort('window closed'), { once: true });
    for (let i = 0; i < 100 && (fixture.hasAttribute('busy') || !doc.title.includes(marker)); i++) { guard(); await wait(50); }
    const panel = doc.getElementById('zen-toolbar-background'), toolbox = doc.getElementById('navigator-toolbox');
    const compact = root.getAttribute('zen-compact-mode') === 'true';
    attr(root, 'zz-corner-probe', '');
    sheet(':root[zz-corner-probe] #titlebar > :not(#zen-toolbar-background), :root[zz-corner-probe] #zen-sidebar-pip-container, :root[zz-corner-probe] #zen-media-controls-toolbar, ' +
      ':root[zz-corner-probe] .zzpeek-switch, :root[zz-corner-probe] zen-library { visibility: hidden !important; }' +
      '\n' + variantCSS());
    if (compact && toolbox) attr(toolbox, 'zen-user-show', 'true');
    status = doc.createElementNS('http://www.w3.org/1999/xhtml', 'button');
    status.style.cssText = 'position:fixed;top:50%;left:50%;translate:-50% -50%;z-index:2147483647;background:Canvas;color:CanvasText;padding:10px 14px;border:1px solid;border-radius:8px;';
    status.textContent = 'Corner probe running… Stop + copy';
    status.addEventListener('click', () => abort('stopped by user'));
    root.appendChild(status);
    w.focus();
    await wait(900); guard();
    report.shown = read(() => resolved(true));
    const r = panel?.getBoundingClientRect();
    const radius = panel ? w.getComputedStyle(panel).borderTopLeftRadius : '0px';
    root.style.setProperty('--zz-corner-probe-radius', radius);
    const iw = w.innerWidth, ih = w.innerHeight, W = 16, S = 22, O = 5;
    const rois = [['winTL', 0, 0, W], ['winTR', iw - W, 0, W], ['winBL', 0, ih - W, W], ['winBR', iw - W, ih - W, W]];
    if (compact && r?.width) rois.push(['panelTL', r.left - O, r.top - O, S], ['panelTR', r.right - S + O, r.top - O, S], ['panelBL', r.left - O, r.bottom - S + O, S], ['panelBR', r.right - S + O, r.bottom - S + O, S]);
    report.rois = rois.map(([name, x, y, size]) => ({ name, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, size }));
    const capture = Services.appinfo.OS === 'WINNT' ? captureWindows
      : Services.appinfo.OS === 'Linux' && localFile('/usr/bin/import').exists() ? captureLinux : null;
    if (!capture) { report.captures = 'not on Windows: styles only'; return; }
    directory = PathUtils.join(PathUtils.tempDir, 'zen-corner-probe-' + Date.now());
    await IOUtils.makeDirectory(directory);
    if (capture === captureWindows) {
      await IOUtils.writeUTF8(PathUtils.join(directory, 'capture.ps1'), capturePS);
      const shell = PathUtils.join(Services.dirsvc.get('WinD', Ci.nsIFile).path, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      worker = Cc['@mozilla.org/process/util;1'].createInstance(Ci.nsIProcess); worker.init(localFile(shell));
      const args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', PathUtils.join(directory, 'capture.ps1'), '-Directory', directory];
      worker.runwAsync(args, args.length, null, false);
    }
    report.captures = [];
    for (const [name] of VARIANTS) {
      guard();
      root.setAttribute('zz-corner-probe', name === 'installed' || name === 'sidebar-hidden' ? '' : name);
      if (name === 'sidebar-hidden' && compact && toolbox) { attr(toolbox, 'zen-user-show', null); attr(toolbox, 'zen-has-hover', null); }
      status.hidden = true;
      w.focus();
      await frames(); await wait(name === 'sidebar-hidden' ? 700 : 350); guard();
      const entry = { variant: name };
      try {
        const reply = await capture(rois.map(([roi, x, y, size]) => ({ name: roi, x, y, width: size, height: size })));
        entry.scale = reply.scale; if (reply.geometry) entry.geometry = reply.geometry;
        if (reply.error) entry.error = reply.error + (reply.failure ? ' @' + reply.failure.stage : '');
        entry.crops = {};
        for (const file of reply.files || []) entry.crops[file.roi] = await pixels(file, file.roi.replace(/^(win|panel)/, ''), name === 'installed' || (name === 'magenta-behind' && file.roi.startsWith('win')));
      } catch (e) { entry.error = String(e).slice(0, 200); }
      status.hidden = false;
      report.captures.push(entry);
      if (entry.error && /stopped|not in front|covered/.test(entry.error)) break;
    }
  };
  const finish = async () => {
    clock.clearTimeout(deadline);
    if (directory) await IOUtils.writeUTF8(PathUtils.join(directory, 'stop'), 'stop').catch(() => {});
    if (worker?.isRunning) { try { worker.kill(); } catch { for (let i = 0; i < 40 && worker.isRunning; i++) await wait(50); } }
    const clean = fn => { try { fn(); } catch (e) { report.errors.push('Cleanup: ' + String(e).slice(0, 160)); } };
    clean(() => status?.remove());
    for (const uri of sheets) clean(() => { if (ss.sheetRegistered(uri, ss.USER_SHEET)) ss.unregisterSheet(uri, ss.USER_SHEET); });
    clean(() => root.style.removeProperty('--zz-corner-probe-radius'));
    clean(() => root.removeAttribute('zz-corner-probe'));
    for (const [node, key, value] of attributes.reverse()) clean(() => { if (value === null) node.removeAttribute(key); else node.setAttribute(key, value); });
    clean(() => {
      if (w.closed) return;
      if (fixture && w.gBrowser.selectedTab === fixture && originalTab?.isConnected) w.gBrowser.selectedTab = originalTab;
      if (fixture?.isConnected) w.gBrowser.removeTab(fixture, { animate: false, skipPermitUnload: true });
    });
    if (directory && !worker?.isRunning) await IOUtils.remove(directory, { recursive: true }).catch(e => report.errors.push('Cleanup: ' + String(e).slice(0, 160)));
    report.finished = stopped || 'completed'; report.ended = new Date().toISOString();
  };
  deadline = clock.setTimeout(() => abort('deadline reached'), 90000);
  task = (async () => {
    try { await run(); } catch (e) { stopped ||= 'error'; report.errors.push(String(e).slice(0, 300)); }
    try { await finish(); } catch (e) { report.errors.push('Cleanup: ' + String(e).slice(0, 200)); }
    const text = JSON.stringify(report);
    console.log('[Corner probe]', text);
    try { Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper).copyString(text); console.log('Copied'); } catch (e) { console.log('Copy failed: ' + e); }
    try { if (w.__zzCornerProbe === api) delete w.__zzCornerProbe; } catch {}
    return report;
  })();
  return task;
})();
