# Glassflow Library

Sine mod for Zen's Library (Zen 1.24b and later). It prepares the Library after startup, can float it as a panel, changes the recent-downloads list above the Library button, and styles the space cards in the Spaces view.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Requirements

- Zen Browser with Sine.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Works on its own; rim, sheen and the downloads box use Glassflow's colours and glass when Glassflow is installed.

## Settings pages

The "Show settings for" dropdown selects Library window, Recent downloads, Space cards, or Everything.

## Library window

- Get the Library ready after startup: Built, Code only, Off (Zen's).
- Float the Library (off).
- Where it floats: The tab bar's side, Left, Right, Centre.
- Space from the window's edges (`10px`), Corner radius (`14px`).
- Clicking outside closes it (on).

## Recent downloads

- Show recent downloads: When pointing at the Library button (Zen's), On click then the next click opens the Library, Never.
- How many: 1 to 8 (default 4); rows beyond the session downloads come from download history.
- Order: Newest at the bottom (Zen's), Newest at the top.
- Size: 0.8x, 0.9x, 1x, 1.15x, 1.3x.
- One box behind them (off): a single panel instead of one pill per download.
- Added history rows delegate context menus and file drag to Zen's native handlers.

## Space cards

- Card fill (`70%`), Space gradient opacity (`1`).
- Glass rim (on), Glass sheen (off), Card shadow (on).
- Corner radius (`14px`), Card width (`242px`), Space between cards (`24px`), Space name size (`13px`).
