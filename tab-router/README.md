# Tab Router

Sorts tabs into nested tab groups -- groups and subgroups -- by domain and URL path, using rules you write once, or with automatic rules.

Requires `sine.allow-unsafe-js` set to `true`.

## Install

```
https://github.com/Dragon74X/Zen-Personal-Mods/tree/main/tab-router
```

## Rules

One per line, or separated by semicolons:

```
github.com, gitlab.com > Dev
youtube.com, twitch.tv > Watch
docs.google.com, sheets.google.com > Work
```

Left of the `>` is a comma-separated list of domains; right of it is the group name. A name containing the separator nests: `Work / Email` files the tab into an **Email** subgroup inside a **Work** group, created as needed. Subdomains match automatically — `github.com` also catches `gist.github.com`. The first matching rule wins, so put narrower rules first.

Anything without a matching rule is left alone, unless **Sort everything automatically** is on (it is, by default). Automatic mode groups an unmatched tab under its own domain, and with **Use subdomains as subgroups** on it nests by subdomain as well.

## Safety

**Tabs already in a group are skipped by default.** Routing only touches loose tabs, so anything you filed by hand stays where you put it. Essentials and pinned tabs are skipped too, each its own toggle.

Glance tabs, split-view tabs and Zen's blank placeholder tabs are skipped unconditionally — they are not toggles. Placeholders in particular cannot be grouped at all; `addTabGroup` returns null for them.

**Re-file tabs that drifted** (on) is the one exception to *skip grouped*. A link opened from a grouped tab inherits that group even when it goes somewhere unrelated, so a tab whose group path no longer matches where it belongs gets re-filed rather than stranded. A tab in a deeper subgroup of its path stays there, and so does one in a folder made by hand where its path would add a section, creator, channel or game subfolder; a tab in any other folder off its path is re-filed.

Routing starts as soon as the tab's URL is known, without waiting for page load.
Events within one event-loop turn share a single route using the latest URL;
title changes cannot postpone it. Redirects and SPA navigation route again as
their destination becomes known. Group ordering has its own timer.

Only `http` and `https` tabs are considered. `about:`, `file:` and `chrome:` are ignored.

## Sorting

Separate from routing, and applied after it. **Order groups and subgroups**
sorts alphabetically (default), by creation date, or not at all. **Loose tabs
above subgroups** (on) keeps a group's own tabs above any subgroups it
contains, rather than interleaved. **Follow Zen routes and containers** (on)
uses the destination workspace's container.

For a new tab's first HTTP GET, the native request observer checks Zen's domain
rule before the response loads. If the tab inherited another container, it
opens the request in the routed workspace's container and closes the blank tab.
This also covers `target="_blank"` links, whose destination is unknown when Zen
creates the initial `about:blank` tab. It works without a Tab Router group rule;
Zen's domain matcher selects the destination. POSTs, form submissions, their
redirects, and session restoration are excluded from this first-request path.
External links that redirect to a matching domain follow that same path: the
router remembers the original request until the first page commits. Zen clears
its initial-document flag at a redirect, so relying on that flag alone missed
these container changes. Only that recorded redirect chain can use this path;
later navigation in a loaded page still gets the session-state checks.

For already-loaded pages, a container change waits for the load to finish, then flushes session
state. Ordinary iframes do not block it. Tabs with back history, form state,
session storage, or POST data (including nested frames) keep their current
container. The native close veto remains active. Group/workspace filing
proceeds immediately, including while a page is loading. A pending
container check retries on network completion even if the tab has already been
filed and **Re-file tabs that drifted** is off. Pending tabs do not influence
their destination group's container choice. Already-filed tabs with a matching
rule can also repair a container mismatch; deeper manual subgroups are preserved.
A folder's own page tab (Groupflow) is never reopened: Groupflow opens it in the
folder's container.
`sortAll()` returns a Promise;
use `await TabRouter.sortAll()` when you need completion.

`TabRouter.applyOrder()` re-runs just the ordering pass.

## Switching to a page that is already open

**Switch to a page that is already open** (on). Clicking a link to a page that
is already open in another tab switches to that tab instead of opening a copy,
whether the page would open it in place or in a new tab; a new tab whose first
page is already open elsewhere (opened by another app or typed) closes and
switches to it too. Middle- and Ctrl/Cmd-clicks on links, bookmarks and history
switch the same way. A new tab you ask for by a command always opens: **Open
Link in New Tab** (or in a container tab), **Open in New Tab** on a bookmark or
history entry, and the address bar's Alt+Enter. Tabs in every space of every window
count, in whichever container the page is open (the link's own first); Zen
changes space as needed. Within the matching container, the router prefers
a loaded tab over a discarded copy. It waits for the destination window to
activate before accepting a cross-window switch. Private windows only reuse
pages in private windows, and regular windows only reuse regular pages.

When a switch lands you in another window -- one of these, or the address
bar's **Switch to Tab** -- that window comes forward and, once it shows the
page, two pill-shaped gleams in the loading bar's colour (Blended Addressbar's or the Deta Loading Bar's
when one draws it, else Zen's own loading indicator's) run in from the sides along
the bottom of its page (on the window's margin just below it), gathering speed like waves, then run
into each other in the middle and merge into one pill that swells and fades,
so the eye finds it; the window you leave plays it the other way at once,
the pill welling up in the middle, parting and running out to the sides (with reduced
motion only the merged pill appears and fades). Switching tabs in a window can play them too, by **Tab switch animation**:
**In** (the default) runs them in at once; **In, following the load** runs a
loading page's pills in with its progress and merges them once it is done (a
page already loaded plays In); **Out** plays them out over the page you leave;
**Out then in** plays both; **None** neither. A loaded page that Firefox
shows only once its picture is ready (with GPU compositing the old page stays
on screen a moment) plays the frame it appears. Arc 2.0 has its own tab switch
animation; pick one of the two. Moving
between windows yourself shows nothing, nor does picking a tab whose page Zen
brings into the window you are in. Zen keeps a copy of each tab in every
window; a copy that has not loaded yet (every copy after a restart, and a
new window's copies of tabs that were already open) counts as the window
whose page is loaded, so these switches go there instead of pulling the page
out of it.

New tabs opened through Firefox's link opener by a click -- middle- and
Ctrl-clicks on links, bookmarks and history -- are checked before the tab
exists, so an open page is switched to at once and no tab flashes in; those
opened by a command open as asked. With routing on, such a tab is created in the container Zen's route asks for
(rather than reopened in it afterwards) and filed into the deepest folder of its
path that already exists, before it is drawn; any missing levels are created
once it has loaded, as before. Tab Router also opens Groupflow's folder pages.

A link clicked inside one of Groupflow's folder pages opens in its own tab in
that folder (or wherever routing files it), so the page tab stays on its page.

When a switch comes from a link, Tab Router tells Groupflow which tab the link
was in (a `ZzRouterSwitchedTo` event on the tab switched to, before the
switch). With Groupflow's **Keep link tabs under the tab they came from**, a
tab in the same folder then moves under that tab.

Only real link clicks and new tabs are checked, so back and
forward, reloads, form submissions (and their redirects), redirects in general,
sign-in steps and pages that navigate by script are never switched. To open a
copy on purpose, hold **Alt** while clicking (middle-click included), or use
**Duplicate Tab**; session restore and reopening closed tabs make copies as
before. Clicks holding the keys Zen uses for its own link actions are left to
Zen: Glance, split view and, from Zen 1.25, Little Zen (Shift, Alt and
Ctrl+Alt by default on new installs; whatever is set in Zen's settings). On
Zen 1.25 a plain Alt-click therefore opens split view; Alt with a middle-click
or **Duplicate Tab** still makes a copy. Application paths such as `#/inbox` and `#!/settings` identify distinct destinations. The same page ignores `#anchors`, tracking parameters (`utm_*`,
`fbclid`, `si`, …), `www.` and `m.` hosts, a trailing slash or dot, the order of query
parameters and the case of `%2f`-style escapes. A YouTube video is one page however its
link was written (`youtu.be/ID`, `/watch?v=ID&t=30`); its start time, `feature` and `pp` are
ignored, its `list` is not. A tab still loading its first page already counts as open, so
two tabs opened together for one page leave one. One open in the link's own
container is preferred, else one in any other. The page side is a small window actor
(`links-child.sys.mjs`) that reacts to clicks only; the list of open pages it
reads holds addresses reduced to that comparison key.

## A new tab opens Zen's address bar

**A new tab opens Zen's address bar** (on). Zen 1.25b opens the new-tab page
instead of its address bar whenever something replaces that page, as a new-tab
extension does: Ctrl+T and a middle-click on the sidebar then make a tab and
switch to it, with no choice of what to open. Zen took that back a few days
later, for the release after 1.25b. Until then this keeps the address bar: Zen
is asked the same question with the replacement out of sight, so it answers as
it did before. Nothing else changes: the extension's page is still the page a
blank tab shows, **Replace the new tab page with the address bar** in Zen's
settings (`zen.urlbar.replace-newtab`) still decides whether the bar is used at
all, and on a Zen that no longer looks at the replacement this does nothing.
Turn it off to get the extension's page on every new tab.

## Folder pages

When it files a tab, Tab Router records each folder level's own page for
Groupflow's **Folders open their own page**: the site's front page for the
domain level (`https://youtube.com/`), the subdomain's for a subdomain level,
and the channel, Nexus game or author, music page or path section a level is
for. A level keeps the first page it is given; groups named by your own rules
get none. Pages set or cleared by hand in Groupflow win. Folders made before
pages existed get theirs too: a level with its own channel, game or section
keeps that, and a site or subdomain level named after its tabs' site gets that
site's front page.

A tab restored unloaded after a restart reports `about:blank` until it loads;
Tab Router reads its real address from its saved session, so its creator or
game picture, the open-page check and folder pages all work before it loads.

## Splitting YouTube by creator

A watch address names the video and never the channel, so no path rule can
split YouTube tabs by creator. **Subgroup by creator** asks YouTube's oEmbed
endpoint for the video's author — one ~1KB JSON request per *new* video, no
key — and files the tab as *Youtube / Creator*. Off by default.

What the request is, exactly, because it is a network request:

- **Built inside the tab's container.** The channel carries the tab's
  `userContextId`, so its cache entry lives in that container's partition and
  is not visible from any other container.
- **Anonymous.** `LOAD_ANONYMOUS` strips cookies in both directions: YouTube
  receives no account cookies from this lookup and it writes no cookie back.
  The request still exposes your network address and the requested resource.
- **Bounded.** Section pages read at most 1 MiB so metadata after a site's
  inline styles is reachable; other requests remain capped at 512 KiB. Each gives up
  after fifteen seconds, and a picture that decodes larger than 4096
  square is refused before it is drawn.
- **Private windows ask nothing unless allowed.** See Private windows.
- Creator names are cached by video ID, so `&t=` timestamps do not create extra
  entries. Missing avatars can repeat the oEmbed lookup for the channel URL.
  Failed requests or unusable metadata wait 6 hours before being asked again.

### Creators on any other site

The same setting files creators everywhere else, without a list of sites to
keep up:

- **Profile addresses** by their shape on any site (`/@name`, `/channel/`,
  `/user/`, `/u/`, `/profile/`, `/creator/`, `/r/` and similar), and at the root
  of sites that keep profiles there (Twitch, Kick, X, Instagram, Patreon,
  GitHub, OnlyFans, Fansly and others). Shared words such as `/model/` or
  `/artist/` count only once the page says it is a person or profile.
- **Who made a page**, read from the page you are viewing when Tab Router
  asks: its structured data (`author`/`creator`), microdata, author link or
  `meta name=author`, and otherwise the site's own oEmbed. Because it is your
  page, signed-in and age-checked content is read like any other; no site is
  skipped for what it shows. Only inert markup is read, never page scripts.
- The page side is untrusted: names are bounded and cleaned of control and
  bidi formatting characters, and a creator must live on the page's own site.
  A profile's live preview image is used for its picture, so the picture needs
  no anonymous fetch. A site's oEmbed answer that names no usable author is
  not asked for again for 6 hours.
- **Pictures come only from the page's own site or its known image host**
  (YouTube's `ytimg.com`/`ggpht.com`/`googleusercontent.com`, GitHub's
  `githubusercontent.com`, Twitch's `jtvnw.net`, X's `twimg.com`, Reddit,
  Instagram/Facebook, Vimeo, SoundCloud, TikTok, Substack, Spotify, Bluesky).
  A page that names a picture on any other host (an ad or tracking server) is
  ignored, so a lookup never reaches a third party the page chose.

**Pictures on tabs and subgroups** operates independently of movement and
**Subgroup by creator**. It includes pinned tabs, Essentials and already-grouped
tabs. To picture creators on other sites it reads each page's creator as above,
asking the site's oEmbed endpoint where needed, even with routing and
**Subgroup by creator** off. Enable Groupflow to render the pictures. Zen's
manual tab icons take precedence; loading/audio/PiP controls and native
favicons remain native.
Navigation, picture disable and Router unload remove owned overrides. Library
copies display the same token but never route.

Cache keys use container IDs and verified subject URLs, not folder names.
Different channels named alike get separate automatic groups and pictures;
renaming a managed group preserves its association. Groupflow saves semantic
ownership in its existing `groupflowGroups` window record. Historical groups
without identity remain unmanaged; their names and member tabs do not establish
ownership. Their pictures recover when the folder name matches a verified
member subject and every live member agrees on its picture and container.
This changes presentation only; root site folders and mixed subjects retain
favicons. Groupflow persists the recovered picture and container independently
of routing ownership. Label-only picture caches are refetched from verified
member URLs because the old format contains no subject or container identity.
Manual subfolders below a matching root keep their placement.

One pending metadata request retains all interested tabs in its container.
Completion checks each tab's current navigation; closed or navigated-away tabs
are not routed. Failed requests retry on activity after 6 hours. There is no
periodic retry. Clearing history cancels requests and removes learned pictures
without starting another lookup, and empties the cache file; **Forget About
This Site** drops that site's entries from it. With history turned off
(`places.history.enabled` false) nothing is written to the cache file.

```js
TabRouter.creators()          // container:resource -> verified subject record
TabRouter.forgetCreators()    // clear metadata and pictures
TabRouter.forgetCreators(id)  // remove this video/resource in each container
```

The creators cache retains at most 300 metadata records; the avatars cache
holds the pictures of open tabs and folders (see Cache storage), at most 300
subjects with 64px icons and optional 384px-wide banners.
Anonymous requests use the tab's container.
Private windows persist **0** records and, unless **Look up names and pictures
in private windows** is on, start **0** metadata/image requests.
Literal IPs, local hostnames, URL credentials and non-HTTPS lookup/redirect
targets are rejected; the hostname check does not classify DNS results.

### Nexus game and author hierarchy

Enable URL path subgroups and include `nexusmods.com` in the allowed domain list.
Game/mod/file pages use **Nexus / Game**; profiles with verified source context
use **Nexus / Game / Author**. Both author folders and profile tabs use the game
cover, with **0** author-avatar requests. A one-level explicit root rule such as
`nexusmods.com > Mods` retains that root; explicit multi-level destinations remain
fixed. The nesting limit still applies.

Context comes from the preceding game URL, actual opener, restored semantic
ancestry, or one optional `zzrouterNexus` tab record for profiles whose placement
cannot reconstruct their game. No selected-tab inference or global author/game
mapping. Explicit numeric `gameId` filters use cached game metadata or Nexus's
anonymous public GraphQL `game(id:)` query. Native container replacement transfers
context, while author nesting itself keeps the tab's container.

Navigating from an automatic author group to a same-game mod exits the Author
level. Manual deeper folders remain intact. Direct profiles without a game keep
existing placement; newly opened unresolved profiles stay directly in the Nexus
root. Navigation away from Nexus clears inherited context.

### YouTube Music names

Music `/browse/` and `/playlist` collections use names from canonical page
metadata. Opaque IDs stay internal; missing or inaccessible metadata leaves the
tab at its configured destination. Explicit hierarchy, aliases, punctuation and
non-Latin names remain intact. Playback/tab-title changes cannot rename a
collection. Verified track channels can supply pictures; album artwork is never
used as an artist portrait. No artist/album/playlist hierarchy is imposed.

## Inspecting it

```js
TabRouter.status()       // what routed, what did not, and why -- copied to the clipboard
TabRouter.preview()      // every tab and the group it WOULD go to -- moves nothing
TabRouter.explain()      // how the selected tab resolves: host, base, path segments, target
await TabRouter.sortAll() // run a routing pass and wait for container checks
TabRouter.applyOrder()   // re-sort groups and push loose tabs above subgroups
TabRouter.groups()       // group names currently in this window
TabRouter.groupTree()    // the nesting as text, copied to the clipboard
TabRouter.log()
```

`preview()` is the way to test rules safely: write them, check the output, then
enable routing. `explain()` is the same question for one tab, with the
intermediate steps shown — useful when a rule matches but the path does not
come out as expected.

### Writing rules from what you already have

```js
TabRouter.suggestRules()                   // one rule per domain you have open
TabRouter.suggestRules({ subdomains: true })  // plus a nested rule per subdomain
TabRouter.suggestRules({ minTabs: 2 })     // ignore one-off domains
TabRouter.suggestAliases()                 // slug = Pretty Name lines, from page titles
```

Both copy to the clipboard, ready to paste into the **Rules** and **Path name
aliases** boxes.

### Learned names

Automatic mode learns pretty names for path slugs from tab titles as it goes.
A site's unread count at the start of its title, such as `(1)` or `[12+]`, is
left out of learned folder and creator names (and dropped from ones learned
before).

```js
TabRouter.learned()        // slug -> name, everything learned so far
TabRouter.forget("slug")   // drop one
TabRouter.forget()         // drop all of them
```

### When filing goes wrong

Start with `status()`. It reads only — nothing moves — so it is safe to run the
moment something looks off, and it copies itself to the clipboard.

Its **stalled** list is the one to read first: tabs that are not skipped, do
have a target, and are still not under it. Those are the tabs the mod was
supposed to file and did not. Everything else in the report explains why —
the skip histogram and the last forty log lines.

`instanceGeneration` above 1 means this window loaded the script more than
once. The mod retires the older copy when that happens, so a high number is a
record of re-injection rather than of copies running at the same time.

```js
TabRouter.status() // read-only; stalled tabs, skip reasons, recent log
TabRouter.diag()   // runs the eject experiment on the selected tab
```

`diag()` reports the Zen version, which grouping APIs exist on your build, and
whether a tab can actually be ejected from its group — everything needed to
work out why a level refuses to nest. Run it on a tab that is already in a
group, and it copies the result to the clipboard.

## Subgroups

Nesting uses real tab groups, never Zen folders, so nothing gets pinned. Automatic mode builds the path for you: `docs.proton.me` becomes **Proton / Docs**, and with URL path subgroups on for `nexusmods.com`, `nexusmods.com/games/stalker2` becomes **Nexusmods / Stalker 2**. Slugs are prettified (`crimson-desert` → Crimson Desert); slugs without word boundaries need an alias (`baldursgate3 = Baldur's Gate 3`) — `TabRouter.suggestAliases()` writes those from your page titles.

Path subgroups are off by default (**Use URL path as subgroups**). When on, **Site list mode** applies them to **only the listed sites** (the default; the list holds `youtube.com`) or to **every site except the listed ones**, so a deep path on other sites does not explode into subgroups. **Nesting limit** caps the total depth regardless of what the rules ask for.

`TabRouter.groupTree()` prints the current nesting.

## Notes

Creates groups with `gBrowser.addTabGroup` and moves tabs with each group's `addTabs`. Subgroup creation relies on `addTabGroup({ insertBefore: tab })` placing the new group at the tab's position — a tab already inside a group therefore produces a group nested inside it. If a level refuses to nest on your build, the log says so and the group is kept flat rather than lost. Group matching is by label, case-insensitive, so a rule pointing at a group you already made will use it rather than creating a duplicate.

Turn off **Create groups that do not exist yet** to only ever use groups you made by hand. A rule naming a group that does not exist then leaves the tab where it is: no container reopen, no workspace move, no leaving its current group. If only a subgroup is missing, the tab still goes into the existing parent.

### Little Zen

Zen 1.25's Little Zen windows (a single page in a small window) are left alone:
nothing is sorted, switched to or remembered there, and their tab does not
count as open for switching. A link clicked in one opens as Zen would open it.
Moving the page into a full window with **Open in** files it as usual.

## When Sine says it cannot read a mod's preferences

Sine installs one mod out of a multi-mod repository by moving the folder it
wants through a fixed `chrome/sine-mods/temp` path, deleting the rest of the
extracted repository, then moving it into place. Two installs at once -- the
startup auto-update is several at once, and every mod in this repository takes
that path -- can leave one mod's folder nested inside another's, or stranded
in `temp`. Sine then looks for it where it should be, finds nothing, and warns
`Failed to read preferences for mod <id>` on every rebuild.

Every mod now includes a session-scoped Sine update guard. It serializes
install/update operations and waits for file replacement before preference
reads. Tab Router no longer moves stray folders: that scan could steal an
active update's staging folder. See [update recovery](../README.md#sine-update-recovery)
for the one-time bootstrap and existing missing folders.

## License

MIT

## October 2026 update

Existing tab/folder menus offer Why here?, Preview sorting, Keep here / Resume routing, and eligible Refresh automatic picture. Locks persist through native tab values or Groupflow session metadata without suppressing picture/title updates. Verified local pictures decorate native search results without requests per keystroke. Tools exposes rule generation, validation, and editing; invalid edits preserve stored rules. Requests share bounded process ownership while revalidating each consumer; affected picture writes/repaints coalesce. Sorting skips already-correct nodes.

## Nexus artwork (1.37.0)

**Nexus game icon** defaults to the site's square `thumbnail.jpg`, with **Cover**
as an option. A canonical game page and its numeric artwork ID must agree before
any rendition is used. Existing cached covers remain visible while thumbnails
load; unavailable thumbnails fall back to covers. V1 artwork retains its cover.
Game metadata may name Nexus's `www`, `next` or bare official host. These aliases
share the same verified game path, so current pages such as Expedition 33 can
load their artwork without accepting another game's page or an external host.
Manual icons retain priority. “Refresh automatic picture” retries the preferred
source and refreshes an enabled banner while retaining usable cached artwork.

**Nexus game banners** offers **Off** (default), **Folders**, **Tabs**, or
**Folders and tabs**. **Banner opacity (%)** accepts 0–100, default 25. Artwork
sits beneath existing tint, sheen and rim layers; text, controls, loading/media
indicators, corner geometry, hover and selection styling remain unchanged.
Update Groupflow and Glassflow alongside Router for these layers.

Only the game's `hero.jpg` is used—not promotional strips or mod-author images.
Nexus documents [V2 artwork](https://graphql.nexusmods.com/#definition-ArtworkSchemaV2)
and [thumbnail/cover URLs](https://github.com/Nexus-Mods/Vortex/blob/master/docs/game-art-assets.md).
The downloaded banner is decoded, limited to 4096 pixels per source dimension,
and scaled to 384 pixels wide. Icons and optional banners share the
pictures cache. A failed request retries on activity after 10 minutes. Off
starts no banner requests; private windows start none unless allowed. Container
partitioning, anonymous requests and the 15-second timeout remain in force.

### Tab covers

Three settings, each off by default and separate from **Nexus game banners**,
give a tab its own cover art in place of its game's banner:

- **Video thumbnails on tabs**: YouTube's thumbnail from the video's address,
  so unloaded tabs show it too; other video sites' preview picture once loaded.
  **Video picture** picks the **Thumbnail** (often large text) or a **Frame
  from the video**, a still from partway in with no added text (YouTube).
- **Nexus page covers on tabs**: a mod's or collection's own page picture. A
  game's own page keeps its banner. **Nexus mod tab picture** picks the mod's
  **Main picture** or its **Game banner**. Nexus's public data has no separate
  mod banner, only the main picture and thumbnails of it.
- **Cover art on other tabs**: any other page's sharing preview picture.

**Cover art opacity (%)** applies to banners and covers alike, and **Cover art
blur (px)** (0–20, default 0) softens text baked into thumbnails and banners;
both reuse cached artwork. Covers are fetched anonymously in the tab's
container, at most three at a time, decoded to 384 pixels wide with any black
bars (a 4:3 video's frame) cut off; a failed one is not asked for again that
session.

### YouTube channel banners

**YouTube channel banners** offers **Off** (default), **Folders**, **Tabs**, or
**Folders and tabs**, like Nexus game banners: a creator's subfolder, and tabs
of that channel and its videos (a video's own cover wins when that is on). The
banner sits near the end of the channel's page, about 1.5 MB in, past what the
name and avatar lookup reads, so it is its own anonymous read of at most 3 MiB,
once per channel, after the channel's icon is in. It is cached with that icon.

Recovered display associations continue through Groupflow's session mechanism.
Artwork changes never claim routing ownership, rename/reparent folders, or move
tabs. Opacity changes reuse cached raster bytes without fetching another image.

## Private windows

A private window routes tabs like any other, including as they open, and reads
creator names from the pages you load in it. It saves nothing: no learned
names, creators, pictures, covers or session records, and its pictures never
enter the cache file. What it learns stays in that window's memory, including
its own copy of page metadata, and is gone when the window closes.

Private and normal windows never see each other's open pages: a link in a
private window switches only to a page open in a private window, and a link in
a normal window only to one open in a normal window. When the last private
window closes, every normal window drops what it still held of private pages
and sends the open-page list to the content processes again without them.

**Look up names and pictures in private windows** (off by default) decides
whether it may ask sites online: creator names, pictures, banners and covers.
Off, it asks nothing and shows only what normal windows already cached. On,
lookups are anonymous, in the window's container, and go through the private
network cache.

## Cache storage

Creators, avatars, tab covers and learned names use
`zen-personal-mods-router-cache.json` in the profile, shared by browser windows.

Pictures (icons, banners and covers) are kept for what is open when a window
closes: closing a window keeps those of the windows still open, and quitting,
or closing the last window, keeps every window's. A restart then shows them
without fetching. Anything closed before that is dropped, so the file holds
what you use rather than filling up. A window running an older copy of this
mod, which cannot say what it shows, leaves the file as it is.
If that file cannot be opened they fall back to one preference each, where the
avatars are kept under 900000 characters, banners discarded before icons.
Existing cache preferences are migrated only after the replacement file is
written successfully. A failed migration retains their original bytes. Native
JSONFile batches writes and flushes at shutdown; entries keep their
container/resource keys and the 300-picture, 200-cover, 200-name and
300-creator limits within a session.
Routing rules and user settings remain preferences. This addresses the large
`zzrouter.creators`/`zzrouter.avatars` preference warnings, not unrelated
browser or extension console exceptions.
