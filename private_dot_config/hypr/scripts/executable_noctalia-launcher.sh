#!/usr/bin/env bash
# Toggle the Noctalia launcher, then warp the cursor onto it.
# ponytail: workaround for noctalia launcher losing keyboard focus with follow_mouse=1
# (noctalia-dev/noctalia#4360/#4777, still present in 5.4.1). Drop once fixed upstream.
# Prints "<x> <y>" center of the noctalia-panel layer (layer coords are already global).
panel_center() {
  hyprctl layers -j | /usr/bin/jq -r 'first(.[].levels[][] | select(.namespace == "noctalia-panel")
    | "\(.x + .w / 2 | floor) \(.y + .h / 2 | floor)")'
}
[ -n "$(panel_center)" ] && was_open=1
noctalia msg panel-toggle launcher >/dev/null || exit
[ -n "$was_open" ] && exit 0 # this toggle closed it
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 0.03
  pos=$(panel_center)
  [ -n "$pos" ] && break
done
[ -n "$pos" ] || exit 0
read -r x y <<<"$pos"
hyprctl dispatch "hl.dsp.cursor.move({ x = $x, y = $y })" >/dev/null
