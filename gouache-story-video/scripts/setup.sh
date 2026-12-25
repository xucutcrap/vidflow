#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
envdir="${GOUACHE_ENV:-$HOME/.local/share/gouache-story-video/venv}"
test -x "$envdir/bin/python" || uv venv --python 3.12 "$envdir"
uv pip install --python "$envdir/bin/python" -r "$here/requirements.txt"
