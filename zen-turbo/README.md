# Zen Turbo

Preference packs, link and startup connection warmup, and workspace-switch animation suppression for Zen.

## Features

- Preference packs set Firefox preferences. Prior user values are captured and restored when a pack is turned off or the mod is removed.
  - Network preferences: 10 persistent connections per server, request pacing off, DNS expiration 3600 seconds, TLS token cache capacity 32768.
  - Link-hover preconnection: Turbo's own resting-pointer warmup, or Firefox's own via `network.predictor.enable-hover-on-ssl`.
  - Media memory cache: `media.memory_cache_max_size` set to 65536 KiB.
  - Request GPU rendering paths: `gfx.webrender.all`, read at startup.
- Link warmup opens a connection (DNS, TCP, TLS) to the site of a link after the pointer rests on it for 250 ms. Only https sites are warmed; no page is requested.
- Startup warmup connects once per browser session to up to 6 https sites, spaced 250 ms apart, 4000 ms after startup. Private windows are not warmed from normal tabs or history.
- Workspace animation suppression pauses tab-strip transitions and animations and hides sidebar videos during workspace motion, and restores them after 1500 ms at most.
- `ZenTurbo.status()`, `ZenTurbo.stats()`, `ZenTurbo.log()` and `ZenTurbo.warm(url)` are available in the Browser Console.

## Settings

- Network preferences (default on)
- Link-hover preconnection (default on)
- Which links (default Links you rest on; Same site only, Firefox's own)
- Media memory cache (default on)
- Suspend tab effects during workspace animations (default on)
- Request GPU rendering paths (default off)
- Warm likely sites once per browser session (default on)
- Which sites (default Open tabs; Most visited sites)
- Startup origin count (default 6, maximum 20)
- Startup delay (milliseconds) (default 4000)
- Count navigation matches (default off)
- Log activity (default off)

## Requirements

- Sine user-script loading.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
