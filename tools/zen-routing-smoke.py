#!/usr/bin/env python3
"""Native folder/container regression check in a disposable profile.

python tools/zen-routing-smoke.py --zen /path/to/zen [--atg /path/to/Advanced-Tab-Groups]
Requires the same Pillow dependency as zen-smoke.py. Never uses a real profile.
"""
import argparse
import json
import re
from pathlib import Path
import runpy
import socket
import subprocess
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

Marionette = runpy.run_path(str(Path(__file__).with_name("zen-smoke.py")))["Marionette"]


class Page(BaseHTTPRequestHandler):
    posts = []

    def do_POST(self):
        self.posts.append(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode())
        self.send_response(302)
        self.send_header("Location", "/native-result")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path == "/external-short":
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{self.server.server_port}/native-external-redirect")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path == "/slowframe":
            time.sleep(1.5)
        frame = '<iframe src="/slowframe"></iframe>' if self.path.startswith("/frames") else ""
        port = self.server.server_port
        links = (f'<a id="native" target="_blank" href="http://localhost:{port}/native-state">Route</a>'
                 f'<a id="opener" target="_blank" rel="opener" href="http://localhost:{port}/native-opener">Opener</a>'
                 f'<a id="reverse" target="_blank" href="http://127.0.0.1:{port}/native-back">Reverse</a>'
                 f'<form id="post" method="post" target="_blank" action="http://localhost:{port}/native-post">'
                 '<input name="draft" value="keep this"></form>')
        state = '<script>sessionStorage.setItem("site-state","keep")</script>' if self.path.startswith("/native-") else ""
        body = ('<title>Routing fixture</title><link rel="icon" href="data:image/svg+xml,'
                '%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%2216%22%3E'
                '%3Crect width=%2216%22 height=%2216%22 fill=%22red%22/%3E%3C/svg%3E">'
                '<input id="draft">' + frame + links + state).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass

    def log_message(self, *_args):
        pass


HELPERS = """
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const until = async fn => {
    for (let i=0; i<200; i++) { if (fn()) return; await pause(50); }
    throw new Error('Fixture timed out');
  };
  const group = name => [...document.querySelectorAll('tab-group')].find(g => g.label === name);
  const add = (url, ctx=1) => gBrowser.addTab(url, {userContextId:ctx,
    triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal(), skipAnimation:true});
  const loaded = async t => { gBrowser.selectedTab=t;
    await until(() => /^http:/.test(t.linkedBrowser.currentURI.spec) && !t.hasAttribute('busy') && t.getAttribute('image'));
  };
"""


def check_native_routes(m, root):
    m.script("return (async()=>{" + HELPERS + """
      window.routeSource=group('Source').tabs[0];
      const source=gZenWorkspaces.getWorkspaceFromId(routeSource.getAttribute('zen-workspace-id'));
      source.containerTabId=1; gZenWorkspaces.saveWorkspace(source);
      window.routeSourceID=source.uuid;
      window.routeTarget=await gZenWorkspaces.createAndSaveWorkspace('Native destination',undefined,false,2);
      for(const [reference,matchType,openIn] of [
        ['localhost','contains',routeTarget.uuid],
        [fixtureURL+'/native-back','equal-to',source.uuid],
      ]) {
        const rule=gZenSpaceRoutingManager.createNewRoute();
        Object.assign(rule,{reference,matchType,openIn});gZenSpaceRoutingManager.updateRoute(rule);
      }
      gZenSpaceRoutingManager.saveRoutes();
      await gZenWorkspaces.changeWorkspace(source);gBrowser.selectedTab=routeSource;
      return true;
    })();""")
    results = {}
    for name, source, action, path, ctx in [
        ("nativeBlankLink", "/source", "native", "/native-state", 2),
        ("nativeOpenerLink", "/source", "opener", "/native-opener", 2),
        ("nativeReverseRule", "/native-state", "reverse", "/native-back", 1),
        ("nativePostRedirect", "/source", "post", "/native-result", 1),
        ("nativeExternal", "/source", "external", "/native-external", 2),
        ("nativeExternalRedirect", "/source", "external-redirect", "/native-external-redirect", 2),
    ]:
        # Select the content handle, not merely gBrowser.selectedTab: Marionette
        # otherwise keeps addressing the original about:blank document.
        m.script("return (async()=>{ const suffix=" + json.dumps(source) + """;
          const tab=[...document.querySelectorAll('tab')].find(t=>t.linkedBrowser?.currentURI?.spec.endsWith(suffix));
          await gZenWorkspaces.changeWorkspace(gZenWorkspaces.getWorkspaceFromId(tab.getAttribute('zen-workspace-id')));
          gBrowser.selectedTab=tab;return true; })();""")
        if action.startswith("external"):
            # Firefox's OS-link entry point, with a source tab in container 1.
            m.script("""
              const url=""" + ("fixtureURL+'/external-short'" if action == "external-redirect" else
                    "fixtureURL.replace('127.0.0.1','localhost')+" + json.dumps(path)) + """;
              window.browserDOMWindow.openURI(Services.io.newURI(url),null,
                Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL,
                Services.scriptSecurityManager.getSystemPrincipal());return true;
            """)
        else:
            m.call("Marionette:SetContext", {"value": "content"})
            for handle in m.call("WebDriver:GetWindowHandles"):
                m.call("WebDriver:SwitchToWindow", {"handle": handle})
                if m.script("return document.URL;", "content").endswith(source):
                    break
            else:
                raise AssertionError("Fixture source tab missing: " + source)
            method = "submit" if action == "post" else "click"
            m.script(f"document.getElementById({json.dumps(action)}).{method}(); return true;", "content")
        result = m.script("return (async()=>{" + HELPERS + """
          const path=""" + json.dumps(path) + """;
          const matches=()=>[...document.querySelectorAll('tab')].filter(t=>!t.closing && t.linkedBrowser?.currentURI?.spec.endsWith(path));
          await until(()=>matches().length && !matches()[0].hasAttribute('busy'));
          await pause(500);
          const tabs=matches(), t=tabs[0];await gBrowser.prepareDiscardBrowser(t);
          const state=JSON.parse(SessionStore.getTabState(t));
          return {count:tabs.length,ctx:t.userContextId,
            workspace:t.getAttribute('zen-workspace-id')===(path==='/native-back'?routeSourceID:routeTarget.uuid),
            storage:Object.keys(state.storage||{}).some(key=>key.endsWith('^userContextId='+t.userContextId))};
        })();""")
        assert result == {"count": 1, "ctx": ctx, "workspace": True, "storage": True}, (name, result)
        results[name] = True
        if action == "opener":
            # Reinject between link tests to exercise observer retirement.
            m.script((root / "tab-router/tab-router.uc.js").read_text() + "\nreturn true;")
    assert Page.posts == ["draft=keep+this"], Page.posts
    return results


def check_rim_geometry(m):
    result=m.script("return (async()=>{" + HELPERS + """
      const prefs=['zzgroup.corner.mode','zzgroup.subfolder.states','zzgroup.subfolder.include-folders'];
      const before=[Services.prefs.getIntPref(prefs[0],0),...prefs.slice(1).map(k=>Services.prefs.getBoolPref(k,false))];
      const selected=gBrowser.selectedTab, outside=add('about:blank'), compact=gZenCompactModeManager.preference;
      const nodes=['Root','Child','Grandchild'].map(group);
      nodes.push(...[...document.querySelectorAll('zen-folder')].filter(g=>['Folder','Subfolder'].includes(g.label)));
      const geometry=node=>{const s=getComputedStyle(node);return [s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius,s.cornerShape];};
      let checks=0;const failures=[];
      try {
        Services.prefs.setBoolPref(prefs[1],true);Services.prefs.setBoolPref(prefs[2],true);Groupflow.refresh();
        for(const compactMode of [false,true])for(const mode of [0,1,2,3,4,5,6,7]) {
          gZenCompactModeManager.preference=compactMode;Services.prefs.setIntPref(prefs[0],mode);
          for(const state of ['ordinary','hover','active']) {
            gBrowser.selectedTab=state==='active'?group('Grandchild').tabs[0]:outside;
            for(const node of nodes){const h=node.labelContainerElement;if(state==='hover')InspectorUtils.addPseudoClassLock(h,':hover');else InspectorUtils.removePseudoClassLock(h,':hover');}
            await pause(10);
            for(const node of nodes){
              const h=node.labelContainerElement,rim=h.querySelector('.zzgf-rim');
              if(!rim)throw Error('Missing rim: '+node.label);
              const head=geometry(h),r=geometry(rim),s=getComputedStyle(h,'::before');
              const fill=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius,s.cornerShape];
              checks++;if(JSON.stringify(head)!==JSON.stringify(r)||JSON.stringify(head)!==JSON.stringify(fill))failures.push({name:node.label,compactMode,mode,state,head,r,fill});
            }
          }
        }
      } finally {
        for(const node of nodes)InspectorUtils.removePseudoClassLock(node.labelContainerElement,':hover');
        Services.prefs.setIntPref(prefs[0],before[0]);prefs.slice(1).forEach((k,i)=>Services.prefs.setBoolPref(k,before[i+1]));
        gZenCompactModeManager.preference=compact;gBrowser.selectedTab=selected;gBrowser.removeTab(outside);
      }
      return {rimGeometryChecks:checks,deviceScale:devicePixelRatio,failures};
    })();""")
    assert not result['failures'], result
    result.pop('failures')
    return result


def check_subfolder_styles(m):
    profiles = {
        "inactive": {"tint": "31%", "opacity": "0.32", "direction": 1, "end-mode": 0,
                     "end-tint": "41%", "spread": "53%", "sheen": False, "rim": False,
                     "glow": False, "label-color": "#a1b2c3",
                     "rim-direction": 1, "rim-reach": "42%"},
        "hover": {"tint": "47%", "opacity": "0.54", "direction": 4, "end-mode": 1,
                  "end-tint": "23%", "spread": "79%", "sheen": True, "rim": True,
                  "glow": True, "label-color": "#b2c3d4",
                  "rim-direction": 2, "rim-reach": "67%"},
        "active": {"tint": "63%", "opacity": "0.76", "direction": 3, "end-mode": 3,
                   "end-tint": "35%", "spread": "91%", "sheen": False, "rim": True,
                   "glow": False, "label-color": "#c3d4e5",
                   "rim-direction": 4, "rim-reach": "83%"},
    }
    baseline = m.script("return (async()=>{" + HELPERS + """
      const compact=gZenCompactModeManager.preference;
      gZenCompactModeManager.preference=false;
      const outside=add('about:blank'),selected=gBrowser.selectedTab;
      gBrowser.selectedTab=outside;await pause(250);
      const read=g=>{
        const h=g.labelContainerElement,s=getComputedStyle(h),p=getComputedStyle(h,'::before');
        const rim=h.querySelector('.zzgf-rim'),rs=rim&&getComputedStyle(rim);
        return {tokens:Object.fromEntries(['--zzgf-accent','--zzgf-raw','--tab-group-color',
            '--zzgf-state-a','--zzgf-state-b','--zzgf-state-dir','--zzgf-state-spread','--zzgf-state-sheen']
            .map(k=>[k,s.getPropertyValue(k)])),background:s.backgroundImage,paint:p.backgroundImage,opacity:p.opacity,
          shadow:p.boxShadow,blur:p.backdropFilter,width:parseFloat(p.width),
          rim:rs?{display:rs.display,mask:rs.maskImage,shadow:rs.boxShadow}:null,
          label:getComputedStyle(g.labelElement).color,
          labelOpacity:getComputedStyle(g.labelElement).opacity,headerOpacity:s.opacity};
      };
      const ownGradient=(g,header=false,tint='25%')=>{
        const probe=document.createElement('span');
        const raw=getComputedStyle(g).getPropertyValue('--zzgf-raw');
        const end=header?`color-mix(in srgb,${raw} 0%,transparent)`:'transparent';
        probe.style.backgroundImage=`linear-gradient(to right,color-mix(in srgb,${raw} ${tint},transparent) 0%,${end} 50%)`;
        document.documentElement.append(probe);
        const expected=getComputedStyle(probe).backgroundImage;probe.remove();return expected;
      };
      const nativeFolder=[...document.querySelectorAll('zen-folder')].find(g=>g.label==='Folder');
      const baseline={root:read(group('Root')),folder:read(nativeFolder),child:read(group('Child'))};
      const prefs=[];
      for(const [state,values] of Object.entries(""" + json.dumps(profiles) + """)) {
        for(const [name,value] of Object.entries(values)) {
          const key='zzgroup.subfolder.'+state+'.'+name;
          const type=typeof value==='boolean'?'Bool':typeof value==='number'?'Int':'String';
          prefs.push([key,type,Services.prefs.prefHasUserValue(key),Services.prefs['get'+type+'Pref'](key,value),value]);
        }
      }
      window.subfolderStyleFixture={outside,selected,compact,read,baseline,prefs,nativeFolder,ownGradient,
        source:Services.prefs.getIntPref('zzgroup.color-source'),
        scope:Services.prefs.getBoolPref('zzgroup.subfolder.include-folders',false),
        tone:document.documentElement.style.getPropertyValue('--zzg-tone'),
        tonePriority:document.documentElement.style.getPropertyPriority('--zzg-tone')};
      Services.prefs.setBoolPref('zzgroup.subfolder.states',true);await pause(100);
      const current={root:read(group('Root')),folder:read(nativeFolder)};
      const visible=({tokens,rim,...paint})=>({...paint,rim:rim?.display==='none'?null:rim});
      return {untouched:JSON.stringify(visible(current.root))===JSON.stringify(visible(baseline.root)) &&
        JSON.stringify(visible(current.folder))===JSON.stringify(visible(baseline.folder)),
        labelOpacity:baseline.child.labelOpacity,headerOpacity:baseline.child.headerOpacity,
        folderLabelOpacity:baseline.folder.labelOpacity,folderHeaderOpacity:baseline.folder.headerOpacity,
        savedImage:baseline.child.background,rootImage:ownGradient(group('Root'),true),plainImage:ownGradient(group('Grandchild'))};
    })();""")
    assert baseline['untouched'], 'Subfolder states changed a root or native folder'

    def point(group_name=None):
        xy = m.script("return (async()=>{" + HELPERS + """
          const name=""" + json.dumps(group_name) + """;
          if(!name) return {x:800,y:400};
          const header=group(name).labelContainerElement;
          header.scrollIntoView({block:'nearest'});await pause(100);
          const r=header.getBoundingClientRect();
          return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
        })();""")
        m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
            'parameters': {'pointerType': 'mouse'}, 'actions': [
                {'type': 'pointerMove', 'duration': 0, 'x': xy['x'], 'y': xy['y']}]}]})
        return m.script("return (async()=>{" + HELPERS + """
          await pause(250);
          return Object.fromEntries(['Root','Child','Grandchild'].map(name=>[name,subfolderStyleFixture.read(group(name))]));
        })();""")

    def matches(value, state, native=False):
        p = profiles[state]
        colour = {"inactive": "rgb(161, 178, 195)", "hover": "rgb(178, 195, 212)", "active": "rgb(195, 212, 229)"}[state]
        direction = {"inactive": "270deg", "hover": "135deg", "active": "0deg"}[state]
        assert value['label'] == colour, (state, value)
        opacity_keys = ('folderHeaderOpacity', 'folderLabelOpacity') if native else ('headerOpacity', 'labelOpacity')
        assert value['opacity'] == p['opacity'] and value['headerOpacity'] == baseline[opacity_keys[0]] and value['labelOpacity'] == baseline[opacity_keys[1]], (state, value)
        assert value['width'] > 0 and direction in value['paint'] and p['spread'] in value['paint'], (state, value)
        assert value['blur'] == 'none', (state, value)   # folders blur nothing: Zen's panel does
        rim_direction = {"inactive": "90deg", "hover": "270deg", "active": "0deg"}[state]
        assert value['rim'] and rim_direction in value['rim']['mask'] and p['rim-reach'] in value['rim']['mask'], (state, value)

    try:
        # Defaults retain each folder's own palette across all three states.
        # A saved multi-colour gradient is an image, not a tab accent colour.
        def normalize(image):
            # Constant transparent layers allow interpolation. Compare the visible
            # paint, accepting equivalent native CSS colour/direction serialization.
            image=re.sub(r'rgba\([^()]+, 0\)', 'transparent', image)
            image=re.sub(r'color\(srgb [^()]+ / 0\)', 'transparent', image)
            image=image.replace('to right','90deg').replace('to left','270deg').replace('to top','0deg').replace('to bottom','180deg')
            parts=[];start=depth=0
            for i,c in enumerate(image):
                if c=='(':depth+=1
                elif c==')':depth-=1
                elif c==',' and depth==0:parts.append(image[start:i].strip());start=i+1
            parts.append(image[start:].strip())
            return ', '.join(p for p in parts if p!='none' and not (p.startswith('linear-gradient(') and not re.search(r'(?:rgb|color|hsl)\(',p)))
        default_inactive = point()
        default_hover = point('Child')
        default_plain_hover = point('Grandchild')
        m.script(HELPERS + "gBrowser.selectedTab=group('Grandchild').tabs[0];return true;")
        default_active = point('Grandchild')
        for values in (default_inactive, default_hover, default_plain_hover, default_active):
            assert normalize(values['Child']['paint']) == normalize(baseline['savedImage']), values
            assert normalize(values['Grandchild']['paint']) == normalize(baseline['plainImage']), values
            assert normalize(values['Root']['background']) == normalize(baseline['rootImage']), values
            assert all(values[name]['opacity'] == '1' and values[name]['blur'] == 'none'
                       for name in ('Child', 'Grandchild')), values
        m.script("document.documentElement.style.setProperty('--zzg-tone','100%');return true;")
        toned = point('Grandchild')
        assert all(toned[name][prop] == default_active[name][prop]
                   for name, prop in [('Root', 'background'), ('Child', 'paint'), ('Grandchild', 'paint')]), toned
        saved_tint = m.script("return (async()=>{" + HELPERS + """
          const f=subfolderStyleFixture,h=group('Child').labelContainerElement;
          const canvas=document.createElementNS('http://www.w3.org/1999/xhtml','canvas');
          canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
          const stops=(state=true)=>{
            const image=getComputedStyle(h,state?'::before':null).backgroundImage;
            const colors=image.match(/(?:rgba?|color)\\([^()]*\\)/g)||[];
            return colors.map(color=>{
              ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
              return [...ctx.getImageData(0,0,1,1).data];
            });
          };
          const normal=stops(),values=[];
          for(const tint of ['0%','12.5%','50%']) {
            for(const state of ['active','inactive','hover'])
              Services.prefs.setStringPref('zzgroup.subfolder.'+state+'.tint',tint);
            await pause(100);values.push(stops());
          }
          for(const state of ['active','inactive','hover'])
            Services.prefs.setStringPref('zzgroup.subfolder.'+state+'.tint','25%');
          const shared=['zzgroup.header-tint','zzgroup.active-tint'].map(k=>[k,Services.prefs.getStringPref(k)]);
          let sharedHalf;
          try {
            Services.prefs.setBoolPref('zzgroup.subfolder.states',false);
            for(const [key] of shared) Services.prefs.setStringPref(key,'12.5%');
            await pause(100);sharedHalf=stops(false);
          } finally {
            for(const [key,value] of shared) Services.prefs.setStringPref(key,value);
            Services.prefs.setBoolPref('zzgroup.subfolder.states',true);
          }
          return {normal,clear:values[0],half:values[1],strong:values[2],sharedHalf};
        })();""")
        assert len(saved_tint['normal']) >= 2 and all(c[3] == 0 for c in saved_tint['clear']), saved_tint
        assert all(abs(a[i]-b[i]) <= 1 for a, b in zip(saved_tint['normal'], saved_tint['strong']) for i in range(3)), saved_tint
        assert all(abs(b[3]-a[3]/2) <= 1 for a, b in zip(saved_tint['normal'], saved_tint['half'])), saved_tint
        assert [c for c in saved_tint['sharedHalf'] if c[3]] == [c for c in saved_tint['half'] if c[3]], saved_tint
        assert all(abs(b[3]-min(255,a[3]*2)) <= 1 for a, b in zip(saved_tint['normal'], saved_tint['strong'])), saved_tint
        container_image = m.script("return (async()=>{" + HELPERS + """
          Services.prefs.setIntPref('zzgroup.color-source',3);Groupflow.refresh();await pause(100);
          return subfolderStyleFixture.ownGradient(group('Child'));
        })();""")
        container = point('Child')
        assert normalize(container['Child']['paint']) == normalize(container_image) and container_image != normalize(baseline['savedImage']), container
        stronger_image = m.script("return (async()=>{" + HELPERS + """
          for(const state of ['active','inactive','hover'])
            Services.prefs.setStringPref('zzgroup.subfolder.'+state+'.tint','73%');
          await pause(100);return subfolderStyleFixture.ownGradient(group('Child'),false,'73%');
        })();""")
        stronger = point('Child')
        assert normalize(stronger['Child']['paint']) == normalize(stronger_image) and stronger_image != container_image, stronger
        m.script("""const f=subfolderStyleFixture;
          Services.prefs.setIntPref('zzgroup.color-source',f.source);Groupflow.refresh();
          document.documentElement.style.setProperty('--zzg-tone',f.tone,f.tonePriority);
          gBrowser.selectedTab=f.outside;
          for(const [key,type,,,value] of f.prefs) Services.prefs['set'+type+'Pref'](key,value);
          return true;
        """)
        inactive = point()['Child']
        matches(inactive, 'inactive')
        hover = point('Child')
        matches(hover['Child'], 'hover')
        matches(hover['Grandchild'], 'inactive')
        descendant_hover = point('Grandchild')
        matches(descendant_hover['Child'], 'inactive')
        matches(descendant_hover['Grandchild'], 'hover')
        m.script(HELPERS + "gBrowser.selectedTab=group('Grandchild').tabs[0];return true;")
        active = point()
        matches(active['Child'], 'active')
        matches(active['Grandchild'], 'active')
        hovered_active = point('Child')
        matches(hovered_active['Child'], 'hover')
        matches(hovered_active['Grandchild'], 'active')
        point()
        assert len({inactive['paint'], hover['Child']['paint'], active['Child']['paint']}) == 3
        assert inactive['shadow'] != hover['Child']['shadow'], hover
        scope = m.script("return (async()=>{" + HELPERS + """
          Services.prefs.setBoolPref('zzgroup.subfolder.include-folders',true);
          const f=subfolderStyleFixture;
          await until(()=>f.nativeFolder.labelContainerElement.querySelector('.zzgf-rim'));
          return {root:f.read(group('Root')),folder:f.read(f.nativeFolder)};
        })();""")
        matches(scope['root'], 'active')
        matches(scope['folder'], 'inactive', native=True)
        assert m.script("return (async()=>{" + HELPERS + """
          const f=subfolderStyleFixture,tab=add('about:blank',2);
          try {
            f.nativeFolder.addTabs([tab]);
            Services.prefs.setIntPref('zzgroup.color-source',3);Groupflow.refresh();await pause(100);
            const expected=getComputedStyle(tab).getPropertyValue('--identity-tab-color').trim();
            return !!expected && getComputedStyle(f.nativeFolder).getPropertyValue('--zzgf-raw').trim()===expected &&
              f.read(f.nativeFolder).paint.includes('linear-gradient');
          } finally {
            gBrowser.removeTab(tab);Services.prefs.setIntPref('zzgroup.color-source',f.source);Groupflow.refresh();
          }
        })();"""), 'Native folder state profile did not inherit its tab container color'
        m.script("Services.prefs.setBoolPref('zzgroup.subfolder.include-folders',false);return true;")
        assert m.script("return (async()=>{" + HELPERS + """
          const original=Services.prefs.getStringPref('zzgroup.label.color');
          try {
            Services.prefs.setStringPref('zzgroup.label.color','inherit');
            Services.prefs.setStringPref('zzgroup.subfolder.active.label-color','var(--zzgroup-label-color, inherit)');
            await pause(100);
            const expected=getComputedStyle(subfolderStyleFixture.nativeFolder.labelElement).color;
            return ['Child','Grandchild'].every(name=>getComputedStyle(group(name).labelElement).color===expected);
          } finally { Services.prefs.setStringPref('zzgroup.label.color',original); }
        })();"""), 'Active subfolder default label colour differs from native folder foreground'
        m.script("gBrowser.selectedTab=subfolderStyleFixture.outside;Services.prefs.setBoolPref('zzgroup.subfolder.states',false);return true;")
        point()
        assert m.script(HELPERS + "return JSON.stringify(subfolderStyleFixture.read(group('Child')))===JSON.stringify(subfolderStyleFixture.baseline.child);"), 'Disabling subfolder states did not restore legacy styling'
        return {"subfolderStateStyles": True, "subfolderHoverPrecedence": True,
                "subfolderHoverIsolation": True, "subfolderLegacyFallback": True, "subfolderDefaultForeground": True,
                "subfolderDefaultPalette": True, "subfolderSavedGradientStates": True,
                "folderToneIndependent": True, "subfolderContainerOverride": True,
                "subfolderTintStrength": True, "savedGradientTint": True, "nativeFolderContainer": True,
                "folderStateScope": True, "directionalFolderRim": True}
    finally:
        m.script("""const f=window.subfolderStyleFixture;
          Services.prefs.setBoolPref('zzgroup.subfolder.states',false);
          Services.prefs.setIntPref('zzgroup.color-source',f.source);
          Services.prefs.setBoolPref('zzgroup.subfolder.include-folders',f.scope);
          document.documentElement.style.setProperty('--zzg-tone',f.tone,f.tonePriority);
          for(const [key,type,had,value] of f.prefs) {
            if(had) Services.prefs['set'+type+'Pref'](key,value);else Services.prefs.clearUserPref(key);
          }
          gBrowser.selectedTab=f.selected;gBrowser.removeTab(f.outside);
          gZenCompactModeManager.preference=f.compact;
          delete window.subfolderStyleFixture;return true;
        """)


def check_sidebar_modes(m, atg):
    original = m.script("""return {compact:gZenCompactModeManager.preference,
      expanded:Services.prefs.getBoolPref('zen.view.sidebar-expanded'),
      height:Services.prefs.getStringPref('zzgroup.folder-height'),
      selected:gBrowser.selectedTab.id};""")
    try:
        # Force overflowing contents on every launch: hover chips formerly
        # covered the collapse target only after restored groups filled the list.
        m.script("Services.prefs.setStringPref('zzgroup.folder-height','120px');return true;")
        # Compact auto-hide and the narrower icon-only sidebar are independent
        # Zen modes. Drive both through Zen's own manager and pref observer.
        for compact, expanded in [(False, True), (True, True), (False, False), (True, False)]:
            m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                'parameters': {'pointerType': 'mouse'}, 'actions': [
                    {'type': 'pointerMove', 'duration': 0, 'x': 20, 'y': 200}]}]})
            layout = m.script("return (async()=>{" + HELPERS + """
              const compact=""" + json.dumps(compact) + ",expanded=" + json.dumps(expanded) + """;
              Services.prefs.setBoolPref('zen.view.sidebar-expanded',expanded);
              gZenCompactModeManager.preference=compact;
              document.getElementById('navigator-toolbox').setAttribute('zen-user-show','true');
              gBrowser.selectedTab=group('Root').tabs[0];
              for(const name of ['Root','Child','Grandchild']) group(name).collapsed=false;
              await pause(500);
              const toolbox=document.getElementById('navigator-toolbox').getBoundingClientRect();
              return ['Root','Child','Grandchild'].map(name=>{
                const g=group(name),h=g.labelContainerElement,r=h.getBoundingClientRect();
                const label=g.labelElement,ls=getComputedStyle(label),lr=label.getBoundingClientRect();
                return {name,width:r.width,height:r.height,inside:r.left>=toolbox.left-1 && r.right<=toolbox.right+1,
                  chipsFit:[...h.querySelectorAll('.zzgf-more,.zzgf-count')].every(e=>{
                    const b=e.getBoundingClientRect();return expanded?b.width>0&&b.left>=r.left&&b.right<=r.right:getComputedStyle(e).display==='none';}),
                  arrows:h.querySelectorAll('.zzgf-more').length,
                  labelFits:expanded?lr.width>30:ls.visibility==='hidden'||ls.display==='none'||parseFloat(ls.fontSize)===0,
                  x:Math.round(r.x+(expanded?r.width/2:3)),y:Math.round(r.y+r.height/2)};
              });
            })();""")
            assert all(x['width'] > 20 and x['height'] >= 30 and x['inside'] and x['labelFits'] and x['chipsFit'] for x in layout), (compact, expanded, layout)
            assert all(x['arrows'] == 0 for x in layout), ('Removed header arrows returned', compact, expanded, layout)
            # Real pointer hit testing catches clipped headers and controls that
            # synthetic .click() bypasses. A root press keeps the root visible.
            target = layout[0]
            for folded in (True, False):
                m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                    'parameters': {'pointerType': 'mouse'}, 'actions': [
                        {'type': 'pointerMove', 'duration': 0, 'x': target['x'], 'y': target['y']},
                        {'type': 'pointerDown', 'button': 0}, {'type': 'pointerUp', 'button': 0}]}]})
                value = m.script("return (async()=>{" + HELPERS + """
                  await pause(100);return {root:group('Root').collapsed,child:group('Child').collapsed};
                })();""")
                assert value == {'root': False, 'child': folded}, (compact, expanded, value)
            if not atg:
                # The X stays on the favicon's resting slot; hover slides only the favicon.
                assert m.script(HELPERS + """
                  const h=group('Root').labelContainerElement,icon=h.querySelector('.zzgf-icon');
                  const a=icon.getBoundingClientRect(),b=h.querySelector('.zzgf-close').getBoundingClientRect();
                  return Math.abs(a.x-(parseFloat(getComputedStyle(icon).translate)||0)-b.x)<1 && Math.abs(a.y-b.y)<1 &&
                    Math.abs(a.width-b.width)<1 && Math.abs(a.height-b.height)<1;
                """), ('Close button left the icon slot', compact, expanded)
        return {"compactSidebar": True, "expandedSidebar": True, "iconOnlySidebar": True, "overflowHeaderControls": True}
    finally:
        m.script("""const old=""" + json.dumps(original) + """;
          Services.prefs.setBoolPref('zen.view.sidebar-expanded',old.expanded);
          Services.prefs.setStringPref('zzgroup.folder-height',old.height);
          gZenCompactModeManager.preference=old.compact;
          document.getElementById('navigator-toolbox').removeAttribute('zen-user-show');
          gBrowser.selectedTab=document.getElementById(old.selected);return true;""")


def check_close_glyph_motion(m, root):
    sheet = (root / "iconflow/icons.css").resolve().as_uri()
    m.script("""
      const ss=Cc['@mozilla.org/content/style-sheet-service;1'].getService(Ci.nsIStyleSheetService);
      const uri=Services.io.newURI(""" + json.dumps(sheet) + """);
      ss.loadAndRegisterSheet(uri,ss.USER_SHEET);
      const prefs=[['zzicon.motion.close','Int',2],['zzicon.animate','Bool',true],['ui.prefersReducedMotion','Int',0]];
      window.closeMotionFixture={prefs:prefs.map(([k,t,d])=>[k,t,Services.prefs.prefHasUserValue(k),Services.prefs['get'+t+'Pref'](k,d)]),
        duration:document.documentElement.style.getPropertyValue('--zzicon-motion-duration'),
        compact:gZenCompactModeManager.preference,expanded:Services.prefs.getBoolPref('zen.view.sidebar-expanded')};
      gZenCompactModeManager.preference=false;Services.prefs.setBoolPref('zen.view.sidebar-expanded',true);
      document.documentElement.style.setProperty('--zzicon-motion-duration','10s');return true;
    """)
    checks = {}
    try:
        for name in ["Root", "Child"]:
            m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                'parameters': {'pointerType': 'mouse'}, 'actions': [
                    {'type': 'pointerMove', 'duration': 0, 'x': 800, 'y': 400}, {'type': 'pause', 'duration': 150}]}]})
            xy = m.script("return (async()=>{" + HELPERS + """
              const button=group(""" + json.dumps(name) + """).labelContainerElement.querySelector('.zzgf-close');
              Services.prefs.setIntPref('ui.prefersReducedMotion',0);
              for(let parent=button.closest('tab-group').group;parent;parent=parent.group)parent.collapsed=false;
              Groupflow.refresh();await pause(100);
              button.scrollIntoView({block:'nearest'});await pause(100);
              const r=button.getBoundingClientRect(),header=button.parentElement.getBoundingClientRect();
              return {button:{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)},
                header:{x:Math.round(header.right-8),y:Math.round(header.y+header.height/2)}};
            })();""")
            m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                'parameters': {'pointerType': 'mouse'}, 'actions': [
                    {'type': 'pointerMove', 'duration': 0, **xy['header']}, {'type': 'pause', 'duration': 250}]}]})
            # Hover changes header controls and may move the close button. Use
            # its settled bounds rather than the pre-hover position.
            xy = m.script("""const r=[...document.querySelectorAll('tab-group')].find(g=>g.label===""" + json.dumps(name) + """)
              .labelContainerElement.querySelector('.zzgf-close').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};""")
            m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                'parameters': {'pointerType': 'mouse'}, 'actions': [{'type': 'pointerMove', 'duration': 0, **xy}]}]})
            result = m.script("return (async()=>{" + HELPERS + """
              const button=group(""" + json.dumps(name) + """).labelContainerElement.querySelector('.zzgf-close'),checks={};
              await pause(50);
              const background=getComputedStyle(button).backgroundColor,rect=button.getBoundingClientRect();
              for(const [name,mode,on,reduced,expected] of [
                ['spin',2,true,0,'zzicon-spin-back'],['turn',3,true,0,'zzicon-turn-back'],
                ['none',1,true,0,'none'],['disabled',2,false,0,'none'],['reduced',2,true,1,'none']]) {
                Services.prefs.setIntPref('zzicon.motion.close',mode);
                Services.prefs.setBoolPref('zzicon.animate',on);
                Services.prefs.setIntPref('ui.prefersReducedMotion',reduced);await pause(50);
                const animation=button.getAnimations({subtree:true}).find(a=>a.animationName===expected);
                if(animation){animation.pause();animation.currentTime=5000;await pause(20);}
                const host=getComputedStyle(button),glyph=getComputedStyle(button,'::before'),after=button.getBoundingClientRect();
                checks[name]=button.matches(':hover') && host.animationName==='none' && host.rotate==='none' &&
                  host.transform==='none' && host.backgroundColor===background && after.width===rect.width && after.height===rect.height &&
                  glyph.animationName===expected && (expected==='none' || parseFloat(glyph.rotate)<-1) &&
                  matchMedia('(prefers-reduced-motion: reduce)').matches===!!reduced;
                if(!checks[name])throw new Error(JSON.stringify({group:button.closest('tab-group').label,name,
                  hover:button.matches(':hover'),animation:host.animationName,rotate:host.rotate,transform:host.transform,
                  background,actualBackground:host.backgroundColor,before:rect.toJSON(),after:after.toJSON(),
                  glyphAnimation:glyph.animationName,glyphRotate:glyph.rotate,expected,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches}));
              }
              return checks;
            })();""")
            checks.update({f'closeGlyph{name}_{mode}': value for mode, value in result.items()})
        assert all(checks.values()), checks
        return checks
    finally:
        m.script("""
          const f=closeMotionFixture,ss=Cc['@mozilla.org/content/style-sheet-service;1'].getService(Ci.nsIStyleSheetService);
          ss.unregisterSheet(Services.io.newURI(""" + json.dumps(sheet) + """),ss.USER_SHEET);
          for(const [k,t,had,v] of f.prefs) {if(had)Services.prefs['set'+t+'Pref'](k,v);else Services.prefs.clearUserPref(k);}
          if(f.duration)document.documentElement.style.setProperty('--zzicon-motion-duration',f.duration);
          else document.documentElement.style.removeProperty('--zzicon-motion-duration');
          gZenCompactModeManager.preference=f.compact;Services.prefs.setBoolPref('zen.view.sidebar-expanded',f.expanded);
          delete window.closeMotionFixture;return true;
        """)


def check_collapsed_loaded(m):
    result = m.script("return (async()=>{" + HELPERS + """
      const selected=gBrowser.selectedTab, root=group('Root'), child=group('Child'), deep=group('Grandchild');
      const compact=gZenCompactModeManager.preference;
      const expanded=Services.prefs.getBoolPref('zen.view.sidebar-expanded');
      const limitPref='zzgroup.collapse-loaded-limit', hadLimit=Services.prefs.prefHasUserValue(limitPref), limit=Services.prefs.getIntPref(limitPref,3);
      const keepLast=Services.prefs.getBoolPref('zzgroup.collapse-keep-last-used',false);
      Services.prefs.setBoolPref('zzgroup.collapse-keep-last-used',true);
      const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);
        return r.width>0 && r.height>=28 && s.visibility==='visible' && Number(s.opacity)>0;};
      const hidden=e=>e.getBoundingClientRect().height===0;
      const accessible=t=>t.visible && !t.hasAttribute('aria-hidden') && gBrowser.tabContainer.ariaFocusableItems.includes(t);
      let serial=0;
      const addTabs=()=>Array.from({length:3},()=>add(fixtureURL+'/collapse-'+serial++));
      const leafTabs=addTabs(), leaf=gBrowser.addTabGroup(leafTabs,{label:'Collapsed leaf fixture',insertBefore:leafTabs[0]});
      const folderTabs=addTabs(), subTabs=addTabs();
      const folder=gZenFolders.createFolder(folderTabs,{label:'Collapsed native fixture',renameFolder:false});
      const sub=gZenFolders.createFolder(subTabs,{label:'Collapsed native child',renameFolder:false,
        insertAfter:folder.groupContainer.lastElementChild});
      const extra=add(fixtureURL+'/collapse-extra');deep.addTabs([extra]);
      const deepTabs=[...deep.tabs], outside=add('about:blank');
      const fixtures=[...leafTabs,...folderTabs,...subTabs,extra,outside];
      const cases=[[[leaf],leafTabs,'collapsedLeafLoaded'],[[root,child,deep],deepTabs,'collapsedNestedLoaded'],
        [[folder,sub],subTabs,'collapsedNativeLoaded']];
      const checks={collapsedLeafLoaded:true,collapsedNestedLoaded:true,collapsedNativeLoaded:true,
        collapsedPendingHidden:true,collapsedLastUsedUnloaded:true,collapsedSelectionMoves:true,
        collapsedNativeAccessibility:true,collapsedMixedLoaded:true,expandedRestoresRows:true,
        collapsedSplitLayout:true,collapsedHiddenGuard:true};
      const failures=[];
      const discard=async tabs=>{
        await Promise.all(tabs.map(t=>gBrowser.prepareDiscardBrowser(t)));
        for(const t of tabs)if(!gBrowser.discardBrowser(t,true))throw new Error('Fixture discard rejected: '+t.id);
        await until(()=>tabs.every(t=>t.hasAttribute('pending') && !t.linkedPanel));
      };
      try {
        for(const t of [...leafTabs,...folderTabs,...subTabs,...deepTabs])await loaded(t);
        for(const [,tabs] of cases){gBrowser.selectedTab=tabs[0];await pause(20);}
        gBrowser.selectedTab=outside;
        for(const unloaded of [false,true]) {
          if(unloaded)await discard(cases.flatMap(([,tabs])=>tabs.slice(0,2)));
          for(const compactMode of [false,true])for(const expandedMode of [true,false])for(const enabled of [true,false]) {
            Services.prefs.setBoolPref('zen.view.sidebar-expanded',expandedMode);
            gZenCompactModeManager.preference=compactMode;
            Services.prefs.setBoolPref('zzgroup.enabled',enabled);
            document.getElementById('navigator-toolbox').setAttribute('zen-user-show','true');
            for(const [path] of cases)for(const g of path)g.collapsed=false;
            await pause(80);
            const heights=cases.map(([path])=>path.map(g=>g.labelContainerElement.getBoundingClientRect().height));
            for(const [path] of cases)for(const g of path.toReversed())g.collapsed=true;
            await pause(250);
            for(const [i,[path,tabs,key]] of cases.entries()) {
              const expected=unloaded?[tabs[0],tabs[2]]:tabs;
              const shown=path.every((g,j)=>g.collapsed && visible(g.labelContainerElement) &&
                Math.abs(g.labelContainerElement.getBoundingClientRect().height-heights[i][j])<1 &&
                g.labelElement.getAttribute('aria-expanded')==='false') && expected.every(visible);
              checks[key] &&= shown;
              checks.collapsedNativeAccessibility &&= expected.every(accessible);
              if(unloaded) {
                checks.collapsedPendingHidden &&= hidden(tabs[1]) && !tabs[1].visible &&
                  !gBrowser.tabContainer.ariaFocusableItems.includes(tabs[1]);
                checks.collapsedLastUsedUnloaded &&= tabs[0].hasAttribute('pending') && !tabs[0].linkedPanel;
              }
              if(!shown)failures.push({key,unloaded,compactMode,expandedMode,enabled,
                heights:heights[i],rows:tabs.map(t=>[t.hasAttribute('pending'),t.getBoundingClientRect().height,t.visible,
                  t.getAttribute('aria-hidden')])});
            }
          }
        }
        Services.prefs.setBoolPref('zzgroup.enabled',true);
        Services.prefs.setBoolPref('zen.view.sidebar-expanded',true);
        // Selecting another unloaded member transfers the retained row without loading its predecessor.
        for(const [path,tabs] of cases) {
          await loaded(tabs[1]);gBrowser.selectedTab=outside;await discard([tabs[1]]);await pause(150);
          checks.collapsedSelectionMoves &&= path.every(g=>g.collapsed) && visible(tabs[1]) &&
            accessible(tabs[1]) && hidden(tabs[0]) && tabs[0].hasAttribute('pending') && visible(tabs[2]);
          for(const g of path)g.collapsed=false;
          await pause(250);
          const expandedRows=tabs.every(visible);
          checks.expandedRestoresRows &&= expandedRows;
          if(!expandedRows)failures.push({key:'expandedRestoresRows',path:path.map(g=>g.label),
            rows:tabs.map(t=>({height:t.getBoundingClientRect().height,display:getComputedStyle(t).display,
              opacity:getComputedStyle(t).opacity,aria:t.getAttribute('aria-hidden'),pending:t.hasAttribute('pending'),
              collapsed:t.closest('tab-group[collapsed],zen-folder[collapsed]')?.label}))});
        }
        // Native-folder collapse crosses a plain subgroup containing loaded and retained unloaded rows.
        // This case asserts every eligible row is present. Exercise the capped setting separately.
        Services.prefs.setIntPref(limitPref,0);
        folder.groupContainer.appendChild(leaf);folder.collapsed=true;leaf.collapsed=true;await pause(150);
        checks.collapsedMixedLoaded=visible(leafTabs[1]) && visible(leafTabs[2]) && hidden(leafTabs[0]) &&
          visible(leaf.labelContainerElement) && folderTabs.every(visible);
        gBrowser.hideTab(leafTabs[2],undefined,true);await pause(100);
        checks.collapsedHiddenGuard=hidden(leafTabs[2]) && !leafTabs[2].visible &&
          !gBrowser.tabContainer.ariaFocusableItems.includes(leafTabs[2]);
        gBrowser.showTab(leafTabs[2]);await pause(100);
        checks.collapsedHiddenGuard &&= visible(leafTabs[2]) && accessible(leafTabs[2]);
        folder.collapsed=false;
        const splitTabs=[add(fixtureURL+'/collapse-split-a'),add(fixtureURL+'/collapse-split-b')];fixtures.push(...splitTabs);
        for(const t of splitTabs)await loaded(t);
        gZenViewSplitter.splitTabs(splitTabs,'grid');await pause(150);
        const split=splitTabs[0].group;
        if(!split?.hasAttribute('split-view-group'))throw new Error('Split-view fixture missing');
        const box=r=>[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)];
        // Rows may still be animating into place: measure once they hold still.
        const settled=async els=>{let prev='';for(let i=0;i<40;i++){const now=JSON.stringify(els.map(e=>box(e.getBoundingClientRect())));
          if(now===prev)return;prev=now;await pause(50);}};
        leaf.groupContainer.appendChild(split);gBrowser.selectedTab=splitTabs[0];
        leaf.collapsed=false;await pause(150);await settled(splitTabs);
        const before=splitTabs.map(t=>t.getBoundingClientRect()),display=getComputedStyle(split.groupContainer).display;
        gBrowser.selectedTab=outside;leaf.collapsed=true;await pause(150);await settled(splitTabs);
        const after=splitTabs.map(t=>t.getBoundingClientRect());
        const splitLoaded=splitTabs.every(visible) && visible(leafTabs[2]) &&
          getComputedStyle(split.groupContainer).display===display &&
          Math.abs((before[1].x-before[0].x)-(after[1].x-after[0].x))<1 &&
          Math.abs((before[1].y-before[0].y)-(after[1].y-after[0].y))<1 &&
          before.every((r,i)=>Math.abs(r.height-after[i].height)<1 && Math.abs(r.width-after[i].width)<1);
        if(!splitLoaded)failures.push({key:'collapsedSplitLayout',step:'loaded',display:[display,getComputedStyle(split.groupContainer).display],
          before:before.map(box),after:after.map(box),leafLast:visible(leafTabs[2])});
        await discard(splitTabs);await pause(150);
        const splitPending=splitTabs.every(visible) && splitTabs.every(t=>t.hasAttribute('pending'));
        if(!splitPending)failures.push({key:'collapsedSplitLayout',step:'unloaded',rows:splitTabs.map(t=>[t.hasAttribute('pending'),box(t.getBoundingClientRect())])});
        // Rows showing when they unloaded keep showing after another tab is
        // used; folding the folder again by hand decides afresh.
        await loaded(leafTabs[2]);gBrowser.selectedTab=outside;await pause(150);
        const splitStayed=splitTabs.every(visible);
        leaf.collapsed=false;await pause(80);leaf.collapsed=true;await pause(150);
        const splitHidden=splitStayed && splitTabs.every(hidden);
        if(!splitHidden)failures.push({key:'collapsedSplitLayout',step:'refolded',splitStayed,rows:splitTabs.map(t=>[t.hasAttribute('pending'),box(t.getBoundingClientRect())])});
        checks.collapsedSplitLayout=splitLoaded && splitPending && splitHidden;
        for(const [path] of cases)for(const g of path.toReversed())g.collapsed=true;
        Services.prefs.setBoolPref('zzgroup.collapse-keep-last-used',false);await pause(150);
        checks.collapsedLastUsedOff=cases.every(([,tabs])=>hidden(tabs[1]) && !tabs[1].visible);
        if(!checks.collapsedLastUsedOff) failures.push(cases.map(([,tabs])=>({pending:tabs[1].hasAttribute('pending'),selected:tabs[1].selected,marker:tabs[1].hasAttribute('zzgf-visible'),visible:tabs[1].visible,height:tabs[1].getBoundingClientRect().height,attrs:tabs[1].getAttributeNames()})));
        if(failures.length)checks.failures=failures;
        return checks;
      } finally {
        for(const g of [root,child,deep])g.collapsed=false;
        for(const t of deepTabs.filter(t=>t!==extra))if(t.hasAttribute('pending'))await loaded(t);
        gBrowser.selectedTab=selected;
        for(const tab of fixtures)if(tab.isConnected)gBrowser.removeTab(tab);
        for(const g of [folder,sub,leaf])if(g.isConnected)g.remove();
        Services.prefs.setBoolPref('zzgroup.enabled',true);
        if(hadLimit)Services.prefs.setIntPref(limitPref,limit);else Services.prefs.clearUserPref(limitPref);
        Services.prefs.setBoolPref('zzgroup.collapse-keep-last-used',keepLast);
        Services.prefs.setBoolPref('zen.view.sidebar-expanded',expanded);
        gZenCompactModeManager.preference=compact;
        document.getElementById('navigator-toolbox').removeAttribute('zen-user-show');
      }
    })();""")
    assert all(result.values()), result
    return result


def check(m, root, atg, port, first):
    m.script("return gZenStartup.promiseInitialized.then(()=>true);")
    m.script("window.fixtureURL=" + json.dumps(f"http://127.0.0.1:{port}") + "; return true;")
    if first:
        m.script("return (async()=>{" + HELPERS + """
          const rt=add(fixtureURL+'/root'), ct=add(fixtureURL+'/child'), gt=add(fixtureURL+'/grandchild');
          await loaded(rt); await loaded(ct); await loaded(gt); gBrowser.selectedTab=rt;
          const root=gBrowser.addTabGroup([rt],{label:'Root',insertBefore:rt});
          const child=gBrowser.addTabGroup([ct],{label:'Child',insertBefore:ct});
          const grandchild=gBrowser.addTabGroup([gt],{label:'Grandchild',insertBefore:gt});
          child.groupContainer.appendChild(grandchild);
          grandchild.addTabs([ct]); // Parent with no direct tabs must also survive restart.
          const folder=gZenFolders.createFolder([],{label:'Folder',renameFolder:false});
          gZenFolders.createFolder([],{label:'Subfolder',renameFolder:false,insertAfter:folder.groupContainer.lastElementChild});
          SessionStore.setCustomWindowValue(window,'tabGroupParents',JSON.stringify({[child.id]:root.id,[grandchild.id]:child.id}));
          SessionStore.setCustomWindowValue(window,'tabGroupIcons',JSON.stringify({[root.id]:'📁',[child.id]:'🦊'}));
          root.color=root.id+'-favicon'; child.color=child.id;
          SessionStore.setCustomWindowValue(window,'tabGroupColors',JSON.stringify({
            [root.id]:{favicon:'rgb(72, 120, 180)'},
            [child.id]:{gradientColors:[{c:'#336699',isCustom:true},{c:'#993366',isCustom:true}],opacity:0.6},
          }));
          gBrowser.selectedTab=gt;root.collapsed=true;
          return true;
        })();""")
    sheets = ([atg / "userChrome.css"] if atg else []) + [root / "groupflow/userChrome.css"]
    m.script("""const ss=Cc['@mozilla.org/content/style-sheet-service;1'].getService(Ci.nsIStyleSheetService);
      for(const url of """ + json.dumps([p.resolve().as_uri() for p in sheets]) + """)
        ss.loadAndRegisterSheet(Services.io.newURI(url),ss.USER_SHEET);
      return true;""")
    # Sine sorts scripts by loadOrder, preserving installation order on ties.
    # Start with Groupflow installed first and inject after Zen is ready: this
    # reproduced ATG undoing the fold when Groupflow had no explicit loadOrder.
    scripts = []
    for directory in [root / "groupflow"] + ([atg] if atg else []):
        for filename, options in json.loads((directory / "theme.json").read_text())["scripts"].items():
            if filename.endswith(".uc.js"):
                scripts.append((options.get("loadOrder") or 10, directory / filename))
    for _, path in sorted(scripts, key=lambda entry: entry[0]):
        source = path.read_text()
        if path.name == "advanced-tab-groups.uc.js":
            source += "\nwindow.advancedTabGroups=globalThis.advancedTabGroups;"
        m.script(source + "\nreturn true;")
    groupflow = (root / "groupflow/groupflow.uc.js").read_text()
    result = m.script("return (async()=>{" + HELPERS + """
      await pause(2200); // Past both ATG delayed restore passes and Groupflow's icon refresh.
      const root=group('Root'), child=group('Child'), grandchild=group('Grandchild');
      if(!root || !child || !grandchild) throw new Error('Session did not restore fixture groups: '+
        JSON.stringify([...document.querySelectorAll('tab-group')].map(g=>[g.id,g.label])));
      const ct=grandchild.tabs[0], icon=grandchild.style.getPropertyValue('--zzgf-icon');
      const image=new Image(); image.src=icon.slice(5,-2); await image.decode();
      const folders=[...document.querySelectorAll('zen-folder')].filter(g=>['Folder','Subfolder'].includes(g.label));
      return {zen:Services.appinfo.version, rootOpen:!root.collapsed, childFolded:child.collapsed,
        nested:child.parentElement.closest('tab-group')===root && grandchild.group===child,
        grandchildFolded:grandchild.collapsed,
        nativeFolders:folders.length===2 && folders.every(g=>g.collapsed===(g.label==='Subfolder')),
        startupSelectedVisible:grandchild.contains(gBrowser.selectedTab) &&
          gBrowser.selectedTab.getBoundingClientRect().height>=28 &&
          grandchild.tabs.filter(t=>!t.hasAttribute('pending')).every(t=>t.getBoundingClientRect().height>=28),
        iconDecoded:image.naturalWidth>0,
        cachedIcon:icon.includes(gBrowser.getIcon(ct)),
        savedIcon:JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupIcons'))[child.id]==='🦊'};
    })();""")
    assert all(value is True for key, value in result.items() if key != "zen"), result
    # Manual expansion survives a Sine-style reinjection.
    m.script("[...document.querySelectorAll('tab-group')].find(g=>g.label==='Child').collapsed=false; return true;")
    m.script(groupflow + "\nreturn true;")
    assert m.script("return ![...document.querySelectorAll('tab-group')].find(g=>g.label==='Child').collapsed;")
    recursive = m.script("return (async()=>{" + HELPERS + """
      const click=g=>g.labelElement.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
      const tree=g=>[g,...g.querySelectorAll('tab-group:not([split-view-group]), zen-folder')];
      const root=group('Root'), child=group('Child'), grandchild=group('Grandchild');
      const folder=[...document.querySelectorAll('zen-folder')].find(g=>g.label==='Folder');
      const selected=gBrowser.selectedTab;
      // A top-level header folds and unfolds the subfolders directly under it;
      // theirs keep their own state.
      const direct=g=>tree(g).slice(1).filter(n=>n.parentElement.closest('tab-group, zen-folder')===g);
      const cycle=async g=>{
        const children=direct(g), deeper=tree(g).slice(1).filter(n=>!children.includes(n)), first=children.some(n=>!n.collapsed);
        const before=deeper.map(n=>n.collapsed);
        let parentChanges=0;
        const observer=new MutationObserver(records=>parentChanges+=records.length);
        observer.observe(g,{attributes:true,attributeFilter:['collapsed']});
        try {
          for(const folded of [first,!first]) {
            click(g);await pause(100);
            if(g.collapsed || g.labelElement.getAttribute('aria-expanded')!=='true' ||
              !children.every(n=>n.collapsed===folded &&
                n.labelElement.getAttribute('aria-expanded')===String(!folded)) ||
              deeper.some((n,i)=>n.collapsed!==before[i])) return false;
          }
          if(!first) { click(g);await pause(100); }
          const ok=parentChanges===0 && children.every(n=>!n.collapsed) && deeper.every((n,i)=>n.collapsed===before[i]);
          // Leave every tree open for the independent nested-header checks.
          for(const n of tree(g)) n.collapsed=false;
          await pause(100);
          return ok;
        } finally { observer.disconnect(); }
      };
      const recursiveGroups=await cycle(root);
      const separateTree=tree(folder).every(g=>g.collapsed===(g!==folder));
      click(child);await pause(100);
      const nestedIndependent=child.collapsed && !root.collapsed && !grandchild.collapsed;
      click(child);await pause(100);
      const recursiveFolders=await cycle(folder);
      const otherTreeUnchanged=tree(root).every(g=>!g.collapsed);
      const siblingTab=add('about:blank');
      const sibling=gBrowser.addTabGroup([siblingTab],{label:'Inactive branch',insertBefore:siblingTab});
      root.groupContainer.appendChild(sibling);
      gBrowser.selectedTab=grandchild.tabs[0];
      for(const g of tree(root)) g.collapsed=false;
      await pause(100);
      click(root);await pause(100);
      const activePathCollapsed=!root.collapsed && [child,sibling].every(g=>g.collapsed &&
        g.labelElement.getAttribute('aria-expanded')==='false') && !grandchild.collapsed &&
        gBrowser.selectedTab.getBoundingClientRect().height>=28 &&
        [...child.tabs,siblingTab].filter(t=>!t.hasAttribute('pending')).every(t=>t.getBoundingClientRect().height>=28);
      click(root);await pause(100);
      const otherBranchesReopen=tree(root).every(g=>!g.collapsed);
      gBrowser.selectedTab=selected;gBrowser.removeTab(siblingTab);
      const tab=add('about:blank'), leaf=gBrowser.addTabGroup([tab],{label:'Leaf toggle fixture',insertBefore:tab});
      leaf.collapsed=false;
      click(leaf);await pause(100);
      const leafCollapsed=leaf.collapsed;
      click(leaf);await pause(100);
      const leafIndependent=leafCollapsed && !leaf.collapsed;
      gBrowser.removeTab(tab);
      return {recursiveGroups,recursiveFolders,separateTree,nestedIndependent,otherTreeUnchanged,
        leafIndependent,activePathCollapsed,otherBranchesReopen,selectedTabRetained:gBrowser.selectedTab===selected};
    })();""")
    assert all(recursive.values()), recursive
    result.update(recursive)
    colours = m.script("return (async()=>{" + HELPERS + """
      const nodes=['Root','Child','Grandchild'].map(group);
      const oldBackground=getComputedStyle(nodes[1].labelContainerElement).backgroundImage;
      Services.prefs.setIntPref('zzgroup.color-source',3);
      Services.prefs.setBoolPref('zzgroup.favicons',false);
      Groupflow.refresh();await pause(100);
      const expected=getComputedStyle(nodes[0].tabs[0]).getPropertyValue('--identity-tab-color').trim();
      const containerColour=!!expected && nodes.every(g=>getComputedStyle(g).getPropertyValue('--zzgf-raw').trim()===expected);
      const gradientOverride=getComputedStyle(nodes[1].labelContainerElement).backgroundImage!==oldBackground;
      const {ContextualIdentityService:identities}=ChromeUtils.importESModule('moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs');
      const original={...identities.getPublicIdentityFromId(1),name:identities.getUserContextLabel(1)};
      let liveColour=false;
      try {
        identities.update(1,original.name,original.icon,original.color==='red'?'blue':'red');
        await until(()=>nodes.every(g=>g.style.getPropertyValue('--zzgf-container-color')!==expected));
        liveColour=nodes.every(g=>g.style.getPropertyValue('--zzgf-container-color')===
          getComputedStyle(g.tabs[0]).getPropertyValue('--identity-tab-color').trim());
      } finally {
        identities.update(1,original.name,original.icon,original.color);
        Services.prefs.setBoolPref('zzgroup.favicons',true);
        Services.prefs.setIntPref('zzgroup.color-source',0);Groupflow.refresh();
      }
      return {containerColour,gradientOverride,liveColour};
    })();""")
    assert all(colours.values()), colours
    result.update(colours)
    result['labelForeground'] = m.script("return (async()=>{" + HELPERS + """
      const nodes=['Root','Child','Grandchild'].map(group), selected=gBrowser.selectedTab;
      const folder=[...document.querySelectorAll('zen-folder')].find(g=>g.label==='Folder');
      const original=Services.prefs.getStringPref('zzgroup.label.color');
      const source=Services.prefs.getIntPref('zzgroup.color-source');
      const outside=add('about:blank');
      try {
        for(const label of ['inherit','#dbb4ff']) {
          Services.prefs.setStringPref('zzgroup.label.color',label);
          for(const accent of [0,2,3]) {
            Services.prefs.setIntPref('zzgroup.color-source',accent);
            for(const tab of [outside,nodes[2].tabs[0]]) {
              gBrowser.selectedTab=tab;
              for(const collapsed of [true,false]) {
                nodes[2].collapsed=collapsed;await pause(50);
                // Zen folders already use toolbar foreground, independent of group colours.
                const expected=label==='inherit'?getComputedStyle(folder.labelElement).color:'rgb(219, 180, 255)';
                if(!nodes.every(g=>getComputedStyle(g.labelElement).color===expected)) return false;
              }
            }
          }
        }
        return true;
      } finally {
        nodes[2].collapsed=false;gBrowser.selectedTab=selected;gBrowser.removeTab(outside);
        Services.prefs.setStringPref('zzgroup.label.color',original);
        Services.prefs.setIntPref('zzgroup.color-source',source);
      }
    })();""")
    assert result['labelForeground'], 'Group label colour changed with selection, collapse or accent source'
    result.update(check_subfolder_styles(m))
    result.update(check_rim_geometry(m))
    result.update(check_sidebar_modes(m, atg))
    result.update(check_collapsed_loaded(m))
    if not atg:
        controls = m.script("return (async()=>{" + HELPERS + """
          await pause(100);
          const root=group('Root'), child=group('Child'), grandchild=group('Grandchild');
          const header=child.labelContainerElement;
          header.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0})); await pause(50);
          const toggled=child.collapsed && child.labelElement.getAttribute('aria-expanded')==='false';
          header.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0})); await pause(50);
          const manual=!child.collapsed;
          const icon=child.style.getPropertyValue('--zzgf-icon');
          const image=new Image(); image.src=icon.slice(5,-2); await image.decode();
          const colour=getComputedStyle(root).getPropertyValue('--tab-group-color').trim();
          const savedColour=JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupColors'))[root.id].favicon;
          root.color=root.color; // Zen refreshes the same code without emitting TabGroupUpdate.
          const refreshedColour=getComputedStyle(root).getPropertyValue('--tab-group-color').trim();
          const gradient=getComputedStyle(child.labelContainerElement).backgroundImage;
          child.labelContainerElement.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
          // Native popup opening is asynchronous and can exceed 100ms during
          // session restoration. Wait for the required state, not a frame budget.
          await until(()=>gBrowser.tabGroupMenu.activeGroup===child && gBrowser.tabGroupMenu.panel.state==='open');
          const editor=gBrowser.tabGroupMenu.activeGroup===child && gBrowser.tabGroupMenu.panel.state==='open';
          gBrowser.tabGroupMenu.close();
          // A cancelled native close must retain tabs and all saved state.
          const before=child.tabs.length, permit=gBrowser.runBeforeUnloadForTabs;
          try {
            gBrowser.runBeforeUnloadForTabs=async()=>true;
            child.labelContainerElement.querySelector('.zzgf-close').click(); await pause(100);
          } finally { gBrowser.runBeforeUnloadForTabs=permit; }
          const veto=child.isConnected && child.tabs.length===before &&
            JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupIcons'))[child.id]==='🦊';
          root.before(child); await pause(100);
          const moved=!JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupParents'))[child.id];
          root.groupContainer.appendChild(child); await pause(100);
          const a=add(fixtureURL+'/ungroup-a'), b=add(fixtureURL+'/ungroup-b');
          await loaded(a); await loaded(b);
          const outer=gBrowser.addTabGroup([a,b],{label:'Ungroup fixture',insertBefore:a});
          const inner=gBrowser.addTabGroup([a],{label:'Retained child',insertBefore:a});
          await pause(100);
          gBrowser.tabGroupMenu.openEditModal(outer);
          document.getElementById('tabGroupEditor_ungroupTabs').dispatchEvent(new Event('command',{bubbles:true,cancelable:true}));
          await until(()=>!outer.isConnected);
          const ungroup=inner.isConnected && !inner.group && a.group===inner && !b.group;
          const picker=gZenEmojiPicker.open;
          let pickerCalls=0;
          try {
            gZenEmojiPicker.open=async()=>{pickerCalls++;return null;};
            const before=inner.collapsed;
            inner.labelContainerElement.querySelector('.zzgf-icon').click();await pause(100);
            if(inner.collapsed===before) throw new Error('Favicon click did not toggle the group');
          } finally { gZenEmojiPicker.open=picker; }
          const id=inner.id;
          // Replay a saved ATG icon through the same live-update path as Sine.
          const icons=JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupIcons'));
          icons[id]='chrome://browser/skin/zen-icons/folder.svg';
          SessionStore.setCustomWindowValue(window,'tabGroupIcons',JSON.stringify(icons));
          return {toggled,manual,customIconDecoded:image.naturalWidth>0,editor,veto,moved,
            ungroup,iconClickToggles:pickerCalls===0,
            savedColour:colour===savedColour && refreshedColour===savedColour,
            savedGradient:gradient.includes('linear-gradient'),
            oneSet:header.querySelectorAll('.zzgf-control').length===2 && !header.querySelector('.zzgf-toggle'),
            standalone:!window.advancedTabGroups};
        })();""")
        m.script(groupflow + "\nreturn true;")
        controls.update(m.script("return (async()=>{" + HELPERS + """
          await pause(100);
          const inner=group('Retained child'), id=inner.id;
          const b=[...document.querySelectorAll('tab')].find(t=>t.linkedBrowser?.currentURI?.spec.endsWith('/ungroup-b'));
          await gBrowser.removeTabGroup(inner); await until(()=>!inner.isConnected); await pause(100);
          const kept=JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupIcons'))[id];
          const reopened=SessionStore.undoCloseTabGroup(window,id,window); await pause(200);
          const undo=kept==='chrome://browser/skin/zen-icons/folder.svg' &&
            reopened.style.getPropertyValue('--zzgf-icon').includes(kept);
          const parent=gBrowser.addTabGroup([b],{label:'Undo parent',insertBefore:b});
          parent.groupContainer.appendChild(reopened); reopened.addTabs([b]);
          await pause(100);
          const parentId=parent.id;
          await gBrowser.removeTabGroup(parent); await until(()=>!parent.isConnected); await pause(100);
          SessionStore.undoCloseTabGroup(window,parentId,window); await pause(200);
          const restored=document.getElementById(parentId), restoredChild=document.getElementById(id);
          const undoNested=restored?.tabs.length===2 && restoredChild?.group===restored &&
            restoredChild.style.getPropertyValue('--zzgf-icon').includes(kept);
          if (restored) gBrowser.removeTabs([...restored.tabs]);
          return {undo,undoNested};
        })();"""))
        assert all(controls.values()), controls
        result.update(controls)
        # Drive real pointer movement: .click() cannot detect a hidden hover control.
        for left in (False, True):
            # Enter the sidebar before measuring: native hover changes its layout.
            m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                'parameters': {'pointerType': 'mouse'}, 'actions': [
                    {'type': 'pointerMove', 'duration': 0, 'x': 20, 'y': 200}]}]})
            xy = m.script("return (async()=>{Services.prefs.setBoolPref('zzgroup.close-left'," + json.dumps(left) + ");" + HELPERS + """
              document.getElementById('navigator-toolbox').setAttribute('zen-user-show','true');
              await pause(500);
              const r=group('Root').labelContainerElement.getBoundingClientRect();
              return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
            })();""")
            for x, y, visible in [(xy['x'], xy['y'], True), (800, 400, False)]:
                m.call('WebDriver:PerformActions', {'actions': [{'type': 'pointer', 'id': 'mouse',
                    'parameters': {'pointerType': 'mouse'}, 'actions': [
                        {'type': 'pointerMove', 'duration': 0, 'x': x, 'y': y}]}]})
                m.script("return (async()=>{" + HELPERS + """
                  const h=group('Root').labelContainerElement,b=h.querySelector('.zzgf-close'),icon=h.querySelector('.zzgf-icon');
                  const visible=""" + json.dumps(visible) + """,xy=""" + json.dumps(xy) + """;
                  await until(()=>{
                    const s=getComputedStyle(b);
                    return visible ? h.matches(':hover') && s.visibility==='visible' &&
                      +s.opacity>.99 && b.getBoundingClientRect().width>0 && icon.getBoundingClientRect().left>=b.getBoundingClientRect().right-1 : +s.opacity<.01;
                  }).catch(e=>{const s=getComputedStyle(b);throw new Error(JSON.stringify({visible,xy,target:document.elementFromPoint(xy.x,xy.y)?.outerHTML.slice(0,500),hovers:[...document.querySelectorAll(':hover')].slice(-3).map(e=>e.id+'.'+e.className),hover:h.matches(':hover'),rect:h.getBoundingClientRect().toJSON(),button:{visibility:s.visibility,opacity:s.opacity},icon:getComputedStyle(icon).opacity}));}); return true;
                })();""")
            assert m.script(HELPERS + """
              const h=group('Root').labelContainerElement;
              const a=h.querySelector('.zzgf-icon').getBoundingClientRect(),b=h.querySelector('.zzgf-close').getBoundingClientRect();
              return Math.abs(a.x-b.x)<1 && Math.abs(a.y-b.y)<1 && Math.abs(a.width-b.width)<1 && Math.abs(a.height-b.height)<1;
            """), 'Close button moved outside the favicon slot'
            assert m.script("return (async()=>{" + HELPERS + """
              const b=group('Root').labelContainerElement.querySelector('.zzgf-close');b.focus();
              await until(()=>getComputedStyle(b).opacity==='1' && b.getBoundingClientRect().width>0);
              const visible=getComputedStyle(b).visibility==='visible';b.blur();return visible;
            })();""")
        result['hoverAndFocusClose'] = True
        result['nativeCloseImageSize'] = m.script(HELPERS + """
          const close=group('Root').labelContainerElement.querySelector('.zzgf-close');
          const image=getComputedStyle(close,'::before');
          // Native visibility:collapse has zero content width until hovered.
          const nativeButton=group('Root').tabs[0].querySelector('.tab-close-button');
          nativeButton.style.setProperty('visibility','visible','important');
          const native=getComputedStyle(nativeButton);
          const width=parseFloat(native.width)-parseFloat(native.paddingLeft)-parseFloat(native.paddingRight);
          const height=parseFloat(native.height)-parseFloat(native.paddingTop)-parseFloat(native.paddingBottom);
          const matches=!close.textContent && image.backgroundImage.includes('zen-icons/close.svg') &&
            native.listStyleImage.includes('zen-icons/close.svg') && width>0 && height>0 &&
            image.fill===getComputedStyle(close).color &&
            Math.abs(parseFloat(image.width)-width)<1 && Math.abs(parseFloat(image.height)-height)<1;
          nativeButton.style.removeProperty('visibility');
          if(!matches)throw new Error(JSON.stringify({content:close.textContent,image:image.backgroundImage,native:native.listStyleImage,width,height,imageWidth:image.width,imageHeight:image.height,fill:image.fill,color:getComputedStyle(close).color}));
          return matches;
        """)
        assert result['nativeCloseImageSize'], 'Folder close image differs from native tab close image'
        result.update(check_close_glyph_motion(m, root))
        result['iconMatchesFolderCorners'] = m.script("return (async()=>{" + HELPERS + """
          const g=group('Child'),h=g.labelContainerElement,icon=h.querySelector('.zzgf-icon');
          const prefs=[['icon-shape','Int'],['corner.mode','Int'],['header-roundness','String'],['icon-size','String']]
            .map(([name,type])=>['zzgroup.'+name,type,Services.prefs['get'+type+'Pref']('zzgroup.'+name)]);
          try {
            Services.prefs.setIntPref('zzgroup.icon-shape',5);Groupflow.refresh();
            for(const [shape,radius,size] of [[1,12,14],[1,18,14],[5,18,24]]) {
              Services.prefs.setIntPref('zzgroup.corner.mode',shape);
              Services.prefs.setStringPref('zzgroup.header-roundness',radius+'px');
              Services.prefs.setStringPref('zzgroup.icon-size',size+'px');await pause(50);
              const image=getComputedStyle(icon,'::before'),header=getComputedStyle(h);
              const expected=parseFloat(header.borderTopLeftRadius)*size/36;
              if(g.getAttribute('zzgf-shape')!=='folder' || image.cornerShape!==header.cornerShape ||
                Math.abs(parseFloat(image.width)-size)>.1 ||
                Math.abs(parseFloat(image.borderTopLeftRadius)-expected)>.1) throw new Error(JSON.stringify({
                  shape,radius,size,expected,mode:g.getAttribute('zzgf-shape'),imageShape:image.cornerShape,
                  headerShape:header.cornerShape,width:image.width,iconRadius:image.borderTopLeftRadius,
                  headerRadius:header.borderTopLeftRadius}));
            }
            Services.prefs.setIntPref('zzgroup.icon-shape',1);Groupflow.refresh();await pause(50);
            const image=getComputedStyle(icon,'::before');
            return g.getAttribute('zzgf-shape')==='circle' && ['round','superellipse(1)'].includes(image.cornerShape) && image.borderTopLeftRadius==='50%';
          } finally {
            for(const [key,type,value] of prefs) Services.prefs['set'+type+'Pref'](key,value);
            Groupflow.refresh();
          }
        })();""")
        assert result['iconMatchesFolderCorners'], 'Folder icon crop does not follow header shape, radius or icon size'
    if first:
        m.script("return (async()=>{" + HELPERS + """
          const target=add(fixtureURL.replace('127.0.0.1','localhost')+'/target',2);
          const source=add(fixtureURL+'/source'); await loaded(target); await loaded(source);
          const destination=await gZenWorkspaces.createAndSaveWorkspace('Folder destination',undefined,false,2);
          gZenWorkspaces.moveTabToWorkspace(target,destination.uuid);
          window.fixtureDestinationID=destination.uuid;
          gBrowser.addTabGroup([target],{label:'Destination',insertBefore:target});
          gBrowser.addTabGroup([source],{label:'Source',insertBefore:source});
          Services.prefs.setStringPref('zzrouter.rules','localhost > Destination');
          Services.prefs.setBoolPref('zzrouter.enabled',true);
          return true;
        })();""")
        m.script((root / "tab-router/tab-router.uc.js").read_text() + "\nreturn true;")
        routed = m.script("return (async()=>{" + HELPERS + """
          const url=fixtureURL.replace('127.0.0.1','localhost')+'/frames';
          // Continuous title events must not postpone group/workspace filing
          // until a slow subframe finishes.
          const t=add(url);group('Source').addTabs([t]);gBrowser.selectedTab=t;
          let labels=0;
          const chatter=setInterval(()=>{
            labels++;
            t.dispatchEvent(new CustomEvent('TabAttrModified',{bubbles:true,detail:{changed:['label']}}));
          },20);
          let routeBeforeLoad;
          try {
            await until(()=>t.linkedBrowser.currentURI.spec===url && t.hasAttribute('busy'));
            await pause(100);
            routeBeforeLoad=t.isConnected && t.hasAttribute('busy') && t.userContextId===1 &&
              t.group===group('Destination') && t.getAttribute('zen-workspace-id')===fixtureDestinationID;
          } finally { clearInterval(chatter); }
          if(!routeBeforeLoad) throw new Error('Busy tab did not file immediately with title events');
          await until(()=>!t.isConnected);
          await until(()=>[...document.querySelectorAll('tab')].some(t=>t.linkedBrowser?.currentURI?.spec===url));
          const fresh=[...document.querySelectorAll('tab')].find(t=>t.linkedBrowser?.currentURI?.spec===url);
          await loaded(fresh);
          const routed=fresh.userContextId===2 && fresh.group===group('Destination');
          // Once filed, pending container repair must survive skip-grouped
          // even when refile-mismatched is disabled.
          Services.prefs.setBoolPref('zzrouter.skip-grouped',true);
          Services.prefs.setBoolPref('zzrouter.refile-mismatched',false);
          let strictRepair;
          try {
            const strictURL=url+'?strict',strict=add(strictURL);
            await until(()=>strict.linkedBrowser.currentURI.spec===strictURL && strict.hasAttribute('busy'));
            await pause(100);
            if(strict.group!==group('Destination') || !strict.hasAttribute('busy') || strict.userContextId!==1)
              throw new Error('Ungrouped busy tab did not file before strict container retry');
            await until(()=>!strict.isConnected);
            await until(()=>[...document.querySelectorAll('tab')].some(t=>t.linkedBrowser?.currentURI?.spec===strictURL));
            const replacement=[...document.querySelectorAll('tab')].find(t=>t.linkedBrowser?.currentURI?.spec===strictURL);
            await loaded(replacement);
            strictRepair=replacement.userContextId===2 && replacement.group===group('Destination') &&
              replacement.getAttribute('zen-workspace-id')===fixtureDestinationID;
          } finally {
            Services.prefs.setBoolPref('zzrouter.refile-mismatched',true);
          }
          // Reproduce an old-version tab already filed in the right group with the wrong container.
          Services.prefs.setBoolPref('zzrouter.enabled',false);
          const old=add(fixtureURL.replace('127.0.0.1','localhost')+'/filed');
          const child=gBrowser.addTabGroup([old],{label:'Manual subgroup',insertBefore:old});
          group('Destination').groupContainer.appendChild(child);
          await loaded(old);
          Services.prefs.setBoolPref('zzrouter.enabled',true);
          await TabRouter.sortAll();
          await until(()=>!old.isConnected);
          await until(()=>[...document.querySelectorAll('tab')].some(t=>t.linkedBrowser?.currentURI?.spec.endsWith('/filed')));
          const repaired=[...document.querySelectorAll('tab')].find(t=>t.linkedBrowser?.currentURI?.spec.endsWith('/filed'));
          await loaded(repaired);
          return {routeBeforeLoad,retitleNoStarvation:labels>0,routed,strictRepair,
            repaired:repaired.getAttribute('usercontextid')==='2' && repaired.group.label==='Manual subgroup'};
        })();""")
        assert all(routed.values()), routed
        result.update(routed)
        result.update(check_native_routes(m, root))
    else:
        m.script((root / "tab-router/tab-router.uc.js").read_text() + "\nreturn true;")
    if not first:
        result['routerIdentityRestored'] = m.script("""
          const g=[...document.querySelectorAll('tab-group')].find(g=>g.label==='Grandchild');
          return g.getAttribute('data-zzrouter-subject')==='https://www.youtube.com/@native-fixture' &&
            g.getAttribute('data-zzrouter-context')==='0' &&
            g.getAttribute('data-zzrouter-picture')==='https://www.youtube.com/@native-fixture';
        """)
        assert result['routerIdentityRestored'], result
    result['channelAvatarRendered'] = m.script("return (async()=>{" + HELPERS + """
      const canvas=new OffscreenCanvas(64,64),ctx=canvas.getContext('2d');
      ctx.fillStyle='#f80';ctx.fillRect(0,0,64,64);
      const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
      const avatar='data:image/png;base64,'+btoa(String.fromCharCode(...bytes));
      Services.prefs.setBoolPref('zzrouter.section-icons',true);
      const g=group('Grandchild'),key='https://www.youtube.com/@native-fixture';
      g.setAttribute('data-zzrouter-subject',key);g.setAttribute('data-zzrouter-picture',key);
      g.setAttribute('data-zzrouter-context','0');
      g.dispatchEvent(new CustomEvent('TabGroupUpdate',{bubbles:true}));
      const pictures=JSON.parse(Services.prefs.getStringPref('zzrouter.avatars','{}'));
      pictures['0:'+key]={d:avatar,s:'round'};
      Services.prefs.setStringPref('zzrouter.avatars',JSON.stringify(pictures));
      await until(()=>g.style.getPropertyValue('--zzgf-icon').includes(avatar));
      const image=new Image();image.src=avatar;await image.decode();
      return g.getAttribute('zzgf-shape')==='circle' && image.naturalWidth===64;
    })();""")
    assert result['channelAvatarRendered'], result
    result.update(check_subject_pictures(m, root, first))
    # Leave the child open in the saved session: the next launch must fold it again.
    m.script("""Services.prefs.setBoolPref('zzrouter.enabled',false);
      const deep=[...document.querySelectorAll('tab-group')].find(g=>g.label==='Grandchild');
      gBrowser.selectedTab=deep.tabs[0]; return true;""")
    return result


def check_subject_pictures(m, root, first):
    # Exercise production functions with native tabs and controlled URL getters;
    # no live YouTube/Nexus requests or external account state enter the fixture.
    source = (root / "tab-router/tab-router.uc.js").read_text()
    source = source.replace("  // ---- declared defaults", """
      window.subjectFixture={route,placeInPath,skip,updatePicture,captureNexus,creatorMap,iconMap,stampIcons,saveNexus,fetchAnon,saveIcons,saveCreators,refreshPictures,toIcon};
      // ---- declared defaults""")
    m.script(source + "\nreturn true;")
    contract = {}
    if first:
        contract=m.script("return (async()=>{"+HELPERS+"""
          const checks={},manager=gZenSpaceRoutingManager,getRoutes=manager.getAllRoutes;
          const keys=['zzrouter.skip-grouped','zzrouter.create-groups','zzrouter.follow-containers'];
          const saved=keys.map(k=>Services.prefs.getBoolPref(k,true));
          const source=gZenWorkspaces.activeWorkspace,dest=source===routeTarget.uuid?routeSourceID:routeTarget.uuid;
          manager.getAllRoutes=()=>[{reference:'route-contract.invalid',matchType:'contains',openIn:dest}];
          Services.prefs.setBoolPref(keys[2],false);
          try {
            for(const skip of [false,true])for(const create of [false,true]) {
              const t=add('about:blank'),label='Explicit route '+skip+' '+create;
              const original=gBrowser.addTabGroup([t],{label,insertBefore:t});
              const nested=gBrowser.addTabGroup([t],{label:'Manual subgroup',insertBefore:t});
              original.groupContainer.append(nested);
              Object.defineProperty(t.linkedBrowser,'currentURI',{configurable:true,get:()=>Services.io.newURI('https://route-contract.invalid/')});
              try {
                Services.prefs.setBoolPref(keys[0],skip);Services.prefs.setBoolPref(keys[1],create);
                await subjectFixture.placeInPath(t,[label]);
                const moved=!skip && create;
                checks['explicitRoute'+skip+create]=t.getAttribute('zen-workspace-id')===(moved?dest:source) &&
                  (t.group===nested)===!moved && t.group.label==='Manual subgroup' &&
                  t.group.parentElement.closest('tab-group')?.label===label && !t.closing;
              } finally {delete t.linkedBrowser.currentURI;gBrowser.removeTab(t,{animate:false});}
            }
          } finally {manager.getAllRoutes=getRoutes;keys.forEach((k,i)=>Services.prefs.setBoolPref(k,saved[i]));}
          return checks;
        })();""")
        assert all(contract.values()), contract
    m.script("""const ss=Cc['@mozilla.org/content/style-sheet-service;1'].getService(Ci.nsIStyleSheetService);
      window.nexusArtSheet=Services.io.newURI(""" + json.dumps((root / 'glassflow/userChrome.css').as_uri()) + """);
      ss.loadAndRegisterSheet(nexusArtSheet,ss.USER_SHEET);return true;""")
    if not first:
        result = m.script("return (async()=>{" + HELPERS + """
          const h=subjectFixture,checks={},saved=JSON.parse(SessionStore.getCustomWindowValue(window,'routerLegacyPictureFixture'));
          Services.prefs.setIntPref('zzrouter.nexus-banners',3);
          for(const item of saved) {
            const g=document.getElementById(item.group),t=g.tabs[0],before=t.group;
            checks[item.name+'AssociationRestored']=g.label===item.label && g.group?.id===item.parent &&
              !g.hasAttribute('data-zzrouter-subject') && g.getAttribute('data-zzrouter-picture')===item.picture &&
              g.getAttribute('data-zzrouter-context')===item.context;
            Object.defineProperty(t.linkedBrowser,'currentURI',{configurable:true,get:()=>Services.io.newURI(item.url)});
            h.stampIcons();h.updatePicture(t,false);Groupflow.refresh();await pause(100);
            checks[item.name+'PictureRestored']=g.style.getPropertyValue('--zzgf-icon').includes(item.custom || t.getAttribute('data-zzrouter-tab-icon')) &&
              !!t.getAttribute('data-zzrouter-tab-icon') && t.group===before &&
              getComputedStyle(t.querySelector('.tab-icon-image')).content.includes(t.getAttribute('data-zzrouter-tab-icon'));
            if(item.picture.includes('nexusmods.com')) {
              checks[item.name+'BannerRestored']=!!t.getAttribute('data-zzrouter-banner') &&
                getComputedStyle(t.querySelector('.tab-background')).backgroundImage.includes('data:image/svg+xml') &&
                getComputedStyle(g.labelContainerElement).backgroundImage.includes('data:image/svg+xml')===!item.custom;
            }
            delete t.linkedBrowser.currentURI;
          }
          return checks;
        })();""")
        assert all(result.values()), result
        m.script((root / "tab-router/tab-router.uc.js").read_text() + "\nreturn true;")
        return result
    result = m.script("return (async()=>{" + HELPERS + """
      const h=subjectFixture, checks={}, tabs=[], copies=[],keep=new Set();
      const old={enabled:Services.prefs.getBoolPref('zzrouter.enabled'),
        media:Services.prefs.getBoolPref('zzrouter.media-subgroups'),compact:gZenCompactModeManager.preference,
        shape:Services.prefs.getIntPref('zzgroup.tab-icon-shape',0),
        corner:Services.prefs.getIntPref('zzgroup.corner.mode'),
        radius:Services.prefs.getStringPref('zzgroup.header-roundness')};
      const channel='https://www.youtube.com/@native-fixture',game='https://www.nexusmods.com/games/baldursgate3';
      const icon=JSON.parse(Services.prefs.getStringPref('zzrouter.avatars'))['0:'+channel].d;
      Services.prefs.setBoolPref('zzrouter.enabled',false);
      Services.prefs.setBoolPref('zzrouter.media-subgroups',false);
      const make=async(url)=>{
        const t=add(fixtureURL+'/subject-fixture');tabs.push(t);await loaded(t);
        Object.defineProperty(t.linkedBrowser,'currentURI',{configurable:true,get:()=>Services.io.newURI(url)});
        h.creatorMap().set(t.userContextId+':fixture-video',{key:channel,label:'Fixture Channel'});
        h.iconMap().set(t.userContextId+':'+channel,{d:icon,s:'round'});
        return t;
      };
      const painted=t=>getComputedStyle(t.querySelector('.tab-icon-image')).content.includes(icon);
      try {
        // Real native groups with the two identities returned by YouTube.
        // Metadata parsing/queueing is covered by channel-icons.test.mjs;
        // this checks addTabs, empty-group cleanup and container preservation.
        {
        const canonical='https://www.youtube.com/channel/UCNativeFixture',alias='https://www.youtube.com/@native-alias';
        const channelTab=await make(canonical),videoTab=await make('https://www.youtube.com/watch?v=native-identity');
        const context=channelTab.userContextId,record={key:canonical,label:'Identity Channel'};
        h.creatorMap().set(context+':'+canonical,record);h.creatorMap().set(context+':'+alias,record);
        h.creatorMap().set(context+':native-identity',{key:alias,label:record.label});
        const siteIdentity=gBrowser.addTabGroup([channelTab,videoTab],{label:'Identity Site',insertBefore:channelTab});
        const primary=gBrowser.addTabGroup([channelTab],{label:record.label,insertBefore:channelTab});
        const duplicate=gBrowser.addTabGroup([videoTab],{label:record.label,insertBefore:videoTab});
        for(const [g,key]of [[primary,canonical],[duplicate,alias]]){
          g.setAttribute('data-zzrouter-created','true');g.setAttribute('data-zzrouter-subject',key);g.setAttribute('data-zzrouter-context',String(context));
        }
        const want=['Identity Site',{...record,ctx:context}],workspace=videoTab.getAttribute('zen-workspace-id');
        checks.channelDuplicateEligible=h.skip(videoTab,want)===null;
        await h.placeInPath(videoTab,want);
        await until(()=>!duplicate.isConnected); // Native close animation removes the empty group.
        checks.channelDuplicateMerged=videoTab.group===primary && channelTab.group===primary && primary.group===siteIdentity;
        checks.channelDuplicateRemoved=!duplicate.isConnected;
        checks.channelIdentityContext=videoTab.userContextId===context && videoTab.getAttribute('zen-workspace-id')===workspace;
        }
        const requestSeen={};
        const observer={observe(subject){
          const channel=subject.QueryInterface(Ci.nsIHttpChannel);
          if(channel.URI.spec!=='https://api.nexusmods.com/v2/graphql')return;
          requestSeen.method=channel.requestMethod;
          requestSeen.context=channel.loadInfo.originAttributes.userContextId;
          requestSeen.anonymous=!!(channel.loadFlags & Ci.nsIRequest.LOAD_ANONYMOUS);
          channel.cancel(Components.results.NS_BINDING_ABORTED);
        }};
        Services.obs.addObserver(observer,'http-on-modify-request');
        try {
          await new Promise(resolve=>h.fetchAnon('https://api.nexusmods.com/v2/graphql',7,resolve,512*1024,
            {query:'{game(id:"3474"){id name domainName}}'}));
          checks.nativeAnonymousGameRequest=requestSeen.method==='POST' && requestSeen.context===7 && requestSeen.anonymous;
        } finally {Services.obs.removeObserver(observer,'http-on-modify-request');}
        const normal=await make('https://www.youtube.com/watch?v=fixture-video');
        const nativeImage=normal.getAttribute('image'),ctx=normal.userContextId,ws=normal.getAttribute('zen-workspace-id');
        await h.route(normal,'native fixture');
        checks.nativeTabSubjectPaint=painted(normal);
        checks.pictureNoMovement=normal.userContextId===ctx && normal.getAttribute('zen-workspace-id')===ws && !normal.group;
        checks.nativeFaviconPreserved=normal.getAttribute('image')===nativeImage;
        // Existing folders have labels but none of the new subject metadata.
        // Updating their pictures must not claim, rename or refile those groups.
        const site=gBrowser.addTabGroup([normal],{label:'Youtube',insertBefore:normal});
        const legacy=gBrowser.addTabGroup([normal],{label:'Fixture Channel',insertBefore:normal});
        await h.route(normal,'legacy folder fixture');Groupflow.refresh();await pause(100);
        checks.legacyChannelFolder=normal.group===legacy && legacy.group===site &&
          !legacy.hasAttribute('data-zzrouter-subject') && legacy.label==='Fixture Channel' &&
          legacy.style.getPropertyValue('--zzgf-icon').includes(icon) &&
          !site.style.getPropertyValue('--zzgf-icon').includes(icon);
        const nx=await make(game+'/mods/1');
        h.iconMap().set(nx.userContextId+':'+game,{d:icon,s:'square',n:'thumbnail',g:'3474'});
        const nxSite=gBrowser.addTabGroup([nx],{label:'Nexus',insertBefore:nx});
        const nxLegacy=gBrowser.addTabGroup([nx],{label:"Baldur's Gate 3",insertBefore:nx});
        await h.route(nx,'legacy game fixture');Groupflow.refresh();await pause(100);
        checks.legacyNexusFolder=nx.group===nxLegacy && nxLegacy.group===nxSite &&
          !nxLegacy.hasAttribute('data-zzrouter-subject') &&
          nxLegacy.style.getPropertyValue('--zzgf-icon').includes(icon) &&
          nxLegacy.getAttribute('data-zzrouter-icon-shape')==='square';
        const canvas=new OffscreenCanvas(384,124),context=canvas.getContext('2d');
        context.fillStyle='#ff0000';context.fillRect(0,0,384,124);
        const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
        const banner=await h.toIcon(String.fromCharCode(...bytes),true);
        h.iconMap().set(nx.userContextId+':'+game,{d:icon,s:'square',n:'thumbnail',g:'3474',b:banner});
        const bg=nx.querySelector('.tab-background'),header=nxLegacy.labelContainerElement;
        const props=['color','borderTopLeftRadius','cornerShape','boxShadow','opacity','backdropFilter'];
        const styling=node=>Object.fromEntries(props.map(p=>[p,getComputedStyle(node)[p]]));
        const rect=node=>{const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
        const shape=[rect(bg),rect(header)],bannerBefore=[styling(bg),styling(header)];
        for(const mode of [0,1,2,3]) {
          Services.prefs.setIntPref('zzrouter.nexus-banners',mode);await pause(50);
          h.stampIcons();h.updatePicture(nx,false);Groupflow.refresh();await pause(50);
          checks['nexusBannerMode_'+mode]=getComputedStyle(bg).backgroundImage.includes('data:image/svg+xml')===!!(mode&2) &&
            getComputedStyle(header).backgroundImage.includes('data:image/svg+xml')===!!(mode&1);
        }
        checks.bannerGeometry=JSON.stringify(shape)===JSON.stringify([rect(bg),rect(header)]);
        checks.bannerStyling=JSON.stringify(bannerBefore)===JSON.stringify([styling(bg),styling(header)]);
        checks.noParentBanner=!getComputedStyle(nxSite.labelContainerElement).backgroundImage.includes('data:image/svg+xml');
        for(const state of ['selected','unselected','hover','pending'])Services.prefs.setBoolPref('zzglass.'+state+'.enabled',true);
        Services.prefs.setBoolPref('zzglass.selected.sheen',true);
        Services.prefs.setBoolPref('zzgroup.subfolder.states',true);await pause(50);
        gBrowser.selectedTab=nx;await pause(50);
        const layers=getComputedStyle(bg).backgroundImage;
        checks.bannerBelowTabTint=layers.includes('linear-gradient') && layers.lastIndexOf('data:image/svg+xml')>layers.lastIndexOf('linear-gradient');
        checks.bannerBelowFolderTint=getComputedStyle(header,'::before').backgroundImage.includes('data:image/svg+xml') &&
          getComputedStyle(header,'::before').backgroundImage.indexOf('linear-gradient')<getComputedStyle(header,'::before').backgroundImage.indexOf('data:image/svg+xml');
        const raw=nx.style.getPropertyValue('--zzrouter-banner-data').slice(5,-2);
        const raster=new Image();raster.src=raw;await raster.decode();
        const alphaCanvas=new OffscreenCanvas(300,36),alphaCtx=alphaCanvas.getContext('2d');
        alphaCtx.drawImage(raster,0,0,300,36);
        const pixel=alphaCtx.getImageData(150,18,1,1).data;
        checks.bannerRasterAlpha=pixel[0]>250 && pixel[1]<5 && pixel[2]<5 && Math.abs(pixel[3]-64)<=1;
        const nxCopy=nx.cloneNode(false);nxCopy.id=nx.id+'-banner-copy';copies.push(nxCopy);document.querySelector('zen-library').appendChild(nxCopy);
        checks.bannerLibraryCopy=getComputedStyle(nxCopy.querySelector('.tab-background')).backgroundImage.includes('data:image/svg+xml');
        Services.prefs.setStringPref('zzrouter.nexus-banner-opacity','0');await pause(50);
        checks.bannerZero=!getComputedStyle(bg).backgroundImage.includes('data:image/svg+xml');
        Services.prefs.setStringPref('zzrouter.nexus-banner-opacity','25');await pause(50);
        nx.zenStaticIcon=nx.getAttribute('image');gZenPinnedTabManager.onTabIconChanged(nx);
        checks.bannerManualIcon=!nx.hasAttribute('data-zzrouter-banner');
        delete nx.zenStaticIcon;gZenPinnedTabManager.onTabIconChanged(nx);
        Services.prefs.setBoolPref('zzgroup.subfolder.states',false);
        const nxOther=await make(game+'/mods/2');
        nxSite.addTabs([nxOther]);
        const nxOtherGroup=gBrowser.addTabGroup([nxOther],{label:"Baldur's Gate 3",insertBefore:nxOther});
        await h.route(nxOther,'banner persistence');Groupflow.refresh();await pause(50);
        checks.bannerDisplayOnly=!nxOtherGroup.hasAttribute('data-zzrouter-subject') && !!nxOtherGroup.getAttribute('data-zzrouter-banner');
        const image=normal.querySelector('.tab-icon-image');
        const radiusPx=style=>parseFloat(style.borderTopLeftRadius)*
          (style.borderTopLeftRadius.endsWith('%')?parseFloat(style.width)/100:1);
        Services.prefs.setIntPref('zzgroup.tab-icon-shape',0);
        for(const [mode,radius] of [[1,12],[2,18]]) {
          Services.prefs.setIntPref('zzgroup.corner.mode',mode);
          Services.prefs.setStringPref('zzgroup.header-roundness',radius+'px');
          await until(()=>{
            const s=getComputedStyle(image),h=getComputedStyle(group('Child').labelContainerElement);
            return s.cornerShape===h.cornerShape && Math.abs(radiusPx(s)-parseFloat(h.borderTopLeftRadius)*parseFloat(s.width)/36)<.1;
          });
          const style=getComputedStyle(image),header=getComputedStyle(group('Child').labelContainerElement);
          checks['tabIconFolderCorners_'+mode]=style.cornerShape===header.cornerShape &&
            Math.abs(radiusPx(style)-parseFloat(header.borderTopLeftRadius)*parseFloat(style.width)/36)<.1;
        }
        for(const [mode,radius,corner] of [[1,25,'superellipse(1)'],[2,38,'superellipse(2)'],[3,50,'superellipse(1)'],[4,0,'superellipse(1)']]) {
          Services.prefs.setIntPref('zzgroup.tab-icon-shape',mode);
          await until(()=>{
            const s=getComputedStyle(image);
            return parseFloat(s.borderTopLeftRadius)===radius && s.cornerShape===corner;
          });
          const style=getComputedStyle(image);
          checks['tabIconShape_'+mode]=parseFloat(style.borderTopLeftRadius)===radius && style.cornerShape===corner;
        }
        Services.prefs.setIntPref('zzgroup.tab-icon-shape',0);
        const nativeIcon=group('Child').tabs[0].querySelector('.tab-icon-image');
        checks.nativeFaviconCorners=getComputedStyle(nativeIcon).cornerShape===getComputedStyle(image).cornerShape &&
          getComputedStyle(nativeIcon).borderTopLeftRadius===getComputedStyle(image).borderTopLeftRadius;
        for(const compact of [false,true]) {
          gZenCompactModeManager.preference=compact;await pause(100);
          checks[compact?'subjectCompact':'subjectExpanded']=painted(normal);
        }
        normal.zenStaticIcon=nativeImage;gZenPinnedTabManager.onTabIconChanged(normal);
        checks.manualIconPrecedence=!normal.hasAttribute('data-zzrouter-tab-icon') && !painted(normal);
        delete normal.zenStaticIcon;gZenPinnedTabManager.onTabIconChanged(normal);
        checks.manualIconRemoval=painted(normal);
        const pinned=await make('https://www.youtube.com/watch?v=fixture-video');
        gBrowser.pinTab(pinned);await h.route(pinned,'pinned fixture');checks.subjectPinned=painted(pinned);
        gZenPinnedTabManager.addToEssentials(pinned,{replicating:true});await h.route(pinned,'Essential fixture');
        checks.subjectEssential=pinned.hasAttribute('zen-essential') && painted(pinned);
        checks.essentialIconCorners=getComputedStyle(pinned.querySelector('.tab-icon-image')).borderTopLeftRadius===
          getComputedStyle(image).borderTopLeftRadius;
        // Native visibility rules still own busy/audio/PiP; compare their result
        // with and without our presentation token for the same attribute state.
        const indicators=()=>['.tab-throbber','.tab-icon-overlay','.tab-audio-button'].map(selector=>{
          const node=normal.querySelector(selector),style=getComputedStyle(node);
          return [style.display,style.visibility,style.opacity,node.getAttribute('muted'),node.getAttribute('pictureinpicture')];
        });
        for(const state of ['busy','muted','soundplaying','pictureinpicture']) {
          normal.setAttribute(state,'true');h.updatePicture(normal,false);
          const withPicture=JSON.stringify(indicators());
          normal.removeAttribute('data-zzrouter-tab-icon');
          checks['subjectIndicator_'+state]=JSON.stringify(indicators())===withPicture;
          normal.removeAttribute(state);h.updatePicture(normal,false);
        }
        // Zen's actual shallow-clone path initializes a new native tab element.
        const copy=normal.cloneNode(false);copy.id=normal.id+'-subject-copy';copies.push(copy);
        document.querySelector('zen-library').appendChild(copy);
        checks.subjectLibraryCopy=painted(copy);
        checks.libraryIconCorners=getComputedStyle(copy.querySelector('.tab-icon-image')).borderTopLeftRadius===
          getComputedStyle(image).borderTopLeftRadius;
        const before=tabs.length;await h.route(copy,'copy fixture');
        checks.libraryCopyNotRouted=!copy.group && tabs.length===before;
        Services.prefs.setBoolPref('zzrouter.section-icons',false);
        checks.pictureDisable=!normal.hasAttribute('data-zzrouter-tab-icon');
        Services.prefs.setBoolPref('zzrouter.section-icons',true);
        checks.pictureReenable=painted(normal);
        h.saveIcons();h.saveCreators();
        const custom='chrome://browser/skin/zen-icons/folder.svg';
        const icons=JSON.parse(SessionStore.getCustomWindowValue(window,'tabGroupIcons'));
        icons[nxLegacy.id]=custom;SessionStore.setCustomWindowValue(window,'tabGroupIcons',JSON.stringify(icons));
        SessionStore.setCustomWindowValue(window,'routerLegacyPictureFixture',JSON.stringify([
          {name:'legacyChannel',group:legacy.id,parent:site.id,label:legacy.label,picture:channel,context:String(normal.userContextId),url:'https://www.youtube.com/watch?v=fixture-video'},
          {name:'legacyNexus',group:nxLegacy.id,parent:nxSite.id,label:nxLegacy.label,picture:game,context:String(nx.userContextId),url:game+'/mods/1',custom},
          {name:'legacyNexusBanner',group:nxOtherGroup.id,parent:nxSite.id,label:nxOtherGroup.label,picture:game,context:String(nxOther.userContextId),url:game+'/mods/2'},
        ]));
        keep.add(normal);keep.add(nx);keep.add(nxOther);
        // Close/unload restoration is tested by retiring the actual instance.
        window.__zzrouterInstance.retire();
        checks.pictureUnload=!normal.hasAttribute('data-zzrouter-tab-icon') && normal.getAttribute('image')===nativeImage;
      } finally {
        for(const copy of copies)copy.remove();
        for(const tab of tabs){delete tab.linkedBrowser.currentURI;if(!keep.has(tab))gBrowser.removeTab(tab,{animate:false});}
        gZenCompactModeManager.preference=old.compact;
        Services.prefs.setBoolPref('zzrouter.enabled',old.enabled);
        Services.prefs.setBoolPref('zzrouter.media-subgroups',old.media);
        Services.prefs.setIntPref('zzgroup.tab-icon-shape',old.shape);
        Services.prefs.setIntPref('zzgroup.corner.mode',old.corner);
        Services.prefs.setStringPref('zzgroup.header-roundness',old.radius);
        delete window.subjectFixture;
      }
      return checks;
    })();""")
    assert all(result.values()), result
    # A live Groupflow update reloads explicit user icons from the same session
    # store that also holds the recovered display-only associations.
    m.script((root / "groupflow/groupflow.uc.js").read_text() + "\nreturn true;")
    result['legacyCustomIconPreserved'] = m.script("return (async()=>{" + HELPERS + """
      const saved=JSON.parse(SessionStore.getCustomWindowValue(window,'routerLegacyPictureFixture'));
      await pause(100);Groupflow.refresh();
      return saved.every(item=>{
        const g=document.getElementById(item.group),details=JSON.parse(SessionStore.getCustomWindowValue(window,'groupflowGroups'))[g.id];
        return g.label===item.label && g.group?.id===item.parent && !g.hasAttribute('data-zzrouter-subject') &&
          details.router.picture===item.picture && details.router.subject===undefined &&
          (!item.custom || g.style.getPropertyValue('--zzgf-icon').includes(item.custom));
      });
    })();""")
    assert result['legacyCustomIconPreserved'], result
    result.update(contract)
    m.script((root / "tab-router/tab-router.uc.js").read_text() + "\nreturn true;")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zen", type=Path, required=True)
    parser.add_argument("--atg", type=Path, help="Load ATG on launch 1, then test migration without it on launches 2 and 3")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(prefix="zen-routing-smoke-") as directory:
        profile = Path(directory)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]
        prefs = {"marionette.port": port, "browser.shell.checkDefaultBrowser": False,
                 "browser.aboutwelcome.enabled": False, "zen.welcome-screen.seen": True,
                 "zen.welcome-screen.enabled": False, "browser.startup.page": 3,
                 "zen.workspaces.continue-where-left-off": True,
                 # Fixtures use the built-in container IDs; Zen 1.24 can omit them.
                 "zen.containers.create-default-identities": True,
                 "browser.tabs.groups.arc-style": True, "browser.tabs.groups.folder-look": True}
        for mod in ["groupflow", "tab-router"]:
            for pref in json.loads((root / mod / "preferences.json").read_text()):
                if "property" in pref and "defaultValue" in pref:
                    prefs[pref["property"]] = pref["defaultValue"]
        prefs.update({"zzrouter.enabled": False, "zzrouter.sort-on-startup": False,
                      "zzrouter.auto-unmatched": False,
                      "zzrouter.media-subgroups": False, "zzrouter.section-icons": False,
                      "zzgroup.subfolder.states": False})
        (profile / "user.js").write_text("\n".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});" for k, v in prefs.items()))
        for launch in range(3):
            with (profile / "browser.log").open("w") as log:
                process = subprocess.Popen([str(args.zen.resolve()), "--headless", "--no-remote", "--profile", directory,
                                            "--marionette", "--remote-allow-system-access"], stdout=log, stderr=log)
                try:
                    for _ in range(100):
                        try:
                            with socket.create_connection(("127.0.0.1", port), timeout=.2):
                                break
                        except OSError:
                            if process.poll() is not None:
                                raise RuntimeError(f"Zen exited {process.returncode}: " + (profile / "browser.log").read_text()[-2000:])
                            time.sleep(.2)
                    m = Marionette(port)
                    atg = args.atg if launch == 0 else None
                    print(json.dumps({"launch": launch + 1, **check(m, root, atg, server.server_port, launch == 0)}), flush=True)
                    m.call("Marionette:Quit", {"flags": ["eAttemptQuit"]})
                    process.wait(timeout=20)
                    m.sock.close()
                finally:
                    if process.poll() is None:
                        process.terminate()
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            process.kill(); process.wait()
    server.shutdown()


if __name__ == "__main__":
    main()
