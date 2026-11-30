// Tab Router: hands a cancelled link click to the window that owns the tab.
export class ZzRouterLinksParent extends JSWindowActorParent {
  receiveMessage(message) {
    const browser = this.browsingContext?.top?.embedderElement;
    const win = browser?.ownerDocument?.defaultView;
    const router = win?.TabRouter;
    if (!router?.linkMessage) {
      // A window Tab Router leaves alone (Zen's Little Zen): the page gave
      // the click up, so do what it would have done.
      if (win && message.name === "ZzRouter:SwitchTo") this.openAsClicked(win, browser, message.data || {});
      return;
    }
    try {
      router.linkMessage(message.name, message.data || {}, browser, this.manager?.documentPrincipal);
    } catch (error) {
      console.error("[Tab Router] link switch failed:", error);
    }
  }
  openAsClicked(win, browser, data) {
    try {
      const uri = Services.io.newURI(String(data.href || ""));
      if (!/^https?$/.test(uri.scheme)) return;
      const triggeringPrincipal = this.manager?.documentPrincipal ||
        Services.scriptSecurityManager.createNullPrincipal({ userContextId: browser?.getAttribute("usercontextid") | 0 });
      if (data.newTab) win.openLinkIn(uri.spec, "tab", { triggeringPrincipal, relatedToCurrent: true, inBackground: false });
      else browser?.loadURI(uri, { triggeringPrincipal });
    } catch (error) {
      console.error("[Tab Router] link failed:", error);
    }
  }
}
