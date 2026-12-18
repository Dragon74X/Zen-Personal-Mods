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

Each mod contains a `.uc.js` script and requires Sine user-script loading. Compatibility depends on current Zen, Firefox, and Sine internals; test after updates.

Use **Tools → Copy Zen Mods Report** for an immediate report of settings, versions, styles and counts, without page names, addresses or file paths. The same collector remains available through `tools/check.js` in the Browser Console (`Ctrl+Shift+J`); it requires Firefox chrome globals and does not run under Node. Tools also provides the single appearance snapshot and routing-rule commands.

Individual READMEs define settings, exclusions, and known limits.

The audits in [docs](docs/) are dated records of what was checked then. The
[September 18 audit](docs/AUDIT-2026-09-18.md) is historical: its findings were
fixed in [PR #70](https://github.com/Dragon74X/Zen-Personal-Mods/pull/70) and some options it names no longer exist. Current limits are in
the Zen 1.24.1b pass and the multi-window lag notes below.

[Icon engine comparison and native Morph motion](docs/CIRCUIT-MORPH.md): retained artwork/windup, restored native ownership and runtime checks.
[URL-bar hover audit](docs/AUDIT-2026-10-29-URLBAR.md): confirmed hit-target and binding fixes; workspace smoothness remains open.
[Zen 1.24.1b pass](docs/AUDIT-2026-11-09-ZEN1241.md): Library cards, Favorites hover, close X, Library button size, saved header gradients; Firefox 160 risks.
[Zen 1.27b pass](docs/AUDIT-2026-12-18-ZEN127.md): no breakage found on Linux; open risks are Windows visuals, Integrations tabs and split views in Essentials.
[Multi-window lag](docs/PERF-2026-11-10-MULTIWINDOW.md): what closed windows leave behind (Zen, not the mods), Zen Turbo switch restyle, Groupflow rail glides, Glassflow redraw timing, Mediaflow caption clock.
[Animated icon designs](resources/animated-icons/): 114 glyphs for every Zen and mod icon in 10 motion styles, with an eye test. Design resources only; no mod uses them yet.

## Regression checks

```sh
node --test tools/*.test.mjs
SINE_MANAGER_SOURCE=/path/to/Sine/src/core/manager.sys.mjs node --test tools/*.test.mjs
```

The second command also executes upstream Sine's update/install methods with mocked filesystem and network APIs. Tests target Sine commit `fb0bd4ca6af888f10648e126947f7d1f82228433`; browser API fakes do not verify live Zen compatibility.

The suite needs `python3`. These variables add the checks that need more than Node:

- `ZEN_BINARY`: a Zen executable for the native Circuit Morph, Groupflow folder, Iconflow hover and Library card runs (each needs Pillow; the Morph run also needs `ffmpeg`).
- `ZEN_MORPH_OUTPUT`, `ZEN_LIBRARY_CARDS_OUTPUT`: where the Morph and Library card runs write their evidence (by default, under the temporary directory).
- `ZEN_UPSTREAM_SOURCE`: a Zen source checkout with release tags, for the Library card source checks.
- `PWSH`: a PowerShell executable for the native blur transport tests (Windows uses `powershell.exe` without it).

Every native run, here and in the `tools/zen-*.py` commands below, drives Zen's chrome through Marionette, which needs `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` in the environment.

Each mod ships the same Sine update guard so it can install independently. The guard serializes updates, installs, and sibling dependencies while upstream uses one shared `temp` directory. Restart Zen after updating this guard: its replacement takes effect in the next browser session.

For an isolated runtime check with a disposable profile and Pillow installed:

```sh
python tools/zen-smoke.py --zen /path/to/zen --arc /path/to/Arc-2.0 --transparent /path/to/zen-themes/TransparentZen
```

This starts every mod's main script, Glassflow's edge input and Iconflow's parts (Circuit Morph has its own runner, `tools/zen-morph-smoke.py`), checks SVG content filtering, the modal dialog and native download actions, and verifies cleanup. It does not prove compositor backdrop blur, benchmark the GPU or contact an existing browser profile. Arc and Transparent Zen are optional. A flag runs one other check instead: `--actions` (native menus, search, settings and multiwindow startup), `--library-hover` (download history, backing and trusted pointer handoff), `--native-integration` (Zen 1.24 native ownership and accessibility), `--popup-accessibility` (native popup paint against Arc), `--sine-update SINE_SRC` (the updater, nested manifest paths and rollback), `--probe-loader` (the blur probe's loader through the Browser Console) or `--probe-fixture` (the blur probe's navigation challenge).

[October 23 implementation checklist](docs/IMPLEMENTATION-2026-10-23.md): requirements 1–25, measured operation counts, releases and remaining device checks.

For standalone group restoration and container routing:

```sh
python tools/zen-routing-smoke.py --zen /path/to/zen
```

This uses a local fixture server and a disposable profile across three launches.
Add `--atg /path/to/Advanced-Tab-Groups` to load ATG on launch 1 and test its removal
on launches 2 and 3. Script order follows Sine metadata. Checks cover three nesting
levels, parents without direct tabs, pinned folders, cached/custom icons, saved
colours/gradients, manual toggles, cancelled closes, ungrouping and undo-close state.
Routing checks cover immediate filing during slow iframe loads, title-event bursts,
and container repairs that retain subgroups even with grouped-tab skipping enabled.
It also exercises Zen domain rules across two workspaces/containers: new-tab
links with session storage, opener links, external URLs and redirects, reverse
routing, and a POST redirect.

## Sine update recovery

Sine discovers releases by `theme.json.updatedAt`, not by version number. Each
mod supplies its own release timestamp so updates do not depend on GitHub's
shared repository timestamp. Releases must advance both fields; see [AGENTS.md](AGENTS.md).
Sine skips disabled mods and mods with **Disable updates** selected, including
manual update checks. Updating the repository cannot override that local setting.
`tools/check.js` reports each installed mod's update flag, source, version and
timestamp alongside the version actually installed on disk.

Sine checks for updates only when Zen starts, or when **Check for updates** is
pressed. While any of these mods is installed, the guard also runs Sine's own
check every 3 hours, for every installed mod, when Sine's automatic updates are on.
Several store entries have no `updatedAt`, or change version without a new date,
so Sine never offers them; the guard treats a different store version as an update.

The shared guard also presents this repository's settings with native Firefox
switches and selects, inline help, and persistent defaults. Conditions are
applied after mounting and stay synchronized with preference changes. Glassflow
and Groupflow offer individual state pages; Iconflow groups buttons by function.
Opacity fields display percentages while retaining their existing storage format.
Restart Zen once after this update: cached background modules cannot be replaced
by reopening settings. See [settings verification](docs/settings-verification.md)
for scope, native checks, and limits.

The guard prevents overlapping install/update operations while loaded. When a download fails after Sine has removed the installed folder, it moves Sine's `tmp-<id>` backup back into place, so the mod keeps working and the next update retries. It cannot reconstruct a folder whose extraction failed partway, or files already missing from an earlier interrupted install. Restart after obtaining the updated guard. If a mod still has missing files, reinstall affected mods one at a time from their folder URLs, waiting for each install to finish. Install a working guard copy and restart before attempting another batch update. Do not move Sine's `temp` or extracted subfolders during a running install; those paths can be legitimate staging files.
