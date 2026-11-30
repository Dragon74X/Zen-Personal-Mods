# Peekflow

Zen's tab hover preview, placed where you choose, with a picture of unloaded
tabs as you last left them.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Preview tabs on hover | On | Turns on Firefox's tab preview (`browser.tabs.hoverPreview.enabled`), which Zen ships off. |
| Where it opens | Beside the tab | Zen's default, or right, left, above, below, or any of the four diagonals of the tab you point at. If there is no room on that side, the preview moves to fit on screen. |
| Gap from the tab | 6 | Pixels between the tab and the preview, for every place but Zen's default. |
| Picture of the page | On | Loaded tabs show a live picture (`browser.tabs.hoverPreview.showThumbnails`). Off removes current pictures and stops new captures, including last views. |
| Last view of unloaded tabs | On | An unloaded tab shows the page as you last left it and how long ago that was. |

Unloaded tabs also get a line under the site: "Unloaded · seen 5 minutes ago",
or "last used" when there is no picture of them yet.

The current tab previews too. Firefox shows it without a picture, as you are
already looking at it; Peekflow takes one as you point at it (shown, not kept)
and the line reads "Current tab".

## Switching to unloaded tabs by their last view

With **Switch to unloaded tabs by their last view** (on) and Groupflow's
**Switch tabs with the wheel while holding** (Shift by default), stepping onto
an unloaded tab does not load it. The page area shows it as you last left it,
the whole visible page, with "Last view · 5 minutes ago · click to load" in the
corner, and the tab is outlined in the list. With no picture yet you see its
name and site instead. Keep stepping and the next tab shows the same way; a
loaded tab is simply switched to.

Click, scroll or type on the picture and the tab loads behind it; the picture
fades once the page is drawn, so there is no blank flash. The first click or
scroll only starts the load, as the page under it is not there yet. Escape, or
switching to any other tab, puts the current tab back.

These pictures are JPEGs of the whole visible page, taken at an idle moment
when you leave a tab you looked at for a second or more, and when a tab's first
load finishes. The 40 most recent tabs keep theirs, in memory.

**Keep last views after a restart** (off) also saves them in your profile, in
`zz-peekflow-views`, so tabs restored at startup show how you left them. A
private window never saves any. A minute after startup, pictures of tabs that
are no longer open are removed; turning the setting off deletes the folder.

## Privacy

A tab is photographed once when its first load finishes, and again when you
switch away from it after looking at it for a second or more, always while it
is still loaded and at an idle moment: scrolling through tabs takes no pictures. Pictures are JPEGs held in memory against the tab. They are not
written to disk unless you turn on **Keep last views after a restart** (whole-page
views only, never from a private window); closing the tab or window drops them,
and a private window's pictures are gone when it closes. Tabs restored at startup have no picture until
you have visited them in this session.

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

## October 2026 update

Concurrent thumbnail requests for the same document revision share one capture. Navigation, closure, and retirement invalidate stale results; available native thumbnails are reused. Optional capture work yields to foreground activity.
