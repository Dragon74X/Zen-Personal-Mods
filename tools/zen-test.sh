#!/bin/bash
# Full suite: source-level tests plus native Zen and upstream Sine update tests.
#   bash tools/zen-test.sh                    # every tools/*.test.mjs
#   bash tools/zen-test.sh tools/x.test.mjs   # named files
#   bash tools/zen-test.sh --install          # only fetch Zen and Sine
# Zen and Sine are fetched once into /opt (when writable) or ~/.cache/zen-mods.
# Linux x86_64 only. Native tests need the GTK libraries Zen links against and
# run on a virtual display when xvfb-run exists, else headless where a test
# supports it.
set -euo pipefail
ZEN_VERSION=1.25b
ZEN_SHA256=22190b923a53ef564d2372eb03855f327c73612b827dfa9f0a2f958611efaefd
SINE_REF=31ed34f7a5b724757cff8b59a511d10313191f8d   # the commit .github/workflows/sine-updater.yml tests

root=$(cd "$(dirname "$0")/.." && pwd)
dir=/opt
[ -x /opt/zen/zen ] || [ -w /opt ] || dir="${XDG_CACHE_HOME:-$HOME/.cache}/zen-mods"

if [ ! -x "$dir/zen/zen" ]; then
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 -o "$tmp/zen.tar.xz" \
    "https://github.com/zen-browser/desktop/releases/download/$ZEN_VERSION/zen.linux-x86_64.tar.xz"
  echo "$ZEN_SHA256  $tmp/zen.tar.xz" | sha256sum -c - >&2
  mkdir -p "$dir/zen"
  tar -xJf "$tmp/zen.tar.xz" -C "$dir/zen" --strip-components=1
  rm -rf "$tmp"
fi
[ -d "$dir/sine/.git" ] || git clone -q https://github.com/CosmoCreeper/Sine "$dir/sine"
git -C "$dir/sine" checkout -q "$SINE_REF"
[ "${1:-}" = --install ] && exit 0

export ZEN_BINARY="$dir/zen/zen" MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1
export SINE_MANAGER_SOURCE="$dir/sine/src/core/manager.sys.mjs"
cd "$root"
[ $# -eq 0 ] && set -- tools/*.test.mjs
if command -v xvfb-run >/dev/null; then exec xvfb-run -a node --test "$@"; fi
exec node --test "$@"
