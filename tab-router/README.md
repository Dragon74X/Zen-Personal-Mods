# Tab Router

Files tabs into nested tab groups by domain and URL path, switches to already open pages instead of duplicating them, and adds pictures to tabs and groups.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Routing

- Routing is off by default (Turn on routing).
- Rules map domains to group names, one per line or separated by semicolons: `github.com, gitlab.com > Dev ; youtube.com > Watch`. Subdomains match; the first matching rule wins.
- A group name containing the subgroup separator (default ` / `) creates nested groups.
- Sort everything automatically names groups from the site when no rule matches. Subdomains and URL path segments can add subgroup levels. Generic path words are ignored, extendable by a list.
- Aliases (`key = Pretty Name`) rename generated names.
- Subgroup by creator files YouTube channels and creators on other sites into subgroups.
- Only http and https tabs are routed. Glance, split view and empty tabs are always skipped.
- By default, tabs already in a group, Essentials and pinned tabs are skipped. Tabs whose group no longer matches can be re-filed.
- Follow Zen routes and containers resolves the workspace from Zen Space Routing rules and the container from the workspace or the destination group.
- Groups and subgroups can be sorted alphabetically, by creation date or left manual. Loose tabs can sit above subgroups.

- After automatic filing, Zen's small message offers Undo. Undo puts the tab back and turns on Keep here for it (Offer Undo after filing a tab, default on).
- Tab context menu, for a tab in a folder: Always file this site in this folder adds or removes a rule.
- Keep here can be given a keyboard shortcut (empty by default).

## Switching to open pages

- A link click or new tab whose page is already open in another tab (any space or window) switches to that tab.
- Optional, off by default: a plain click on a bookmark or history entry in a menu or toolbar goes to the tab that already shows the page instead of loading it into the current tab (Also switch from bookmarks and history). A page already shown in the current tab loads as usual.
- Commands that ask for a new tab (Open Link in New Tab, Alt+Enter and similar) open a copy. Alt-click and Duplicate Tab also open a copy.
- URL comparison ignores anchors, tracking parameters, `www.` and a trailing slash.
- Private and regular windows do not reuse each other's pages.
- Tab switch animation plays pill-shaped gleams along the bottom of the page: In, In following the load, Out then in, Out, or None.

## Pictures

- Pictures on tabs and subgroups: YouTube channel avatars, Nexus Mods game thumbnails, and creator pictures read from page metadata and oEmbed. Requires Groupflow.
- Nexus game icon: Square thumbnail or Cover.
- Banner options: Nexus game banners, YouTube channel banners (Off, Folders, Tabs, Folders and tabs).
- Video thumbnails on tabs, with source Thumbnail or Frame from the video.
- Nexus page covers on tabs, with source Main picture or Game banner.
- Cover art on other tabs.
- Cover art opacity (%) and Cover art blur (px).
- Look up names and pictures in private windows is off by default; private windows store nothing persistently.
- Learned names, creators, avatars and covers are cached in `zen-personal-mods-router-cache.json` in the profile directory.

## Settings

- General: Turn on routing, Switch to a page that is already open, Also switch from bookmarks and history, Tab switch animation
- Naming: Subgroup separator, Nesting limit, Rules, Sort everything automatically, Use subdomains as subgroups, How many subdomain levels, Use URL path as subgroups, Site list mode, Site list for paths and picture exclusions, Extra path words to ignore, Domain, subdomain and path name aliases, Create groups that do not exist yet, Subgroup by creator
- Pictures: Pictures on tabs and subgroups, Look up names and pictures in private windows, Nexus game icon, Nexus game banners, YouTube channel banners, Video thumbnails on tabs, Video picture, Nexus page covers on tabs, Nexus mod tab picture, Cover art on other tabs, Cover art opacity (%), Cover art blur (px)
- Sorting: Order groups and subgroups, Loose tabs above subgroups, Follow Zen routes and containers
- Leave alone: Tabs already in a group, Re-file tabs that drifted, Essentials, Pinned tabs
- Timing: Sort everything at startup, Wait before re-sorting (milliseconds), Wait before the startup pass (milliseconds)
- Troubleshooting: Log what it is doing

## Menus

- Tools menu: a Routing rules submenu with Generate from open tabs, Validate and Edit (clicking the row itself opens Edit).
- Tab and folder menus: a Keep here tick, and a Sorting info submenu (clicking the row itself runs Why here?) with Why here?, Preview sorting and Refresh automatic picture. The tab group editor lists the same commands without the submenu.

## Console helpers

- `TabRouter.sortAll()`, `TabRouter.preview()`, `TabRouter.explain(tab)`
- `TabRouter.suggestRules()`, `TabRouter.suggestAliases()`, `TabRouter.validateRules()`
- `TabRouter.groups()`, `TabRouter.groupTree()`, `TabRouter.diag()`
- `TabRouter.learned()` and `TabRouter.forget()`

## Requirements

- Zen Browser (workspaces, Space Routing, tab groups).
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Groupflow for pictures, banners, covers and folder pages.
