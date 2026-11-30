// Peekflow: right before a tab unloads, where its visible links are, so a
// click on its last view can follow the link it lands on. Only the top
// document's http(s) links that are on screen and not covered, as fractions
// of the window, bounded in count and length. Nothing is sent anywhere else.
const MAX_LINKS = 400, MAX_RECTS = 6, MAX_HREF = 2048;
const round = v => Math.round(v * 10000) / 10000;

export class ZzPeekLinksChild extends JSWindowActorChild {
  receiveMessage(message) {
    if (message.name !== "links") return null;
    try { return { links: this.read() }; } catch { return { links: [] }; }
  }
  read() {
    const win = this.contentWindow, doc = this.document;
    const W = win?.innerWidth, H = win?.innerHeight;
    if (!doc || !W || !H) return [];
    const links = [];
    for (const a of doc.querySelectorAll("a[href]")) {
      if (links.length >= MAX_LINKS) break;
      const href = a.href;   // absolute; an SVG link's is not a string
      if (typeof href !== "string" || !/^https?:\/\//i.test(href) || href.length > MAX_HREF) continue;
      const rects = [];
      for (const r of a.getClientRects()) {
        if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0 || r.left >= W || r.top >= H) continue;
        rects.push([round(Math.max(0, r.left) / W), round(Math.max(0, r.top) / H), round(Math.min(W, r.right) / W), round(Math.min(H, r.bottom) / H)]);
        if (rects.length >= MAX_RECTS) break;
      }
      if (!rects.length) continue;
      // Covered by something else there (a dialog, a banner): not clickable.
      const [x1, y1, x2, y2] = rects[0], top = doc.elementFromPoint((x1 + x2) / 2 * W, (y1 + y2) / 2 * H);
      if (top && top !== a && !a.contains(top) && !top.contains(a)) continue;
      links.push({ href, rects, blank: (a.getAttribute("target") || "").toLowerCase() === "_blank" });
    }
    return links;
  }
}
