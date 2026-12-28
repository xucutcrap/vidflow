#!/bin/sh
# Remotion 4 does not expose arbitrary Chromium launch flags.
exec "$VIDEO_FACTORY_CHROME" "$@" "--window-size=$VIDEO_FACTORY_WINDOW_SIZE"
