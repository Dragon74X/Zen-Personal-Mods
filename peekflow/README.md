# Peekflow

Zen's tab hover preview, placed where you choose, with a picture of unloaded
tabs as they were right before they unloaded.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Preview tabs on hover | On | Turns on Firefox's tab preview (`browser.tabs.hoverPreview.enabled`), which Zen ships off. |
| Where it opens | Beside the tab | Zen's default, or right, left, above, below, or any of the four diagonals of the tab you point at. If there is no room on that side, the preview moves to fit on screen. |
| Gap from the tab | 6 | Pixels between the tab and the preview, for every place but Zen's default. |
| Picture of the page | On | Loaded tabs show a live picture (`browser.tabs.hoverPreview.showThumbnails`). Off removes current pictures and stops new captures, including last views. |
| Last view of unloaded tabs | On | An unloaded tab shows the page as it was right before it unloaded and how long ago that was. |
| Switch to unloaded tabs by their last view | On | With Groupflow's hold-to-switch wheel, an unloaded tab is shown by that picture instead of loading (below). |
| Keep last views after a restart | Off | Saves those pictures in the profile, only where Firefox would store its own thumbnails (below). |

Unloaded tabs also get a line under the site: "Unloaded · seen 5 minutes ago",
or "last used" when there is no picture of them.

The current tab previews too. Firefox shows it without a picture, as you are
already looking at it; Peekflow takes one as you point at it (shown, not kept)
and the line reads "Current tab".

## Switching to unloaded tabs by their last view

With **Switch to unloaded tabs by their last view** (on) and Groupflow's
**Switch tabs with the wheel while holding** (Shift by default), stepping onto
an unloaded tab does not load it. The page area shows it as it was right
before it unloaded, the whole visible page, with "Last view · 5 minutes ago ·
click to load" in the corner. Keep stepping and the next tab shows the same
way; a loaded tab is simply switched to.

In the list that tab is the current one, as a tab you switch to is: it takes
the selected look (Zen's own, and Glassflow's), its row is brought into view
(Groupflow scrolls its folder to it, holds it at the folder's edge and lights
it on the folder's line), and the tab still loaded under the picture gives the
look up until you go back to it.

A tab with no picture (not loaded since the browser started, or its picture
has gone) has nothing to show, so it loads, as a tab stepped onto always did,
once the stepping rests on it for about a fifth of a second. Passing over it
loads nothing: the list shows where you are and the page area keeps what it
showed. A picture still being made (the tab unloaded a moment ago) or kept in
the profile is waited for and shown instead.

The picture works like the page frozen at that moment. Right before a tab
unloads, Peekflow also notes, from the page itself, what was on screen and
usable: its links, buttons and other controls, fields, seek bars and media with
their time (only the top page, only what is visible and not covered).

- **Pointing** shows the page's own pointer (a hand on links, a text cursor on
  fields) and, over a link, its address in the status panel (Zen Turbo warms it
  as for a page).
- **A link** works as on the page, from the page's own origin and with
  Firefox's default referrer policy:
  - already open in another tab: Tab Router switches there (as for a click on
    the page) and this tab stays unloaded;
  - from a folder's own page, with the middle button, Ctrl or Cmd, or a link that opens its own tab: a
    new tab right after this one, in its folder, and this tab stays unloaded;
  - otherwise this tab goes straight to the link. Its old page is not loaded
    first; it stays one step back, so Back returns to it.
- **Anything else** (a button, a play button, a seek bar, a field, the wheel,
  typing) makes the tab the one in use: it loads behind the picture, and once
  its page is back what you did is done again there, on the same control
  (found again by where it was and its label; if something else is there now,
  such as a banner that came with the reload, nothing is pressed). Typing and
  scrolling done meanwhile follow. The picture fades once the page has loaded,
  or about a second after the page has drawn when the rest of its load is slow
  (a late image or advert used to keep the picture, and every press, for up to
  ten seconds). A press on a control and media then happen at that moment; a
  scroll, typing and a press on a field still wait for Firefox to finish
  restoring the page (it puts back where the page was scrolled and what its
  fields held), and are dropped if you have pressed the page itself by then.
- **Media** come back where they were: a paused video stays paused at its time,
  unless the site already resumed it within two seconds of that (YouTube and
  others resume on their own), and a press on play or the seek bar happens after
  that, so it plays or seeks from there. Choosing an unloaded tab any other way
  (its row, a shortcut) puts its media back the same way, unless you already
  used the page while it loaded. An ad playing before the video (a different
  length) and live streams are left alone. A press on a video reaches only the
  player: a dialog or banner that came with the reload gets nothing.
- **Shortcuts** act on the previewed tab, as on a page: Ctrl+W, Ctrl+L, Ctrl+D,
  F5, Ctrl+Tab and the rest first make it the current tab, then run as usual.
- Escape, or switching to any other tab, puts the current tab back. The note in
  the corner fades after a moment and returns while the page loads.
- Typing on the picture is kept only while the page area has the focus, and
  only typing and editing keys (media and volume keys go on as usual); the
  address bar, find bar and search fields are left alone, shortcuts included.
  Keys for a field are dropped if that field is not found again, and switching
  to another tab hands the keyboard back at once.
- Nothing is done again on another page: if the tab comes back on a different
  site (a sign-in page, a redirect), or not within 10 seconds, no press, keys
  or media changes are sent. A link that turns out to be a download or an empty
  answer loads the old page instead of leaving the tab blank. A link marked
  `noreferrer`, or a page asking for no referrer, sends none.
- A modified wheel over the picture (Shift or Alt switching tabs, Ctrl zooming)
  does not load it.

What a picture cannot do, as it is not the page: hover menus, text selection,
dragging, anything inside frames (many embedded players), canvas games, and
right-click (it loads the page; right-click again for its menu). A replayed
press reaches the page as page events after the page is given a user
activation; Firefox no longer lets the browser synthesize real mouse input
without moving your pointer, so a page that accepts only real input ignores it
(the tab is loaded and the next press works).

The picture covers only the page area and sits below everything Zen floats
over the page: the sidebar (also when compact mode floats it over the page),
the top toolbar and the Library stay above it and keep working, so you can go
on stepping through tabs. While it shows, the pages under it are hidden and
ignore the pointer, and Peekflow checks that a point on the picture finds the
picture; where a theme, another mod or Zen's own state stacks the page area
higher, it places the picture higher until it does, so a click always reaches
it.

With transparent web content on (`browser.tabs.allow_transparent_browser`, used
by Mica and similar window looks), a page without a background of its own lets
the window show through it. Its picture keeps those parts clear (stored as WebP
instead of JPEG) and is shown over the same backdrop, so dark sites do not come
out washed out. Styles an extension adds to a page (a dark mode, a blocker) are
part of the page and appear in its picture as on screen.

## When pictures are taken

Once, right before a tab unloads, and at no other time: switching tabs, loading
pages and pointing at tabs take none. Firefox unloads a tab in two steps (save
its state, then unload); the picture is taken in the first, while the page is
still there, and an unload waits for it at most 0.8 s. Firefox's Unload Tab,
its low-memory unloader, Zen's space unloading, Tab Unloader and Groupflow's
idle tabs all take that path; an unload that skips it gets no picture.

The picture is drawn from the page itself, like printing it, not read off the
screen: other windows, the sidebar, menus and popups cannot appear in it, and
it works for a tab you have not looked at. Protected video (DRM) shows black.
The whole visible page is kept for switching (the 40 most recently unloaded
tabs, within about 48 MB per window, the oldest going first) and its top,
small, for the hover preview. A loaded tab's hover picture is
Firefox's own live one, shown and not kept.

**Keep last views after a restart** (off) also saves the whole-page pictures in
your profile, in `zz-peekflow-views`, so tabs restored at startup show how they
were. It saves only where Firefox would store its own page thumbnails (the
same check, `PageThumbs.shouldStoreThumbnail`): never from a private window, an
about: or error page, a non-2xx response, or a page sent with
`Cache-Control: no-store`, which banks and webmail use so nothing of theirs is
kept on disk. Those still get an in-memory picture. A minute after startup,
pictures of tabs no longer open are removed; turning the setting off deletes
the folder.

## Privacy

Pictures live in memory against their tab, the same content the page itself
held while loaded: closing the tab or window drops them, and a private window's
are gone when it closes. Nothing reaches the disk unless **Keep last views after
a restart** is on, and then only under the rule above. Tabs restored at startup
have no picture unless that setting saved one.

What a picture notes about its page (its address and site, links, controls
with their labels, media times; never what you typed into fields) is kept with it, in memory, and beside it on disk (`<id>.json`) only
when the picture itself is saved under the rule above. A private window keeps
it in memory only, gone when the window closes. Nothing is sent anywhere.

Saved pictures follow Firefox's clearing too: closing a tab deletes its file;
**Clear browsing history** (or Clear Recent History) deletes them all;
**Forget About This Site** deletes that site's; and when Firefox is set to clear
history on shutdown, the folder is deleted at the next start. Nothing is sent
anywhere: pictures are drawn and kept locally.

## Turning it off

Peekflow sets the two Firefox switches above from its own settings. They are
handed back only when Peekflow is turned off or removed: the last window
running it restores the previous values and removes user overrides that did
not exist before. Closing windows or quitting the browser leaves them as
Peekflow set them. Later manual edits to the native switches survive settings
refreshes and shutdown. Changing the corresponding Peekflow setting applies
that choice again.

## Not included

Loading an unloaded tab when you point at it, to show a live picture. Firefox
already warms up loaded tabs on hover and prepares the connection for unloaded
ones; fully loading them would undo what unloading saves and fetch pages you
only pointed at. The last view covers the same need without that cost.

## Zen integrations

Since Zen 1.27b, pointing at a pinned or Essential tab that has an integration
(calendar, mail, pages, pull request status) opens Zen's integrations panel in
place of the tab preview. Peekflow yields: it does not replace or move that
panel, and the preview you get on other tabs is unchanged. This is covered by a
Node test with fakes only. It was not run against a signed-in integration.

## October 2026 update

Concurrent thumbnail requests for the same document revision share one capture. Navigation, closure, and retirement invalidate stale results; available native thumbnails are reused. Optional capture work yields to foreground activity.
