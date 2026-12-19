# Zen Personal Mods

Source-targeted Zen Browser modifications.

| Mod | Function |
|---|---|
| [Download Prompt](download-prompt/) | Handles duplicate download filenames |
| [Glassflow](glassflow/) | Shared UI token and surface styles |
| [Glassflow Library](glassflow-library/) | Floating Library, the recent-downloads list's count, order, size and box, and glass for the Library's space cards |
| [Groupflow](groupflow/) | Nested-group persistence, controls, icons and styling |
| [Iconflow](iconflow/) | Animated Circuit icon set, hover motion, Library button icons, new tab button options (replaces Better New Tab button) |
| [Tab Router](tab-router/) | Rule-based tab grouping |
| [Tab Unloader](tab-unloader/) | Time-based tab unloading |
| [Zen Turbo](zen-turbo/) | Preference packs with captured-value restoration |
| [Peekflow](peekflow/) | Places the tab hover preview around the tab, with last-view pictures of unloaded tabs |
| [Mediaflow](mediaflow/) | Live video preview above the music bar with Picture-in-Picture style controls, and music bar options (formerly Zenslop and Better Music Bar) |

## Runtime requirements

- Each mod contains a `.uc.js` script and requires Sine user-script loading.
- Each mod ships `sine-update-guard.sys.mjs`.

## Checks

```sh
npm ci
node tools/lint.mjs
node --test tools/*.test.mjs
```
