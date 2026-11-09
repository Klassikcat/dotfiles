#!/bin/bash
# 00:00 ~ sunrise: 30%, otherwise 100%. Sunrise comes from Noctalia's resolved mode
# (dark before noon = after midnight, before sunrise). 00:00 is brightness-midnight.timer.
mode=$(timeout 5 noctalia msg theme-mode-get)
if [ "$mode" = "dark" ] && [ "$(date +%-H)" -lt 12 ]; then
    exec "$HOME/.local/bin/brightness" 30
else
    exec "$HOME/.local/bin/brightness" 100
fi
