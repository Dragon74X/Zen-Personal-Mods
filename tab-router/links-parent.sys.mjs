// Revalidate the sending document before completing a click it handed to chrome.
export class ZzRouterLinksParent extends JSWindowActorParent {
  async receiveMessage({ name, data }) {
    if (name !== "ZzRouter:SwitchTo" && name !== "ZzRouter:OpenFromPage") return;
    const context = this.browsingContext;
    if (!context || context !== context.top) return;
    const source = this.manager;
    const browser = context.embedderElement;
    const win = browser?.ownerDocument?.defaultView;
    if (!win || context.currentWindowGlobal !== source || !source.documentPrincipal) return;
    let uri;
    try { uri = Services.io.newURI(data.href); } catch { return; }
    if (!uri.schemeIs("http") && !uri.schemeIs("https")) return;
    const triggeringPrincipal = source.documentPrincipal;
    Services.scriptSecurityManager.checkLoadURIWithPrincipal(triggeringPrincipal, uri, Ci.nsIScriptSecurityManager.STANDARD);
    const { E10SUtils } = ChromeUtils.importESModule("resource://gre/modules/E10SUtils.sys.mjs");
    const params = { triggeringPrincipal, originPrincipal: triggeringPrincipal, originStoragePrincipal: source.documentStoragePrincipal,
      triggeringRemoteType: source.domProcess?.remoteType,
      policyContainer: data.policyContainer ? E10SUtils.deserializePolicyContainer(data.policyContainer) : null,
      referrerInfo: data.referrerInfo ? E10SUtils.deserializeReferrerInfo(data.referrerInfo) : null,
      userContextId: triggeringPrincipal.originAttributes.userContextId, openerBrowser: browser,
      relatedToCurrent: true, inBackground: !!data.background, hasValidUserGestureActivation: true };
    try {
      // Older windows own their fallback. Their handler returns undefined even on success.
      if (win.TabRouter?.linkMessage && !win.TabRouter.confirmsLinkSelection) {
        win.TabRouter.linkMessage(name, data, browser, triggeringPrincipal);
        return;
      }
      if (await win.TabRouter?.linkMessage?.(name, data, browser, triggeringPrincipal, params)) return;
    } catch (error) { console.error("[Tab Router] link switch failed:", error); }
    if (!browser.isConnected || win.closed || context.currentWindowGlobal !== source) return;
    // A stale target or refused workspace switch must not replace a folder's home.
    const folderPage = win.gBrowser.getTabForBrowser(browser)?.hasAttribute("zzgf-page-tab");
    if (data.newTab || folderPage) win.openLinkIn(uri.spec, "tab", params);
    else browser.loadURI(uri, params);
  }
}
