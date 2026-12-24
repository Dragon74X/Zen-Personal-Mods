# Peekflow

Positions Zen's tab hover preview around the tab and shows the last view of unloaded tabs.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Features

- Turns on the tab hover preview and places it beside, above, below or diagonally from the tab.
- Shows a live picture of the page for loaded tabs.
- Takes one picture of a tab right before it unloads and shows it, with its age, in the hover preview of that unloaded tab. Pictures are kept in memory for the 40 most recently unloaded tabs.
- Lets Groupflow's hold-to-switch wheel step onto an unloaded tab by showing its last view in the page area instead of loading it. Click, scroll or type on the picture to load the tab; Escape goes back. A tab with no picture loads once the stepping rests on it.
- Optionally saves the pictures in the profile folder `zz-peekflow-views` so restored tabs show them. Pictures are saved only where Firefox would save its own page thumbnails, and are removed for closed tabs.

## Settings

- Preview tabs on hover (default on)
- Where it opens (default: Beside the tab; Right, Left, Above, Below, Above to the right, Above to the left, Below to the right, Below to the left)
- Gap from the tab (px) (default 6)
- Picture of the page (default on)
- Last view of unloaded tabs (default on; needs Picture of the page)
- Switch to unloaded tabs by their last view (default on)
- Keep last views after a restart (default off)

## Requirements

- Sine user-script loading.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Groupflow's hold-to-switch wheel for switching by last view.
