#!/usr/bin/env python3
"""A real click on Peekflow's last view reaches it.

python tools/zen-native-click.py --zen /path/to/zen

Uses a temporary profile; never attaches to the user's browser. Loads
Peekflow, unloads a tab, shows it by its last view, then clicks the picture
through the operating system (windowUtils.sendNativeMouseEvent), so the
platform's own hit-testing applies: on Windows a window drag region
(-moz-window-dragging: drag, which Zen's single toolbar sets on the whole
window) takes the press for moving the window and the page never sees it.
Passes when the press reached the picture and the tab started loading.
Needs a desktop session: not headless.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("zen_smoke", ROOT / "tools" / "zen-smoke.py")
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)

PAGE_A = "data:text/html," + quote("<title>A</title><body style='margin:0;background:#fff'><h1>A</h1>")
PAGE_B = "data:text/html," + quote("<title>B</title><body style='margin:0;background:#246'><h1 style='color:#fff;font:80px sans-serif'>B</h1>")

CHECK = r"""return (async()=>{
  const w = ms => new Promise(r => setTimeout(r, ms)), sp = Services.scriptSecurityManager.getSystemPrincipal();
  await gZenStartup.promiseInitialized;
  for (let i = 0; i < 100 && !window.Peekflow; i++) await w(50);
  if (!window.Peekflow) return {error: 'Peekflow did not start'};
  const a = gBrowser.addTab(%(a)s, {triggeringPrincipal: sp}); gBrowser.selectedTab = a; await w(1000);
  const b = gBrowser.addTab(%(b)s, {triggeringPrincipal: sp, inBackground: true}); await w(1500);
  await gBrowser.explicitUnloadTabs([b]); await w(1500);
  window.focus(); await w(500);
  if (!Peekflow.previewSwitch(b)) return {error: 'no preview', pending: b.hasAttribute('pending')};
  await w(800);
  const el = document.querySelector('.zzpeek-switch'), r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2, top = document.elementFromPoint(cx, cy);
  const seen = [];
  const note = e => seen.push(e.type + ':' + (e.originalTarget?.className || e.originalTarget?.localName || ''));
  for (const type of ['mousedown', 'mouseup', 'click']) window.addEventListener(type, note, true);
  // Device pixels on the screen, as the operating system takes them.
  const scale = window.devicePixelRatio, sx = (window.mozInnerScreenX + cx) * scale, sy = (window.mozInnerScreenY + cy) * scale;
  const U = window.windowUtils, I = Ci.nsIDOMWindowUtils;
  const send = message => new Promise(resolve => { U.sendNativeMouseEvent(sx, sy, message, 0, 0, document.documentElement, { observe: () => resolve() }); setTimeout(resolve, 1500); });
  await send(I.NATIVE_MOUSE_MESSAGE_MOVE); await w(150);
  await send(I.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN); await w(80);
  await send(I.NATIVE_MOUSE_MESSAGE_BUTTON_UP); await w(2500);
  for (const type of ['mousedown', 'mouseup', 'click']) window.removeEventListener(type, note, true);
  const dragRules = [];
  for (let e = el; e && e.nodeType === 1; e = e.parentElement)
    for (const rule of InspectorUtils.getMatchingCSSRules(e)) {
      const m = /-moz-window-dragging:\s*([^;]+)/.exec(rule.cssText);
      if (m) dragRules.push((e.id || e.localName || e.className) + ': ' + m[1].trim());
    }
  return {
    platform: AppConstants.platform, zen: AppConstants.ZEN_FIREFOX_VERSION ?? Services.appinfo.version,
    singleToolbar: document.documentElement.getAttribute('zen-single-toolbar'),
    pictureUnderPoint: !!top && el.contains(top), dragRules, seen,
    reachedPicture: seen.some(s => s.startsWith('mousedown:') && /zzpeek-switch/.test(s)),
    tabLoading: gBrowser.selectedTab === b && !b.hasAttribute('pending'),
  };
})()"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zen", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="zen-native-click-") as directory:
        profile = Path(directory)
        mod = json.loads((ROOT / "peekflow" / "theme.json").read_text())["id"]
        # A copy, not a link: Windows needs extra rights for symbolic links.
        shutil.copytree(ROOT / "peekflow", profile / "sine-mods" / mod)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        prefs = {"marionette.port": port, "browser.shell.checkDefaultBrowser": False,
                 "browser.aboutwelcome.enabled": False, "zen.welcome-screen.seen": True,
                 "zen.welcome-screen.enabled": False, "zen.view.use-single-toolbar": True,
                 "zzpeek.switch-preview": True}
        (profile / "user.js").write_text("\n".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});" for k, v in prefs.items()))
        env = {**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"}
        with (profile / "browser.log").open("w") as log:
            process = subprocess.Popen([str(args.zen.resolve()), "--no-remote", "--profile", directory,
                                        "--marionette", "--remote-allow-system-access", "about:blank"],
                                       stdout=log, stderr=log, env=env)
            try:
                for _ in range(150):
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                            break
                    except OSError:
                        if process.poll() is not None:
                            raise RuntimeError("Zen exited: " + (profile / "browser.log").read_text()[-2000:])
                        time.sleep(0.2)
                m = smoke.Marionette(port)
                m.call("WebDriver:SetTimeouts", {"script": 120000})
                m.script("""window.zzclickChrome=Cc['@mozilla.org/addons/addon-manager-startup;1']
                  .getService(Ci.amIAddonManagerStartup).registerChrome(Services.io.newURI(""" +
                         json.dumps((profile / "chrome.manifest").as_uri()) + """),[['content','sine','sine-mods/']]);
                  const ss=Cc['@mozilla.org/content/style-sheet-service;1'].getService(Ci.nsIStyleSheetService);
                  ss.loadAndRegisterSheet(Services.io.newURI(""" + json.dumps((profile / "sine-mods" / mod / "userChrome.css").as_uri()) + """),ss.USER_SHEET);
                  Services.scriptloader.loadSubScript('chrome://sine/content/""" + mod + """/peekflow.uc.js', window);
                  return true;""")
                result = m.script(CHECK % {"a": json.dumps(PAGE_A), "b": json.dumps(PAGE_B)})
                print(json.dumps(result, indent=2))
                if result.get("error"):
                    raise SystemExit("setup failed: " + result["error"])
                if not result["pictureUnderPoint"]:
                    raise SystemExit("the picture is not what is under its own middle")
                if not (result["reachedPicture"] and result["tabLoading"]):
                    raise SystemExit("a real click on the last view did not reach it (window drag region?)")
                print("PASS: a native click reached Peekflow's last view and the tab loaded")
            finally:
                try:
                    m.call("Marionette:Quit", {"flags": ["eForceQuit"]})
                    process.wait(timeout=10)
                except Exception:
                    pass
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    main()
