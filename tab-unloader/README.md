# Tab Unloader

Unloads tabs that have sat untouched for a set time. Tabs stay in the sidebar and reload when selected; nothing is closed.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Behavior

- Off by default. When enabled, a sweep runs at the configured interval and unloads tabs idle longer than the threshold, oldest first.
- The first sweep runs about 15 seconds after the window is ready.
- A sweep is deferred (up to 10 seconds) while a workspace animation is in progress.
- A tab is kept if any enabled exclusion applies. Always kept: the selected tab, tabs already unloaded, empty tabs and browser-protected tabs.
- Idle threshold has a minimum of 5 seconds; check interval a minimum of 2 seconds.

## Settings

Timing
- Turn on automatic unloading
- Unload after, default 1800 seconds (30 minutes). Accepts 30m, 2h, 1d or plain seconds.
- Check every, default 60 seconds. Accepts 1m, 90s or plain seconds.
- Unload at most this many at once (No limit, 1, 3, 5, 10), default 5
- Always keep this many tabs loaded (No floor, 3, 5, 10, 20 tabs), default no floor

Never unload
- Keep the last tab you used in each workspace
- Essentials
- Pinned tabs
- Anything playing sound
- Tabs with a notification
- Tabs where you have typed something (read from SessionStore form data; if SessionStore is unavailable the check is skipped)
- Sites where typed text does not count (comma separated URL fragments)
- Calls and screen sharing
- Picture-in-picture
- Glance tabs
- Split view tabs
- Never unload sites containing (comma separated URL fragments)

Other mods
- Turn off Arc's own unloading: while automatic unloading is enabled, sets `arc-tab-auto-unload`, `arc-tab-auto-unload-pinned`, `arc-tab-auto-clean` and `arc-tab-auto-clean-pinned` to off, and restores the saved values when the option or unloading is turned off.

Keyboard shortcuts (empty by default; for example `Alt+Shift+U`)
- Unload all eligible tabs now
- Unload eligible tabs in the current folder
- Keep the current tab loaded (on or off)

Troubleshooting
- Log what it is doing (Browser Console output)

## Menus

- Tab context menu: Keep loaded tick, applied to the selected tabs; marked tabs are never unloaded and show a small lock on the tab icon. The mark ends with the window.
- Tab context menu: Never unload this site, which adds or removes the site in Never unload sites containing.
- Folder and tab group menus: Unload eligible tabs in folder. When Groupflow is present, also shows a loaded/total/playing status entry.

## Console helpers

- `TabUnloader.sweepNow()`
- `TabUnloader.unloadFolder(group)`
- `TabUnloader.status()` lists each tab with its idle time and the reason it is kept or ELIGIBLE.
- `TabUnloader.anchors()` lists the held tab per workspace.
- `TabUnloader.settings()`
- `TabUnloader.log()`

## Requirements

- Zen Browser (uses Zen workspace, essential, glance and split view attributes).
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Groupflow is optional.
