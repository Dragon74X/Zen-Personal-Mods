#!/usr/bin/env python3
"""Check trusted link clicks and first-request handoffs in a disposable Zen profile."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import tempfile
from threading import Thread
import time

ROOT = Path(__file__).resolve().parents[1]
Marionette = runpy.run_path(str(ROOT / "tools/zen-smoke.py"))["Marionette"]


def wait_for(check, description, timeout=12):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if check():
            return
        time.sleep(.05)
    raise AssertionError(description)


def private_folder_checks(m):
    """Exercise real discarded tabs and folded rows in a separate private window."""
    result = m.script("""return (async()=>{
      const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const wait=async (predicate,label)=>{
        for(let n=0;n<250;n++){if(predicate())return;await pause(30);}
        throw Error(label);
      };
      const open=async()=>{
        const w=OpenBrowserWindow({private:true});
        await wait(()=>w.gBrowserInit?.delayedStartupFinished,"private startup");
        await w.gZenStartup.promiseInitialized;
        for(const mod of ["groupflow","tab-router"])
          Services.scriptloader.loadSubScript("chrome://sine/content/zz-"+mod+"/"+mod+".uc.js",w);
        await wait(()=>w.TabRouter && w.Groupflow,"private mods");
        return w;
      };
      const w=await open(), gb=w.gBrowser, result={};
      let second;
      const url=i=>fixture+"/app?private="+i;
      const add=i=>gb.addTab(url(i),{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});
      try {
        Services.prefs.setIntPref("zzgroup.folder-order",0);
        Services.prefs.setIntPref("zzgroup.collapse-loaded-limit",3);
        const tabs=Array.from({length:6},(_,i)=>add(i));
        gb.selectedTab=tabs[0];
        const group=gb.addTabGroup(tabs.slice(1),{label:"Private rows",insertBefore:tabs[1]});
        await wait(()=>tabs.every((t,i)=>t.linkedBrowser.currentURI.spec===url(i) && !t.hasAttribute("busy")),"load private tabs");
        group.collapsed=true;
        await wait(()=>group.collapsed && group.tabs.filter(t=>t.visible).length===3,"fold private rows");
        result.newestRows=group.collapsed && group.tabs.length===5 && tabs[5].visible && tabs[4].visible &&
          group.tabs.filter(t=>t.visible).length===3;
        const hidden=group.tabs.find(t=>!t.visible);
        if(!hidden) throw Error("expected a folded row");
        result.foldedSwitch=await w.TabRouter.selectOpenPage(w.TabRouter.tabURL(hidden),0,tabs[0]);
        await pause(100);
        result.foldedSelection=gb.selectedTab===hidden && hidden.visible && group.collapsed;
        gb.selectedTab=tabs[0];
        result.privateIsolation=!(await TabRouter.selectOpenPage(url(5),0,sourceTab)) &&
          !(await w.TabRouter.selectOpenPage(fixture+"/dest",0,tabs[0]));
        Services.prefs.setBoolPref("zzrouter.switch-to-open",false);
        const dup=add(1);
        await wait(()=>dup.linkedBrowser.currentURI.spec===url(1) && !dup.hasAttribute("busy"),"intentional copy");
        group.addTabs([dup]);
        Services.prefs.setBoolPref("zzrouter.switch-to-open",true);
        await gb.prepareDiscardBrowser(tabs[1]);
        gb.discardBrowser(tabs[1]);
        await wait(()=>tabs[1].hasAttribute("pending"),"discard first copy");
        result.liveFirst=await w.TabRouter.selectOpenPage(url(1),0,tabs[0]) && gb.selectedTab===dup &&
          tabs[1].hasAttribute("pending");
        gb.selectedTab=tabs[0];
        gb.removeTab(dup,{animate:false});
        await wait(()=>!dup.isConnected,"close copy");
        result.restoreAccepted=await w.TabRouter.selectOpenPage(url(1),0,tabs[0]);
        await wait(()=>gb.selectedTab===tabs[1] && !tabs[1].hasAttribute("pending") &&
          tabs[1].linkedBrowser.currentURI.spec===url(1) && !tabs[1].hasAttribute("busy"),"restore only remaining copy");
        result.restoredOnce=group.tabs.length===5 && tabs.every(t=>t.isConnected);
        w.Groupflow.setFolderPage(group,url(1));
        gb.removeTab(tabs[1],{animate:false});
        await wait(()=>tabs[1].hasAttribute("pending"),"unload folder page");
        w.Groupflow.openFolderPage(group);
        await wait(()=>gb.selectedTab===tabs[1] && !tabs[1].hasAttribute("pending") &&
          tabs[1].linkedBrowser.currentURI.spec===url(1),"restore folder page");
        result.homeRestored=group.tabs.length===5 && w.Groupflow.folderPage(group)===url(1);
        w.Groupflow.setFolderPage(group,"");
        second=await open();
        await wait(()=>Services.focus.activeWindow===second,"focus second private window");
        const focus=w.focus;
        try {
          w.focus=()=>{};
          result.refusedFocus=!(await second.TabRouter.selectOpenPage(url(1),0,second.gBrowser.selectedTab));
        } finally { w.focus=focus; }
        result.otherWindow=await second.TabRouter.selectOpenPage(url(5),0,second.gBrowser.selectedTab);
        await wait(()=>Services.focus.activeWindow===w && gb.selectedTab===tabs[5],"raise private destination");
        const key=path=>new URL(fixture).host+path;
        await wait(()=>{
          const pages=Services.ppmm.sharedData.get("zzrouter:open-pages");
          return pages?.has("p*|"+key("/app?private=5")) && pages.has("*|"+key("/dest")) &&
            !pages.has("*|"+key("/app?private=5")) && !pages.has("p*|"+key("/dest"));
        },"separate published private and normal links");
        result.privateKeys=true;
        window.privateTest=w;
        w.testTarget=tabs[5];
        w.testSource=tabs[0];
        w.testCount=gb.tabs.length;
        return result;
      } finally {
        Services.prefs.clearUserPref("zzgroup.folder-order");
        Services.prefs.clearUserPref("zzgroup.collapse-loaded-limit");
        Services.prefs.setBoolPref("zzrouter.switch-to-open",true);
        second?.close();
        if (!window.privateTest) w.close();
      }
    })();""")
    assert all(result.values()), result
    # Click a real private link with a same-URL private destination already open.
    address = m.script("return fixture+'/app?private=0'")
    m.call("Marionette:SetContext", {"value": "content"})
    for handle in m.call("WebDriver:GetWindowHandles"):
        m.call("WebDriver:SwitchToWindow", {"handle": handle})
        if m.script("return document.URL", "content") == address:
            break
    else:
        raise AssertionError("private source missing")
    m.script("document.getElementById('same').href='/app?private=5';return true", "content")
    el = m.call("WebDriver:FindElement", {"using": "css selector", "value": "#same"})
    m.call("WebDriver:ElementClick", {"id": next(iter(el["value"].values()))})
    wait_for(lambda: m.script("""return gBrowser.selectedTab===window.testTarget &&
      window.testSource.linkedBrowser.currentURI.spec.endsWith('?private=0') &&
      gBrowser.tabs.length===window.testCount"""), "private click reuses the same tab")
    result["privateClick"] = True
    return list(result)


def check(m, url):
    m.script("return gZenStartup.promiseInitialized.then(()=>true)")
    m.script("window.fixture=" + json.dumps(url) + """; window.openTestTab = path =>
      gBrowser.addTab(fixture+path, {triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});
      window.sourceTab=openTestTab('/source'); window.destTab=openTestTab('/dest'); gBrowser.selectedTab=sourceTab;
      sourceTab.linkedBrowser.loadURI(Services.io.newURI(fixture+'/source'), {
        triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()}); return true;""")
    wait_for(lambda: m.script("return [sourceTab,destTab].every(t=>t.linkedBrowser.currentURI.spec.startsWith(fixture) && !t.hasAttribute('busy'))"), "load fixtures")
    m.script("""const dir=Services.dirsvc.get("ProfD",Ci.nsIFile);dir.append("chrome");dir.append("chrome.manifest");
      window.testChrome=Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup)
        .registerChrome(Services.io.newFileURI(dir),[["content","sine","sine-mods/"]]);
      return true;""")
    m.script((ROOT / "tab-router/tab-router.uc.js").read_text() + "\nreturn true;")
    wait_for(lambda: m.script("return !!window.TabRouter && Services.ppmm.sharedData.get('zzrouter:open-pages')?.size > 0"), "publish open pages")

    def click(selector, button=0):
        m.call("Marionette:SetContext", {"value": "content"})
        for handle in m.call("WebDriver:GetWindowHandles"):
            m.call("WebDriver:SwitchToWindow", {"handle": handle})
            if m.script("return document.URL", "content") == url + "/source":
                break
        else:
            raise AssertionError("source missing")
        el = m.call("WebDriver:FindElement", {"using": "css selector", "value": selector})
        if button == 0:
            m.call("WebDriver:ElementClick", {"id": next(iter(el["value"].values()))})
        else:
            m.call("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"},
                "actions": [{"type": "pointerMove", "origin": el["value"], "x": 0, "y": 0},
                            {"type": "pointerDown", "button": button}, {"type": "pointerUp", "button": button}]}]})

    def reset():
        m.script("""gBrowser.selectedTab=sourceTab;
          sourceTab.linkedBrowser.loadURI(Services.io.newURI(fixture+'/source'), {
          triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});return true;""")
        wait_for(lambda: m.script("return sourceTab.linkedBrowser.currentURI.spec===fixture+'/source' && !sourceTab.hasAttribute('busy')"), "reset source")
        time.sleep(.35)

    # Capture one real preview with document and per-link referrer policies.
    m.script((ROOT / "peekflow/peekflow.uc.js").read_text() + "\nreturn true;")
    wait_for(lambda: m.script("return !!window.Peekflow"), "start Peekflow")
    captured = m.script("""return sourceTab.linkedBrowser.browsingContext.currentWindowGlobal.getActor('ZzPeekPage')
      .sendQuery('capture').then(({links,items})=>({
        normal:links.find(l=>l.href.endsWith('/fresh'))?.policy===Ci.nsIReferrerInfo.ORIGIN,
        privateLink:links.find(l=>l.href.endsWith('/quiet'))?.policy===Ci.nsIReferrerInfo.NO_REFERRER,
        frameNative:items.some(i=>i.path==='#frame'),
        baseBlank:links.find(l=>l.href.endsWith('/base'))?.blank===true}));""")
    assert all(captured.values()), captured
    # Click the actual visible tab row through the browser's pointer input.
    target = m.script("""const r=destTab.getBoundingClientRect();
      if (!r.width || !r.height) throw new Error('Tab row is not visible');
      return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)];""")
    m.call("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "sidebar", "parameters": {"pointerType": "mouse"},
        "actions": [{"type": "pointerMove", "origin": "viewport", "x": target[0], "y": target[1]},
                    {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
    wait_for(lambda: m.script("return gBrowser.selectedTab===destTab"), "select visible sidebar tab")
    reset()
    # A successful selection leaves the original page intact.
    click("#same")
    wait_for(lambda: m.script("return gBrowser.selectedTab===destTab && sourceTab.linkedBrowser.currentURI.spec===fixture+'/source'"), "select existing tab")
    reset()
    m.script("window.routeTab=openTestTab('/app#/inbox');return true;")
    wait_for(lambda: m.script("return routeTab.linkedBrowser.currentURI.spec.endsWith('#/inbox') && !routeTab.hasAttribute('busy')"), "open other application route")
    reset()
    click("#route")
    wait_for(lambda: m.script("return gBrowser.selectedTab===sourceTab && sourceTab.linkedBrowser.currentURI.spec===fixture+'/app#/settings' && routeTab.linkedBrowser.currentURI.spec.endsWith('#/inbox')"), "distinct application hash routes must navigate")
    reset()
    # Zen's API resolves without selecting when a concurrent workspace switch holds its lock.
    m.script("window.nativeSelect=gZenWorkspaces.switchTabIfNeeded;gZenWorkspaces.switchTabIfNeeded=async()=>{};return true")
    click("#same")
    wait_for(lambda: m.script("return sourceTab.linkedBrowser.currentURI.spec===fixture+'/dest'"), "refused switch must navigate source")
    reset()
    m.script("window.beforeTabs=new Set(gBrowser.tabs);return true")
    click("#same", button=1)
    wait_for(lambda: m.script("return [...gBrowser.tabs].filter(t=>!beforeTabs.has(t)&&t.linkedBrowser.currentURI.spec===fixture+'/dest').length===1"), "refused middle-click must open exactly one destination")
    assert m.script("return sourceTab.linkedBrowser.currentURI.spec===fixture+'/source'")
    reset()
    m.script("window.beforeTabs=new Set(gBrowser.tabs); return true")
    click("#blank")
    wait_for(lambda: m.script("return [...gBrowser.tabs].some(t=>!beforeTabs.has(t)&&t.linkedBrowser.currentURI.spec===fixture+'/dest')"), "refused switch must open requested tab")
    reset()
    m.script("window.firstRequest=openTestTab('/dest');return true")
    wait_for(lambda: m.script("return firstRequest.isConnected && firstRequest.linkedBrowser.currentURI.spec===fixture+'/dest' && !firstRequest.hasAttribute('busy')"), "refused first-request switch must leave original tab loaded")
    m.script("gZenWorkspaces.switchTabIfNeeded=nativeSelect;return true")
    reset()
    click("#frame")
    wait_for(lambda: m.script("return document.querySelector('iframe').contentWindow.location.pathname==='/dest'", "content"), "named target must navigate its frame")
    assert m.script("return gBrowser.selectedTab===sourceTab")
    reset()
    m.script((ROOT / "groupflow/groupflow.uc.js").read_text() + "\nreturn true;")
    wait_for(lambda: m.script("return !!window.Groupflow?.setFolderPage"), "start folder pages")
    m.script("""window.homeGroup=gBrowser.addTabGroup([sourceTab],{label:'Home',insertBefore:sourceTab});
      Groupflow.setFolderPage(homeGroup,fixture+'/source');return true;""")
    wait_for(lambda: m.script("return Services.ppmm.sharedData.get('zzrouter:page-tabs').has(sourceTab.linkedBrowser.browserId)"), "publish folder")

    def child_click(selector, path):
        m.script("window.beforeTabs=new Set(gBrowser.tabs);return true")
        click(selector)
        wait_for(lambda: m.script("return gBrowser.selectedTab.linkedBrowser.currentURI.spec") == url + path, "open " + path)
        result = m.script("""return {home:sourceTab.linkedBrowser.currentURI.spec===fixture+'/source',
          saved:Groupflow.folderPage(homeGroup)===fixture+'/source', child:gBrowser.selectedTab.group===homeGroup &&
          !beforeTabs.has(gBrowser.selectedTab), count:gBrowser.tabs.filter(t=>!beforeTabs.has(t)).length}""")
        assert result == {"home": True, "saved": True, "child": True, "count": 1}, (selector, result)
        m.script("""const child=gBrowser.selectedTab;Groupflow.openFolderPage(homeGroup);
          gBrowser.removeTab(child,{animate:false});return true;""")
        wait_for(lambda: m.script("return gBrowser.selectedTab===sourceTab && sourceTab.linkedBrowser.currentURI.spec===fixture+'/source'"), "return to folder home")

    child_click("#new", "/fresh")
    child_click("#tracked", "/tracked")
    m.script("gZenWorkspaces.switchTabIfNeeded=async()=>{};return true")
    child_click("#same", "/dest")
    m.script("""gZenWorkspaces.switchTabIfNeeded=nativeSelect;
      sourceTab.linkedBrowser.loadURI(Services.io.newURI(fixture+'/app'), {
        triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});return true;""")
    wait_for(lambda: m.script("return sourceTab.linkedBrowser.currentURI.spec===fixture+'/app' && !sourceTab.hasAttribute('busy')"), "navigate away")
    assert m.script("return Groupflow.openFolderPage(homeGroup)")
    wait_for(lambda: m.script("return gBrowser.selectedTab===sourceTab && sourceTab.linkedBrowser.currentURI.spec===fixture+'/source' && !sourceTab.hasAttribute('busy')"), "recover original folder page")
    m.script("Groupflow.setFolderPage(homeGroup,'');return true")
    reset()
    # Advertise a stale folder page as happens between a tab losing its mark and the next publication.
    m.script("""Services.ppmm.sharedData.set('zzrouter:page-tabs',new Set([sourceTab.linkedBrowser.browserId]));
      Services.ppmm.sharedData.flush(); return true;""")
    time.sleep(.2)
    click("#new")
    wait_for(lambda: m.script("return sourceTab.linkedBrowser.currentURI.spec===fixture+'/fresh'"), "removed folder mark must fall back to source navigation")
    # One page however it was written: query order, and two tabs opened in the same breath.
    result = m.script("""return (async()=>{
      const pause=ms=>new Promise(r=>setTimeout(r,ms));
      const ready=t=>t.linkedBrowser.currentURI.spec.startsWith(fixture) && !t.hasAttribute('busy');
      const settle=async f=>{for(let n=0;n<100&&!f();n++) await pause(50);};
      const ordered=openTestTab('/app?a=1&b=2'); await settle(()=>ready(ordered)); await pause(300);
      const swapped=await TabRouter.selectOpenPage(fixture+'/app?b=2&a=1',0,sourceTab) && gBrowser.selectedTab===ordered;
      const pair=[openTestTab('/tracked?same=1'),openTestTab('/tracked?same=1')];
      await settle(()=>pair.filter(t=>t.isConnected).length===1); await pause(500);
      const left=pair.filter(t=>t.isConnected);
      const out={queryOrder:swapped, sameBreath:left.length===1};
      gBrowser.selectedTab=sourceTab;
      for(const t of [ordered,...left]) gBrowser.removeTab(t,{animate:false});
      return out;
    })();""")
    assert all(result.values()), result
    return ["query order", "same breath", "distinct application hash routes", "sidebar tab click", "middle-click fallback", "preview document policy", "preview link policy", "preview named frame", "preview base target", "trusted duplicate", "refused same-tab switch", "refused new-tab switch", "first request retained", "named frame", "stale folder page", "folder child", "folder tracking link", "folder switch fallback", "folder home recovery"] + private_folder_checks(m)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zen", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        pages = folder / "pages"
        pages.mkdir()
        for page in ("dest", "fresh", "source", "app", "tracked"):
            (pages / page).write_text('<!doctype html><title>Routing test</title><base target="_blank"><a target="_self" id="same" href="/dest">Same</a> <a id="blank" target="_blank" href="/dest">Blank</a> <a id="frame" target="inner" href="/dest">Frame</a> <a id="new" target="_self" href="/fresh">New</a> <a href="/quiet" referrerpolicy="no-referrer">Quiet</a> <a href="/base">Base</a> <a id="route" target="_self" href="/app#/settings">Settings</a><a target="_self" id="tracked" href="/tracked" ping="/stats">Tracked</a><iframe name="inner"></iframe>')
        class Pages(SimpleHTTPRequestHandler):
            def end_headers(self):
                self.send_header("Referrer-Policy", "origin")
                super().end_headers()

            def guess_type(self, path):
                return "text/html"
            def log_message(self, *_):
                pass
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(Pages, directory=pages)) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            profile = folder / "profile"
            shutil.copytree(ROOT / "tab-router", profile / "chrome/sine-mods/zz-tab-router")
            shutil.copytree(ROOT / "peekflow", profile / "chrome/sine-mods/zz-peekflow")
            shutil.copytree(ROOT / "groupflow", profile / "chrome/sine-mods/zz-groupflow")
            (profile / "chrome/chrome.manifest").write_text("")
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                port = s.getsockname()[1]
            prefs = {"marionette.port": port, "browser.shell.checkDefaultBrowser": False, "zen.welcome-screen.seen": True, "zen.welcome-screen.enabled": False, "browser.aboutwelcome.enabled": False, "zzrouter.switch-to-open": True, "zzrouter.enabled": False}
            (profile / "user.js").write_text("\n".join(f"user_pref({json.dumps(k)},{json.dumps(v)});" for k,v in prefs.items()))
            env = {**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"}
            with (folder / "browser.log").open("w") as log:
                launcher_args = ["-wait-for-browser"] if os.name == "nt" else []
                process = subprocess.Popen([str(args.zen.resolve()), *launcher_args, "--headless", "--no-remote", "--profile", str(profile), "--marionette", "--remote-allow-system-access"], stdout=log, stderr=log, env=env)
                client = None
                try:
                    def ready():
                        try:
                            with socket.create_connection(("127.0.0.1",port), timeout=.1):
                                return True
                        except OSError:
                            return False
                    wait_for(ready, "start Zen", timeout=45)
                    client = Marionette(port)
                    result = check(client, f"http://127.0.0.1:{server.server_port}")
                    print(json.dumps(result))
                finally:
                    if client:
                        try:
                            client.call("Marionette:Quit", {"flags": ["eAttemptQuit"]})
                        except (ConnectionError, OSError):
                            pass
                        finally:
                            client.sock.close()
                    if client is None and process.poll() is None:
                        process.terminate()
                    try:
                        process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                    server.shutdown()

if __name__ == "__main__":
    main()
