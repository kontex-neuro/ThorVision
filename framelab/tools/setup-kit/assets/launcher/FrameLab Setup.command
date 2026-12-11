#!/bin/sh
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
export PATH
if ! command -v node >/dev/null 2>&1; then
  echo "FrameLab Setup requires Node.js 22 or newer with npm. Install Node.js, then open this file again."
  [ ! -t 0 ] || read -r answer
  exit 1
fi
if ! node "$(dirname "$0")/framelab-setup.mjs"; then
  [ ! -t 0 ] || read -r answer
  exit 1
fi
