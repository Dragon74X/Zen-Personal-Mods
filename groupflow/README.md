# Groupflow

Styling, folding, ordering and scrolling for tab groups, folders and subfolders in Zen Browser.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Requirements

- Zen Browser with Sine.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Optional: Glassflow (its roundness, accent, sheen, rim and glass tokens are read when present), Advanced Tab Groups, Tab Router.

## Features

- Folder and subfolder headers tinted with the group's own colour, a Glassflow accent, a custom colour or the most common tab container colour.
- Gradient, sheen, rim light and glow on headers, with separate Active, Inactive and Hovered profiles for subfolders.
- Favicon, Tab Router picture or a rule-based icon in each header, with plate, size and shape options.
- Header label weight, size, colour, italic, underline, uppercase and alignment.
- At startup, top-level groups open and nested groups fold; nested group hierarchy is saved in `groupflowGroups`.
- Collapsed folders keep the selected, loaded and last-used tabs visible, up to a limit.
- Idle footer for older unloaded tabs, with a tab menu tick Keep visible, a Move to folder or idle submenu (Send to idle tabs, Move to new subfolder, Move to folder), and folder menu entries Folder page, New subfolder and a Look submenu (clicking the Look row itself opens Edit gradient).
- Optional keyboard shortcut that sends the current tab to idle tabs (empty by default).
- Folder ordering, link tabs under their source tab, folder pages, unseen-tab dot, tab count on hover.
- Scrolling: pointer-based sidebar scrolling, scrolling inside folders, wheel tab switching with a modifier key, edge fade.
- Connector lines, marks and flow fills on folder membership.
- Hiding or stripping of chrome from Advanced Tab Groups, Arc and Zen Folder Tree Connectors.

## Settings

Show settings for: Headers and labels, States and profiles, Layout and scrolling, Connector lines and marks, Corners and other mods, Everything.

General
- Turn on group styling
- Accent source (Group's own color, Glassflow accent, Custom color, Tab container colour)
- Custom accent

Header
- Header tint, Gradient direction, Gradient spread, Gradient end tint, Header roundness
- Sheen on headers, Rim light on headers, Rim fade reach, Rim highlight thickness, Rim ring thickness, Follow Glassflow's edge side
- Hide Advanced Tab Groups' icon chip, Hide native color decorations on the label, ATG close button on the left

Label text
- Favicon as group icon, Icon rules, Icon size, Icon backing plate (None, Light, Dark, Auto)
- Pictures from Tab Router, Icon shape, Tab icon shape, Label alignment, Label weight, Label size, Label colour, Italic labels, Underlined labels, Uppercase labels

States
- Highlight the active group, Active group tint
- Keep each folder's last-used tab when collapsed, Most tabs a collapsed folder keeps showing
- Mark tabs not opened yet
- Idle tabs, Idle after, Recent unloaded tabs to keep, Folders open their own page, Dim collapsed groups, Collapsed opacity

Folder and subfolder states
- Separate folder state styling, Apply profiles to main folders too, Show folder state
- Per profile (Active, Inactive, Hovered): Tint strength, Background opacity, Gradient direction, Gradient end, End tint, Gradient spread, Glass sheen, Glass rim, Rim fade direction, Rim fade reach, Outer glow, Label colour

Layout
- Subgroup indent, Automatic row inset, Row inset, Row gap, Smaller headers per depth, Label size per depth

Tab order
- Order inside folders (Open tabs first, Tabs you pick go to the top, Recently used first, By site, By title, As you arrange them)
- Keep link tabs under the tab they came from

Scrolling
- Scroll what is under the pointer, Scroll inside folders
- Switch tabs with the wheel while holding (Shift, Alt, Off)
- Visible rows in tab-only folders, Visible rows in folders with subfolders, Folder box height
- Dynamic connectors, Light follows, Light spread, Fade the edge where tabs are hidden, Tab count on hover

Connector line
- Membership style (None, Line, Line + marks, Fill, Fill + Line, Flowing)
- Match the tab gradient, Seamless junction, Junction tint, Junction blend distance, Flow end tint, Flow tail
- Line thickness, Line gradient, Line strength, Fade length, Line shape, Curve weight, Curve amplitude, Continuous through subgroups, Line cap
- Sheen on the line, Rim light on the line, Glow around the line, Glow radius, Drop shadow under the line, Line opacity

Marks on tabs
- Marks on tabs, Marks on subgroups, Mark shading
- Sheen on marks, Glow around marks, Mark glow radius, Drop shadow under marks, Mark opacity, Mark size, Mark scale

Corner shape
- Corner shape, Custom superellipse value, Radius source, Radius compensation, Custom radius multiplier

Overrides
- Hide other mods' group lines, Strip other mods' group chrome
