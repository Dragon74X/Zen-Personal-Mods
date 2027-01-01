# Glassflow

Glass theming for the Zen Browser chrome, installed through Sine. One shared colour and glass pipeline drives tabs, the tab strip, the sidebar, overlays, window buttons, corner shape and fonts.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Requirements

- Zen Browser with Sine.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Scripts: `glassflow.uc.js` (preference variables at startup) and `glassflow-edges.uc.js` (rim pointer direction).

## Settings search

A search box above the installed mods on the settings page searches the settings of every enabled mod, including rows hidden by a page filter or by Show advanced settings. Clicking a result opens that mod's settings at the row. The box is part of Glassflow and is absent while Glassflow is off.

## Settings pages

The "Show settings for" dropdown selects one page: Colour and glass, Tabs, Sidebar, Overlays, dialogs and status, Blur and transparency, Window buttons, Corners, fonts and motion, Other mods, Troubleshooting, or Everything. Hidden settings keep their values.

## Colour and glass
- Colour source: Container colour, Workspace colour, Custom colour, Folder / group colour.
- Fallback colour: Workspace colour, Custom colour, Neutral grey.
- Custom colour (`#7c8cf8`), Darkness (`25%`), Second gradient colour (`#1b1b2b`).
- Glass intensity, Sheen strength, Sheen direction.

## Tabs
- Four states: Selected, Unselected, Hovered, Unloaded. Each has Style toggle, Tint strength, Background opacity, Gradient direction, Gradient end, End tint, Gradient spread, Glass sheen, Glass rim, Outer glow.
- Default tint strength: 42% / 12% / 24% / 7%. Unloaded opacity default 0.62.
- Gradient end: Fade to transparent, Fade to a weaker tint, Fade to the second colour, Flat.
- Unloaded options: Greyscale favicon, Dim unloaded Essentials, Dim unloaded pinned tabs, each with a dim level.
- Detailed rim control adds per-state rim top highlight, ring, colour, highlight edge and thickness, ring thickness.
- Tabs, shared: Tab roundness (`10px`), Texture (None, Diagonal hatch, Dots, Horizontal lines, Fine mesh), Accent bar on the selected tab, Keep the favicon while a page loads, Hide Arc's container glow, Close button on the left, Hide the pinned-tabs separator, Essentials favicon grows on hover (Off, 1.15x, 1.3x, 1.5x).
- Tab styling also applies to tab copies in Zen's Library Spaces view.

- Tab strip: Gradient behind the whole strip (off), Strip strength (`16%`), Strip direction.

## Sidebar
- Hide back and forward.
- Enable sidebar styling (off): Sidebar tint, Fill strength, gradient direction, glass sheen, glass rim.
- Floating panel (compact mode): Panel colour (Neutral, Workspace colour, Custom colour), Panel border (None, Thin line, Glass rim) with colour and width, gradient direction / end / end tint / spread, glass sheen, Panel shadow, Panel accent tint, Panel corner radius, Panel opacity (`70%`), Workspace gradient through the panel.
- Workspaces: Style the workspace switcher, Background (None, Glass capsule), Pointed at (Stays still, Grows, Dock), Other workspaces (Grey and faded, Faded colour, Full colour), Current workspace (As Zen marks it, Glass plate, Dot beneath, Glow), Steady dots.

## Zen's blur
- Zen sidebar blur and Zen URL bar blur switches (`zen.theme.acrylic-sidebar`, `zen.theme.acrylic-urlbar`).
- Customise Zen's blur (off): Blur radius (`42px`), Brightness (`0.25`), Saturation (`1.1`), Contrast (`1`).
- Darken the sidebar's edges (Off, Soft, Medium, Strong).
- Extra blur for see-through pages (compatibility).
- Blur the page when the sidebar shows, Also when not in compact mode, Page blur radius, Page saturation while blurred, Blur fade duration.

## Overlays
- Glass behind overlays, Overlay fill (`55%`), Overlay blur (`8px`).
- Per-surface mode (Off, Zen's blur, Zen's blur darkened like the sidebar): Download stack and pop-out, Toasts, Glance's side buttons, Behind the library media preview, Music player, Boosts Zap toolbar, Download question.
- Menu and panel fill (Windows 11), Music player fill.
- Glass status pill with Status pill glass mode.
- Theme-coloured dialogs.

## Window buttons
- Enable macOS-style traffic lights (off); Position (Right end, Left end); Show colour at rest.
- Close, minimise and maximise colours; Diameter (`13px`); Gap between buttons (`8px`).
- Resting and hover width and height multipliers, Vertical oval on hover, Show glyphs on hover, Glyph size, Button opacity, glass sheen, glass rim.
- When the window is not focused (Keep my colours slightly muted, unchanged, Neutral grey); On hover (Keep my colour, Deepen my colour, Use the hover colours); Hover intensity and per-button hover colours.
- Tidy system buttons.

## Corner shape
- Turn squircles off browser-wide.
- Corner shape: Follow Zen, Round (classic), Squircle, Custom superellipse, Square, Bevel, Notch, Scoop; Custom superellipse value.
- Radius source (My value, Follow Zen's own corner radius); Radius compensation (Off, Auto, Custom) with Custom radius multiplier.
- Per-surface corner shape for tabs, Essentials, window buttons, sidebar.
- Let the window shape the page's corners.

## Interface font and size
- Set the interface font (off): Font preset list (system, Atkinson Hyperlegible variants, Lexend, OpenDyslexic, Andika, Luciole and others), Custom font family, letter spacing, word spacing, line height.
- Set interface font sizes (off): tab bar, workspace title, find bar, workspace icons, folder labels, URL bar, menu text.

## Animation
- Instant UI animations.
- Animate tab and folder states, Motion feel (Crisp, Soft, Spring, Bounce, Rebound), Light transition (Horizon rim, Dawn sweep, Orbital glint, Atmospheric veil).
- Outline what Glassflow touches (troubleshooting), Experimental pointer-following light, Calculated glass edges, Edge surface (Rounded glass, Raised, Recessed, Ridge, Groove), Edge depth.

## Tools menu

- Tools menu, Appearance submenu: Save, Restore saved and Copy the settings of Glassflow, Groupflow and Iconflow.
- Paste applies a copied one. Reset to defaults sets the three mods back to their defaults. Undo last paste or reset brings the previous settings back.
- Tab and folder menus: related Zen rows are grouped into submenus. A row with a line before its arrow also runs its first command when clicked (switch: Group Zen's tab and folder menu rows).
- Submenu hover delay (200 ms by default) applies to every Zen menu. Windows setting restores Zen's own timing, as does turning Glassflow off.
- Copy Zen Mods Report.

## Other mods

Toggles that switch off overlapping settings of other mods while the matching Glassflow part is on: Arc 2.0, Arc 2.0 blur and transparency, Arc 2.0 workspace icons, Zen's unloaded-tab fade, SuperPins, Sidebar Expand on Hover, Transparent Zen.

