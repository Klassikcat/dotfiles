#!/bin/bash

# Wait for Hyprland IPC to be ready, then run theme update script

max_attempts=10
attempt=0

while [ $attempt -lt $max_attempts ]; do
    if hyprctl dispatch 'hl.dsp.dpms({ action = "on" })' 2>/dev/null; then
        # Hyprland is ready; theme follows Noctalia's own schedule, only restore brightness.
        $HOME/.local/bin/brightness-init.sh
        exit 0
    fi
    attempt=$((attempt + 1))
    sleep 0.5
done

# If we get here, Hyprland didn't respond in time
echo "Warning: Hyprland IPC didn't respond after ${max_attempts} attempts" >&2
exit 1
