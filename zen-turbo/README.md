# Zen Turbo

Preference packs and speculative connection requests for Zen. Requires Sine script loading and `sine.allow-unsafe-js=true` for installation outside its store.

## Install

```
https://github.com/Dragon74X/Zen-Personal-Mods/tree/main/zen-turbo
```

Restart Zen after updating the bundled Sine update guard. Its replacement takes effect in the next browser session.

Shipped Turbo defaults are initialized on Firefox’s typed default preference branch before runtime startup. Explicit user values retain precedence; resetting an override reveals the shipped default. Existing user values are not cleared.

## Preference packs

| Pack | Default | Values requested |
|---|---|---|
| Network | on | 10 persistent connections per server; pacing disabled; DNS expiration 3600 seconds (for answers without their own lifetime); TLS token cache capacity 32768 |
| Link hover | on | Turbo's own resting-pointer warmup (below); with **Firefox's own** chosen instead, `network.predictor.enable-hover-on-ssl=true` |
| Media | on | `media.memory_cache_max_size=65536` (KiB) |
| Graphics | off | `gfx.webrender.all=true` (read at startup: restart after changing) |

A value is changed only if the preference exists and differs from the requested value. Existence does not establish that the installed browser still reads that preference. Settings already at the requested value need no write.

Before changing a preference, the mod captures its user value, or records that no user value existed. Each sync reads one restoration snapshot and writes it at most once, only if changed. Re-syncing skips previously captured preferences, preserving later manual edits. Disabling a pack restores captured values only while the current value still equals the pack's value. A captured preference no pack requests any more, such as a former speculative limit of 12 or session-store interval of 30000 ms, is restored the same way on the next sync. Failed restorations retain their snapshots for retry.

These values are configuration choices, not measured speed improvements. Increasing caches trades memory for potential reuse; speculative requests can consume network resources without a later navigation. Later manual edits retain precedence. Graphics overrides remain disabled by default.

## Connection requests

Favorites, Essentials, pinned tabs, and ordinary tabs use Zen/Firefox’s native hover warming and speculative connection path, including container handling. Turbo no longer installs duplicate tab-hover or bookmark-hover handlers or its own dwell timer. Existing retired hover preferences are left untouched but no longer add custom work.

Page-link hover: when the pointer rests on a link for `250` ms, Turbo asks Firefox for a connection to that link's site (DNS, TCP and TLS only). It listens to Firefox's own `OverLink` event (the status-bar link text) and does not wrap `XULBrowserWindow.setOverLink`. **Which links** (`zzturbo.hover-scope`): links you rest on (default), links to the same site as the page only, or Firefox's own hover preconnection (`network.predictor.enable-hover-on-ssl`: since Firefox 161 removed the learning predictor it is a plain connection as soon as you point at a link, with nothing kept; Turbo's way waits for the pointer to rest).

**Privacy.** Every warmup, hover or startup, is a connection only: no page is requested, so no cookies are sent or accepted, no referrer or address path is sent, and nothing is stored. Only encrypted (`https`) sites are warmed, so the site name travels only inside the TLS handshake and the DNS lookup your browser would make anyway when you click. A warmed site can see a connection open from your IP address; a link merely brushed past (under `250` ms) is not warmed.

Requests use Firefox's principal-taking API, which derives the destination network partition, including HSTS upgrades. Supplying incomplete origin attributes to the alternative API would bypass that derivation.

Each request carries the window's docShell as its callbacks, as Firefox's own address bar does. Without them Firefox refuses every speculative connection while any proxy filter is registered (`NS_ERROR_FAILURE`, so a DNS lookup cannot go around a proxy), and Firefox registers one by default: before 1.15.1 Turbo's warmups were refused this way and connected nothing. With them, Firefox first asks the proxy settings and skips the connection for a site that would go through a proxy.

Requests carry private-browsing origin attributes when triggered in a private window, so their connections stay in the private partition and close with it. Startup warmup never reads private windows' tabs or history. **Sites to warm** (`zzturbo.startup-warm-source`): the sites of your open tabs, most recently used first (default; restored and unloaded tabs included, the selected tab skipped), or your most visited sites from history. Either way it warms up to `6` `https` sites after `4000` ms, spaced `250` ms apart; the configurable count is capped at `20`. The budget is claimed once per browser process/session. Additional windows and reinjection do not repeat it. A browser restart resets it. Idle scheduling defers optional startup work while the selected tab is busy.

The per-origin/container request throttle is half `network.http.keep-alive.timeout`, with a fallback of `115` seconds for that preference. It does not inspect socket state. A failed API call is not recorded as a completed request.

Clearing browsing history clears this window's warmup counters, origin records, logs, and pending warmups. Already-issued speculative connections remain under Firefox's control.

## Workspace animation CSS

`zzturbo.smooth-workspace-switch` pauses tab-strip transitions and animations and hides its videos during workspace motion. Zen's blur behind the sidebar stays on. Effects resume when the marker clears or after 1500 ms; a stale marker cannot freeze them indefinitely. Actual frame-time impact requires profiling the installed theme, browser, and hardware.

Only the strips that move carry the mark: the space being left, the space becoming active and the visible Essentials. A trackpad swipe marks every strip, since it can drag either neighbour. Earlier versions marked the document root, which restyled every workspace's strip twice per switch. On Zen 1.24.1b under Linux/Xvfb with four spaces, that added about 30 ms of main-thread time per switch over stock Zen; marking only the moving strips brought it to about 8 ms and halved the style-thread time (synthetic switches; not a Windows, input or pixel measurement). The old cost grew with every space's strip; a click or shortcut now marks two strips however many spaces there are.

## Diagnostics and limits

```js
ZenTurbo.status()
ZenTurbo.stats()
ZenTurbo.log()
ZenTurbo.warm("https://example.com")
```

`stats().warmed` counts speculative API calls that returned without throwing. `hits` and `cold` count navigation matches and non-matches against recent origin/container requests. `hitRate` is the percentage of observed navigations matching those records within `windowMs`.

**These counters do not measure socket reuse, successful handshakes, bytes saved, or load-time savings.** Repeated navigations can match one request. Measurement defaults to off. Only explicit measurement installs the diagnostic navigation listener and collects counters; disabling it removes that listener and releases measurement data. Debug logs require their separate explicit setting. The functional recent-warm cache remains independent. Counters belong to the current window/script instance.

Turbo adds one bounded history warmup per session and configurable preference overrides. Zen/Firefox already provides tab and page-link warming. The [controlled workload comparison](../docs/FIXES-2026-10-30-COMPLETION-AUDIT.md) reports local HTTP/1.1 and media-seek results. They do not establish a universal speed advantage or justify changing saved choices; the packs remain optional configuration choices. Disabling a pack or removing the mod restores captured values still owned by Turbo. Closing a window or rebuilding enabled scripts keeps feature overrides active. Restart once after upgrading to the new shared lifecycle guard.

`status().managedPrefs` lists captured preference names. `unknownPrefs` lists missing preference names; neither field proves a performance benefit. `warmupRequests` counts accepted API calls, and `recentOriginContexts` counts retained origin/container records, capped at `200`.

Run `node --test tools/lifecycle.test.mjs` from the repository root for mocked lifecycle and preference checks. Runtime compatibility and performance require testing in Zen.

## License

MIT
