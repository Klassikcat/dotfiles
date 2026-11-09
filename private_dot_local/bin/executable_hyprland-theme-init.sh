#!/bin/bash
# Sync apps to Noctalia's resolved theme mode. The schedule itself is Noctalia's
# ([theme] mode="auto" + [location]); this only runs at Noctalia start (hooks.started).
mode=$(timeout 5 noctalia msg theme-mode-get) || exit 0
[ -n "$mode" ] || exit 0
exec "$HOME/.local/bin/toggle-theme" "$mode" system
