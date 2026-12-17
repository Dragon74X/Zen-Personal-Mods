# Groupflow

Tab favicons and Router pictures default to **Match folder corners**, including
pinned tabs, Essentials and Library copies. **Header → Tab icon shape** also
offers Rounded square, Squircle, Circle and Square. The crop affects the image;
loading, audio and picture-in-picture indicators retain their native geometry.

Runtime compatibility requires testing against installed Zen, Firefox, and Sine versions.

Nested-group persistence, native controls and startup folding, with glass theming
for groups and subgroups in [Glassflow](../glassflow)'s visual language.
Glassflow's live tokens (roundness, accent tone, sheen recipe, rim strength,
glass intensity) are inherited directly, so knobs turned there carry over here
automatically. Without Glassflow installed, the fallbacks reproduce its
defaults.

## Install

Paste this folder's URL into Sine's install box, under Settings -> Mods:

```
https://github.com/Dragon74X/Zen-Personal-Mods/tree/main/groupflow
```

Requires `sine.allow-unsafe-js` set to `true` in `about:config`. Group
styling is on out of the box; **Turn on group styling** is the master switch
if you want it off.

**Show settings for**, at the top of the settings page, shows one part at a
time (*Headers and labels*; *States and profiles*; *Layout and scrolling*;
*Connector lines and marks*; *Corners and other mods*) or *Everything*.
Hidden settings keep their values.

Sizes, corner radii and spacing show pixels (`px`). Enter the unit with the
number, for example `14px`. Gradient spread and rim fade reach also accept
pixels: `80px` ends the fade after a fixed distance along the chosen direction;
`50%` follows half the gradient length. Junction blend accepts a distance up
from the header bottom, such as `12px`. Rail fade length accepts `24px` or
`12%` of the rail height, capped at 45% so the two ends cannot cross.
Opacity and tint keep percentages; opacity also accepts 0–1 (`0.5` equals
`50%`). Multipliers take a number without a unit. Defaults and saved values
stay unchanged.

## Startup folding

After each window restores its session, top-level groups/folders open and all
nested groups/subfolders fold. This covers `tab-group` and `zen-folder` elements
across workspaces; split-view groups are excluded. Loaded tabs remain visible
inside collapsed folders, including through multiple collapsed ancestors.

Folding runs once per window, independently of styling and favicon settings.
Manual toggles, groups created later, and Sine reinjections do not repeat the pass.
When updating an already-running copy, restart Zen to apply the new startup behavior.

The pass waits for Zen startup initialization, restores saved nesting, then uses
the native `collapsed` setter, including accessibility updates and collapse events.
Hierarchy updates follow group events and flush before SessionStore closes the window.
Groupflow also saves parent labels, colours and workspace IDs in `groupflowGroups`:
Zen does not recreate plain groups containing only subgroups on its own.

Clicking a top-level group/folder header keeps the parent open and alternates
between collapsing and expanding the subgroups/subfolders directly under it;
theirs keep their own state until you click them. Collapsing hides unloaded
tabs and keeps the selected tab and recent loaded tabs visible. **Keep each folder's last-used tab when collapsed**
(on for new/unset configurations) also keeps the tab last used in each folder/subfolder, even when unloaded. Existing false values remain unchanged.
A tab showing in a collapsed folder keeps showing when it unloads; collapsing
the folder again decides afresh which tabs it keeps.
**Most tabs a collapsed folder keeps showing** (3; or No limit) caps how many
of those a collapsed folder keeps: with more loaded, the most recently used stay
and the rest fold away with the unloaded ones (still open, back when you expand
the folder). The selected tab and the last-used tab always show and count
towards it. Newly opened background tabs take the most recent available slots,
even when Zen gives multiple tabs the same activity time. A split view uses one
slot. The folder's own page uses the header and takes no row slot. Each tab
answers to the collapsed folder nearest it.
Nested headers and groups without subfolders still toggle individually.
A collapsed group or folder stays folded when a tab opens in it or is moved
into it (Firefox, and Zen's folder code, otherwise unfold it); the new tab shows
like any other loaded or selected tab. Only unfolding it yourself opens it.
Last-selected order uses Zen's native timestamps, including restored session history.
History includes descendant tabs.
If any split-view member remains visible, both member tabs retain their native row.
Visible tabs and ancestor headers remain available to keyboard navigation.
Close and reset controls retain their existing actions.
This works with or without ATG, including when optional group styling is off.
Collapse changes visibility only; it does not load, unload or close tabs.

Folder labels retain the theme's toolbar text colour when a tab inside is selected.
The Label colour setting overrides this foreground without changing the header fill.
Subfolder state labels can override that shared setting.

## Idle tabs

Under **States and profiles**, **Recent unloaded tabs to keep** defaults to 5
per plain folder or subfolder, ranked by last use. Only unloaded tabs beyond
that number and older than **Idle after** (default `1d`) go idle automatically.
Choose **Unlimited** to remove the Idle footer and show all its tabs in their
original positions. Choosing a finite count again restores manual idle choices.
Set the count to 0 for age alone, or the duration to 0 for manual idling only.
Selected, multiselected and explicitly kept tabs stay exempt. Zen's native
folders retain their own behavior.

The footer appears only when the folder has idle tabs. **Idle · 3** means
three tabs. Click it or use Enter or Space to toggle their visibility in their
original positions. The chevron shows whether they are revealed. Selecting
an idle tab brings it back out. Folder collapse and scrolling still apply.

From a tab's menu, for that tab or every tab selected with it (Shift- or
Ctrl-click):

- **Send to idle tabs** puts them behind the row at once and unloads them.
- **Keep visible (never idle)** exempts them; choose it again to undo.
- **Move to new subfolder** makes a subfolder of their folder holding them and
  opens its name and colour editor.
- **Move to folder** lists the folders of the space, nested ones under their
  parent.

A folder's own menu has **New subfolder**, which opens a new tab in a new
subfolder of it. Tab Router leaves tabs and subfolders you move or make this
way where you put them.

## Tab order inside folders

Under **Layout and scrolling → Tab order**, **Order inside folders** decides
how each plain folder's own tabs arrange themselves. Subfolders, a folder's
page and the Idle footer keep their place; a split view moves as one row.

- **Open tabs first** (default): loaded tabs stay together at the top of the
  folder. A tab that loads (you switch to it) joins the bottom of them; a tab
  that unloads goes just under them, so the most recently unloaded come first.
- **Tabs you pick go to the top**: a tab you click, or settle on with the
  wheel, moves to the top.
- **Recently used first**: every tab you settle on (about a second) moves to
  the top.
- **By site** or **By title** keep the folder sorted.
- **As you arrange them**: nothing moves by itself.

**Keep link tabs under the tab they came from** (on): a link that switches to
a tab already open in the same folder (Tab Router's switching) moves that tab
under the tab the link was in. Firefox already opens a link's new tab there.
A tab placed this way stays put for a few seconds, so the order above does not
pull it away; a tab open in another folder stays in its folder.

Only the window you are using arranges (synced windows mirror the moves), and
a tab loaded in any window counts as loaded. Zen's own folders are left alone.

## Tabs not opened yet

**Mark tabs not opened yet** (on, under **States and profiles**) puts a dot,
in the shared accent colour (Glassflow), after the name of each tab you have
not switched to since it opened, such as tabs opened in the background. Every
folder holding one, up to the top, shows a dot after its name too, folded or
not. A name that would hide the dot ends in an ellipsis instead of fading, and
the dot sits after the name with a gap, never on its last letter. A
tab's dot stays in the same place when you point at the tab (its name makes
room for the close button instead of pushing the dot). The dot goes once you
switch to the tab, in any window; a tab only previewed by its last view
(Peekflow) keeps it until it is opened. It comes back after a restart for tabs
still not opened.

## Switching tabs with the wheel

**Switch tabs with the wheel while holding** (Shift by default, or Alt, or Off;
under **Layout and scrolling → Scrolling**): hold the key and the wheel over the
sidebar's tabs steps to the next or previous tab, one tab a notch, folded tabs
skipped. Let go and the wheel scrolls as usual. Folders hold their order until
you let go. With Peekflow, an unloaded tab is shown by its last view instead of
loading (Peekflow's **Switch to unloaded tabs by their last view**); it loads
once you click, scroll or type on it. In the list it is the current tab
meanwhile, as a tab you switch to is: its folder scrolls to it, holds it in view
at the folder's edge and lights it on its line, and the tab still loaded under
the picture is an ordinary row until you go back to it. A tab with no last view
loads once you stop on it. Turn off Firefox's always-on switching
(`toolkit.tabbox.switchByScrolling`) to use only this. Ctrl is Zen's space
switching, so it is not offered.

## Folders as pages

A folder can be a page itself: Tab Router's YouTube folder is youtube.com, a
creator subfolder is that creator's page, a Nexus Mods game folder is that
game's page. Clicking the folder's **icon** switches to its page when you are not
on it; when you are already on it, the same click folds and unfolds the folder.
Clicking the folder's **name**, or anywhere else on its header, folds and unfolds
it. The page's own tab row is hidden and the header keeps
its usual look. Links you click inside the page open in their own tab in the
folder (Tab Router). If a form, script or redirect takes the page elsewhere,
the folder keeps its saved address. Click the icon to return there in the same
tab. Clicking the icon while already home folds the folder.

Closing a page tab -- with a shortcut, the tab menu or Close Other Tabs --
unloads it instead, as a Favorite does, so a folder is never emptied or lost
by accident; closing or deleting the folder itself still closes everything in
it. The exception is a folder that holds nothing else (no other tab, loaded
or not; only empty subfolders): it closes with its page, both when you close
the page you are on and when Close Other Tabs (or any close of several tabs at
once) takes everything else in it. Firefox keeps it among recently closed
groups to reopen.

Closing tabs one after another stays in the folder: when you close its last
tab, the folder's page is selected next rather than a tab elsewhere, and
closing the page then closes the folder and lands on its parent folder's page
the same way. A page that is also one of your Favorites (Essentials) stays a Favorite:
the folder opens its own tab for it. The page tab opens in the container the
folder's tabs use, subfolders included, so the site is signed in as it is in
them; a page tab left in a container none of the folder's tabs use is replaced
the next time you click the icon.

Tab Router gives the folders it files into their page: the site's front page,
a subdomain's, or the channel, game, author or section page the folder is for.
A folder named by one of your own rules has none. From a folder's menu, **Use
selected tab as folder page** sets any folder's page and **Clear folder page**
removes it; a cleared folder stays cleared. **Folders open their own page**
(on) turns the whole behaviour off. Application paths such as `#/inbox` and `#!/settings` identify distinct destinations. "Same page" ignores `#anchors`, tracking
parameters (`utm_*`, `fbclid`, `si`, …), `www.` and a trailing slash.

## Moving the window from under the tabs

With Zen's *draggable sidebar* setting on, Zen lets the empty space under the
tab list move the window, but that space disappears once the list fills the
sidebar. Folders that share the list (see below) leave one row of that space
free, and when the list still overflows, its own empty end moves the window
too, so it works however full the list is.
Tabs, folder headers, connector gutters and buttons are unaffected, and a
14px strip at the list's edge is left alone for the scrollbar.

## Library

Folder styling (headers, icons, rails and connectors) also applies to the
copies of each space's folders in Zen's Library, with the same settings.
Folder boxes stay sidebar-only, since each Library card scrolls on its own.
Copies never get the close control and are never saved, nested or filed:
they are pictures of the real folders. Tab Router and Tab Unloader ignore
them too.

## Scrolling what is under the pointer

Firefox keeps a burst of wheel scrolling aimed at wherever it started, until
you pause for about a second and a half. Moving from favourites onto the tabs
mid-scroll kept scrolling the old spot, and moving off the tabs kept scrolling
them. **Scroll what is under the pointer** (on by default) sends every wheel
to the sidebar section under the pointer instead. The space below the tab
list, down to the bottom buttons, scrolls the tab list. Hold a modifier key
and Zen's own wheel shortcuts (zoom, switching spaces) work as before.

## Rows shown per folder

In **Groupflow → Show settings for → Layout and scrolling → Scrolling**, enable
**Scroll inside folders** to see both row limits. **Visible rows in tab-only
folders** defaults to 5 and keeps your existing tab limit. **Visible rows in
folders with subfolders** defaults to **No limit** and includes mixed folders.
Each visible tab, split view and subfolder header counts as one row in the
top-level folder's scrolling area. **Folder box height** and the available sidebar height
can still make either folder shorter. While it scrolls:

- its header counts the rows out of view, like `↑4 ↓2`; clicking either half
  scrolls a page that way. A long folder name ends before the counts (and
  before the tab count shown on hover, which sits beside them), with its
  ellipsis and its dot, instead of running under them;
- the selected tab stays in view, held at the edge it would leave by, with a
  backing so the row beneath does not show through. A tab inside a subfolder is
  held for as long as any of that subfolder is in view. A split view is held
  whole, both halves together. Selecting a tab still scrolls the folder to it.

## Scrolling inside folders

Top-level folders stay on screen; their contents scroll inside them.
Scrolling anywhere over a top-level folder's contents (its tabs, subfolders
and connector lines, or the strip left of the line) slides them inside the
folder, up or down. With Firefox's switch-tabs-by-scrolling on, tabs and
subfolders (their headers and lines too) switch tabs instead, so rows sliding
under a still pointer never flip between switching and scrolling; the
folder's own connector and the strip left of it still scroll it. The folder's header, the other folders and the loose tabs
stay put. Scrolling over a top-level header or a loose tab scrolls the list,
which only moves when there is more than fits. Scrolling on past the end of a
folder's contents carries on into the list, so the wheel never stops dead.

The folders share the list's height: everything that is not a folder's
contents keeps its height, and the folders split what is left, smallest
first, so a folder that fits keeps its full height. Each folder is also capped
at **Folder box height** (`70vh` by default, any CSS length; `none` removes
that cap). With too little room left, each keeps at least three rows and the
list scrolls as usual. A selected tab is brought into view inside its folder.

Scrolling stops on whole rows, and each folder is trimmed so its bottom edge
also lands between rows. Both are measured from the rows themselves, so tab
margins or spacing added by other themes still give clean edges. Folders
refit after tabs open, close, move or change, folders toggle, or the window
resizes; a refit leaves the rows where you scrolled them. The connector line
moves with the contents in the same frame, so it never shows a gap.

While a folder's contents scroll, Groupflow shows what is out of view, each
part with its own setting (all on by default):

- **Dynamic connectors:** every connector line, each subfolder's included,
  carries its own light: brightest there, with a band of its own colour,
  and darkest at both ends of the line, fading smoothly over its whole
  length, so a one-row subfolder's line fades as fully as a long folder's.
  **Light spread** sets how far it stays bright before dimming: Tight, Medium
  (default), Wide or Full. By default (**Light
  follows: The selected tab**) a line holding the selected tab lights at its
  place in the folder: the first row at the top, the last at the bottom, so a
  lone tab or a lone subfolder sits at the top. Rows are counted rather than
  measured, so the light stays put while the list scrolls. A subfolder's line
  goes by its own tabs only: the selected tab, else its most recently used
  loaded tab, else its own top. So does a folder that fits without
  scrolling: each line answers to its own tabs, never to where it sits in
  the list, so one folder moving or resizing leaves the others' lights
  alone. Point at or scroll a scrolling folder's own connector (or the strip left of it), and its line shows where you are in it instead: how far
  it has scrolled. Point at its tabs or subfolders, or select a tab, and it
  goes back to the selected tab. Whatever you did or pointed at last wins,
  and leaving the sidebar keeps it. Rows scrolling under a still pointer do
  not count as pointing. The light glides between positions. **Where you
  are** shows where you are on every line all the time. Off gives static
  connectors with the line's own gradient (**Soft ends** or a fade). Colour,
  width, shape and pill ends stay as set.
- **Edge fade:** the folder's top or bottom edge fades while more tabs are
  hidden past it. The same setting fades the tab list's own top and bottom
  edges while it scrolls, so folders, subfolders and tabs fade as they leave
  the list even when no folder scrolls inside itself, and with **Scroll
  inside folders** off.
- **Tab count on hover:** hovering the right end of any folder or subfolder
  header, where the chip sits, shows how many tabs it holds, subfolders
  included. Its tooltip/menu reports loaded,
  total and playing counts. Selection-only changes reuse membership counts.
  Native Zen folders keep their own header controls, so their counts are in
  the tooltip only.

The folder's menu offers **Scroll folder up** and **Scroll folder down** for
each direction that can still scroll; each scrolls a page that way. Reduced
motion reaches the same final position without a custom glide.

Icon-only sidebars hide the count chip so it cannot overlap the folder's
collapse/close targets; expand the sidebar to see it.

A folder that fits has nothing to scroll, so its connector scrolls the list.
With Firefox's **switch tabs by scrolling** setting on
(`toolkit.tabbox.switchByScrolling`), the wheel over a tab selects the next or
previous tab, and its folder brings that tab into view; the connector scrolls
and never selects or loads a tab. Moving the pointer onto a tab makes the next scroll start
there; from then on it carries on tab to tab, however the rows move under a
still pointer, until you move the pointer onto another tab. **Scroll inside folders** turns all of
this off and removes the cap. Split-view groups and Zen's native folders are
not capped.

## Subfolder states

**Separate folder state styling** enables 3 profiles for nested group headers.
**Apply profiles to main folders too** applies them to top-level groups and native Zen folder
headers too, while retaining native folder controls and connectors:

- **Hovered:** header under the pointer, including an active folder. Takes priority over active. Hovering a tab or subfolder body does not highlight its ancestors.
- **Active:** contains the selected tab, including deeper subfolders, while its header is not hovered.
- **Inactive:** neither active nor hovered.

Each profile controls tint, background opacity, gradient direction, end mode,
end tint, spread, sheen, rim, rim fade direction and reach, glow and label
colour. Rim direction can follow the fill or fade independently toward
any side or diagonal; its mask leaves the fill and connectors unchanged.
Defaults retain the group's saved ATG colour or complete gradient. Without a
saved gradient, all 3 states start at 25% tint, fading left to right to transparent
at 50% of the header. Sheen, rim and glow start off. Folder colours do not
inherit Glassflow's darkening; selecting **Glassflow accent** enables that source.
Tint also adjusts saved gradients: 25% retains their original strength, 0% removes
the fill, and higher values strengthen it without changing its colours or shape.
Choose another **Gradient end** mode to replace the saved shape with the direction
and spread controls. Background opacity scales the fill and glass effects together.
Background opacity leaves text and icons unchanged. Shared collapsed dimming
still applies to inactive collapsed headers. Colour source, icon settings,
roundness and connector geometry remain shared.

**Icon shape → Match folder corners** applies the header's corner shape to icon
crops and scales the radius to the icon size. Existing Circle, Rounded square,
Squircle, Square and Auto choices remain available.

Optional effects reuse Glassflow's shared sheen, rim colours, glass intensity and
filter tokens, with fallbacks when Glassflow is absent. Top-level groups use the
same 25% starting tint. Main groups and native folders join the state profiles
only when **Apply profiles to main folders too** is enabled. Turning the subfolder switch off
uses the shared Header/States settings and restores native folder styling.
When replacing a saved ATG gradient, tint controls use its first valid colour stop;
an invalid colour falls back to the theme accent. Releases up to 1.70.0 moved
unchanged 1.44.0 state profiles to the current defaults once; that step was
retired in the 9 October 2026 audit ([docs/AUDIT-2026-10-09.md](../docs/AUDIT-2026-10-09.md)).

## Without Advanced Tab Groups

Groupflow supplies group persistence and controls when ATG is absent:

- Click the header or favicon to fold/expand. Icon changes use Sine's Groupflow
  settings, including Icon rules; left-click does not open a picker.
- Right-click a header for Firefox's group editor: rename, 9 native colours,
  new tab, close and ungroup. Ungroup moves direct items out while retaining subgroups.
- On header hover or keyboard focus, the X stays in the favicon's slot while the
  favicon and name slide one slot over. Icon-only sidebars keep the in-place swap.
  It uses the native close API, including beforeunload cancellation.
- Native drag handling supplies nesting and movement; header edges accept insertion.
- Saved ATG parents, icons and colours use the existing `tabGroupParents`,
  `tabGroupIcons` and `tabGroupColors` window values. Emoji, SVG icons, saved favicon
  colours and gradients are restored, including after Zen refreshes group colours.
  Native colour selections take precedence
  over previous ATG colours. Malformed maps are retained without overwriting them.
- Metadata remains while a group is open, saved or available in Firefox's
  closed-tab/group history. Restoring a closed parent retains its subgroups.
  Split groups and native pinned folders keep their native controls.

Right-click a live header to edit its saved CSS gradient or resample colours from
its current favicons. The gradient editor preserves existing multi-stop gradients;
its two-colour builder changes them only when explicitly applied. Native palette
choices remain available. Library copy menus resolve to the live original.

Conversion between groups and pinned folders is available for root containers
containing ordinary tabs. It preserves tabs, selection, label, colour, icon and
collapsed state. Nested, split and live-folder containers are excluded rather
than flattened. Groupflow icon rules override saved icons, followed by Tab Router
section icons and tab favicons.

**Label weight** now applies consistently with or without ATG. Choose **Regular**
for ATG's usual 400 weight; Semibold is 600 and Bold is 700. Existing settings are
retained.

When ATG is still loaded, it continues supplying these controls and persistence.
Groupflow loads after its scripts, disables ATG's force-open Arc behaviour and
updates its saved collapse states. Cleanup restores ATG's original method.

To switch: update Groupflow while ATG is still active so it records the existing
parents, disable ATG in Sine, then fully quit and reopen Zen.
Check the restored hierarchy and icons before uninstalling ATG. Restart after
uninstalling as well. ATG does not provide a complete live-unload path.

Groupflow enables native `browser.tabs.groups.enabled` when no user value exists;
an explicit user value is preserved. Checks: `node --test tools/lifecycle.test.mjs`
and `python tools/zen-routing-smoke.py --zen /path/to/zen`.

## What it styles

**Headers** — accent tint and gradient, roundness, optional sheen and rim
light. The accent uses the group's own colour by default. **Tab container
colour** uses the most common container across all member tabs, including nested
groups; ties use the first encountered tied container. It reads Firefox's container
colour and follows container-colour edits. Select **Accent source → Tab container
colour** to enable inheritance; **Group's own color** intentionally retains the saved
folder palette. Empty groups and a majority of
non-container tabs fall back to the group colour. Glassflow accent and Custom
apply one colour across groups. Saved ATG gradients apply only with **Group's own
color**, so they cannot override a selected container or custom accent.

**Label text** — alignment, weight, size, colour, italic, underline,
uppercase, and a favicon in place of the group icon.

**States** — active-group highlight, collapsed-group dim.

**Layout, Connector line and Marks on tabs** cover subgroup indent, row
inset and gap, and a whole connector system:
- accent guide lines with gradient, thickness, shape (including curves),
  caps, sheen, rim, glow and shadow;
- per-tab and per-subgroup membership marks with their own shading, glow,
  shadow, size and opacity.

Headers can shrink per depth level.

The mark shapes are Chevron, Brace, Dot, Dash, Curve, Half moon, Crescent,
Double chevron, Triangle, Diamond, Bar, Arrow, Wave, Lituus spiral, Coil and
Serpentine. There are also six softened shapes in Iconflow's style: Pill,
Squircle, Soft diamond, Soft chevron, Arc (an open ring) and Soft bracket. Before 1.57.0,
Lituus spiral, Coil and Serpentine drew nothing: the rule that draws marks
listed shapes by number and stopped at 13.

Native Zen folder headers are styled only with **Apply profiles to main folders too** enabled.
Their icons, controls and Folder Tree Connectors remain native. Split-view groups
are excluded throughout. In the narrow icon-only sidebar, group labels and nesting
insets are suppressed so icons, close buttons and header click targets stay inside
the sidebar. Expanded docked and compact sidebars retain the full folder layout.

## Favicons as group icons

`groupflow.uc.js` assigns each group the favicon of its dominant domain, as
`--zzgf-icon`. It counts the group's *direct* member tabs, so a subgroup
computes its own; a parent whose direct children are all subgroups borrows
from the first one, so it still gets an icon.

Icons use the member tab's cached favicon, including restored and unloaded tabs.
If unavailable, `page-icon:` reads Firefox's local favicon store for the dominant
host. Groups with no eligible web tabs show a native folder icon instead of an
empty backing plate. Icon rules and Tab Router's section pictures still take priority.

Favicon changes and new Tab Router pictures coalesce on the next task without
resetting a trailing timer. Startup readiness paints cached pictures. Standalone group lifecycle changes refresh during their
metadata update. Collapse/expand does not scan or serialize Groupflow metadata.
Icon removal and history clearing refresh immediately and cancel queued refreshes.

Turn off **Favicon as group icon** to stop favicon assignment; startup folding remains active.

### Pictures from Tab Router

Tab Router 1.35.0 also supplies display-only pictures for matching tabs,
pinned tabs, Essentials and Library copies. Native favicons and media indicators
remain unchanged. Managed group identities survive restart through Groupflow's
existing group metadata; renaming a group keeps its picture association.

Tab Router can hand a subgroup its own picture: a YouTube channel avatar, a
Nexus game thumbnail (or optional cover), a GitHub avatar. **Pictures from Tab Router** draws them;
off, those groups fall back to the favicon. **Icon shape** applies to every
icon: auto draws avatars round and everything else as a rounded square, or
pick circle, rounded square, squircle or square for all of them. **Icon
size** sets the slot.

### Naming an icon yourself

The dominant-domain rule is right for *Nexusmods* and useless below it: every
game on a mod site shares that site's favicon, so *Crimson Desert*,
*Dawnwalker* and *Stalker 2* all end up with the same picture. **Icon rules**
gives a group an icon of its own. One per line, or separated by semicolons:

```
crimson desert     = file:///C:/icons/crimson.png
youtube / mandalore = file:///C:/icons/mandalore.png
nexusmods          = nexusmods.com
```

The left side matches the subgroup on its own (`crimson desert`) or its full
path (`youtube / crimson desert`) — the path form is there for when the same
leaf name sits under two different parents. Case and spacing around the slash
do not matter. A rule beats the automatic favicon.

The right side is one of:

| You write | What is used | Network |
|---|---|---|
| `nexusmods.com` | that site's favicon, from Firefox's local store | none |
| `file:///C:/icons/x.png` | your own image | none |
| `data:image/png;base64,…` | an embedded image | none |
| `chrome://browser/skin/…` | a built-in browser icon | none |
| `https://example.com/x.png` | a remote image | **a real fetch** |

Prefer a local file for artwork the browser has no favicon for. Values
containing a quote, a bracket or a backslash are ignored rather than allowed to
break the stylesheet.

Zen **folders** (`<zen-folder>`) keep Zen's own icon, set from the folder's
right-click menu.

## How it overrides Advanced Tab Groups and Arc

The stylesheet for mod id `zz-groupflow` imports after `advanced-tab-groups`, `Arc-2.0` and
`zz-glassflow` in Sine's lexicographic order, so header styling wins by plain
source order -- no `!important` escalation. Their group-body chrome can
additionally be stripped with **Strip other mods' group chrome**, off by
default: turn it on only if their *body* styling visibly fights this mod's,
since their headers are overridden either way.

**Hide other mods' group lines** does the same for competing connector
systems, and is on by default, so you do not end up with two sets of nesting
guides.

## Matching Glassflow

Most values inherit automatically. Three do not, because they are genuinely
separate surfaces:

- **Header roundness** is its own value — set it to Glassflow's tab roundness
  by hand to match. An empty value is not supported; Sine injects it as an
  empty variable, which invalidates the rule.
- **Header tint** defaults to Glassflow's unselected-tab tint, not its
  selected one.
- **Gradient direction** fades left to right by default; choose *Match
  Glassflow* to follow Glassflow's direction live.

**Follow Glassflow's edge side** is off by default, and is the one to turn on
if you want group headers and tabs to light from the same side: with **Rim
light on headers** on, the header's rim fades from the side Glassflow's
unselected tabs draw their rim line on, over 60% of the header (Glassflow has
no fade reach of its own). A different side for groups is a fair choice, which
is why it is opt-in. Folder state profiles keep their own rim direction and
reach.

## Corner shape (Zen 1.22b squircles)

Zen 1.22b applies `corner-shape: superellipse(var(--zen-squircle-value))` to the
universal selector — 1.3 on most platforms, 2.3 on Windows — so group headers
are reshaped along with everything else, and a roundness tuned before 1.22b
reads squarer at the same number.

**Corner shape** defaults to *Shared shape from Glassflow*, Glassflow's own corner
shape; it and *Follow Zen* both honour Glassflow's **Turn squircles off
browser-wide** setting. Explicit shapes take precedence; *Round (classic)*
restores the pre-1.22b look. **Radius source** can take the header radius from
Zen's own `--border-radius-medium` rather than a pinned number, so headers
track Zen's design language through future restyles. **Radius compensation** set to *Auto* keeps the
squircle but scales the header roundness by Zen's own per-platform factor.

Set both to match Glassflow's, or headers and tabs will disagree — this is the
one place the two mods do not inherit from each other automatically, because
header roundness has always been its own value.

## Performance

Pointer movement and folder-gutter wheel events resolve against the workspace
under the pointer. This avoids geometry reads for inactive workspaces and
prevents their overlapping hidden boxes from claiming the gutter.

Nothing in Groupflow runs a blur of its own. Headers, lines and marks sit on
the sidebar, and their see-through fills show Zen's own blur (Glassflow >
Sidebar > Customise Zen's blur) behind the whole panel, so a folder costs no
extra compositor pass however many there are.

## License

MIT

## October 2026 update

Unchanged group metadata no longer serializes or writes session maps; renames coalesce, and closed-history pruning runs only for relevant transitions. Display-only pictures and routing locks persist independently of Router ownership. Selection changes reuse membership counts. Folder menus expose only eligible scroll actions, with reduced-motion support. New/unset configurations keep the last-used unloaded tab visible; existing false values remain unchanged because historical seeding did not record provenance.

### Nexus banners (1.73.0)

Tab Router 1.37.0 supplies optional Nexus hero backgrounds. Its settings select
Off / folders / tabs / both and 0–100% artwork opacity. Groupflow draws folder
artwork beneath the existing fill; Glassflow 3.72.0 does the same for tab states.
Manual folder icons suppress automatic folder artwork. Each group/tab resets
its artwork boundary so parent banners cannot propagate into unrelated children.

## Shared motion and corners

Glassflow supplies the motion profile and light transitions for existing header
paint, labels and close glyphs. New Groupflow installations use Shared Glassflow
shape; explicit saved choices retain their meaning. Header radius remains
independent. Follow Zen with Auto compensation uses Zen’s radius once.

Tab-icon shape clips the image itself, including native, Router, manual and Library
copy icons. It overrides Arc’s `overflow: visible !important` inside the existing
enabled geometry rule. Default / Match folder corners remains the default; icon
size, transparent pixels and sibling loading/media overlays remain independent.

## Zen 1.25b

Little Zen windows (one page in a small window, new in 1.25) have no folders,
so Groupflow does not start in them. Full windows are unchanged. Zen's link
keys for Glance, split view and Little Zen work inside folders as in Zen.

## Zen 1.24.1b

Zen 1.24.1b returns saved gradients (`tabGroupColors` gradient colours) as
window-sized layers a header cannot draw, so such groups showed one colour
fading out. Groupflow now lays Zen's colour stops across the header, first colour
on the left; older Zen output is used unchanged.

In Linux test runs, adding a tab from a nested folder or group to Essentials
(new in 1.24.1b), restarting, and **Remove from Essentials** left the folders,
nesting, counts and saved details unchanged, and the tab was not filed back into
its folder (`tools/zen1241-groupflow-smoke.py`, synthetic commands). Windows is
likely to behave the same, but physical input and Windows rendering were not tested.
