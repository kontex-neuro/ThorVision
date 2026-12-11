#!/bin/sh
# Starts FrameLab Setup with the Node.js runtime shipped in this app.
#
# macOS may run a downloaded app from a temporary read-only location, and a coding agent keeps the
# path of the Node.js executable that registered FrameLab. So the runtime is first copied to a fixed
# folder in the user's home, and setup runs with that copy.
#
#   launch.sh                 open FrameLab Setup in the browser
#   launch.sh --print-node    prepare the runtime, print the path of its node executable, and exit
#
# build.sh fills in the Node.js version of the target folder when it assembles the app.
set -eu

resources=$(cd "$(dirname "$0")" && pwd)
target="$HOME/.thorvision/node/v@NODE_VERSION@-darwin-arm64"
print_node=no
if [ "${1:-}" = "--print-node" ]; then
  print_node=yes
fi

fail() {
  echo "FrameLab Setup could not start: $1" >&2
  if [ "$print_node" = no ]; then
    /usr/bin/osascript -e 'on run arguments' \
      -e 'display alert "FrameLab Setup could not start" message (item 1 of arguments) as critical' \
      -e 'end run' -- "$1" >/dev/null 2>&1 || true
  fi
  exit 1
}

# Copy the runtime unless the same executable is already there. A running FrameLab MCP server keeps
# using the files it opened, so replacing the folder does not disturb it.
if ! /usr/bin/cmp -s "$resources/node/bin/node" "$target/bin/node"; then
  staging="$target.$$"
  /bin/rm -rf "$staging"
  /bin/mkdir -p "$(dirname "$target")" || fail "The folder $(dirname "$target") could not be created."
  # --noqtn: the copy is a new local file, not the downloaded one.
  if ! /usr/bin/ditto --noqtn "$resources/node" "$staging"; then
    /bin/rm -rf "$staging"
    fail "The Node.js runtime could not be copied to $target."
  fi
  /bin/rm -rf "$target"
  /bin/mv "$staging" "$target" || fail "The Node.js runtime could not be moved to $target."
fi

if [ "$print_node" = yes ]; then
  printf '%s\n' "$target/bin/node"
  exit 0
fi

# An app opened from Finder gets a minimal PATH. Setup looks on PATH to mark the installed coding
# agents, so add the usual Homebrew locations.
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
exec "$target/bin/node" "$resources/setup/framelab-setup.mjs" "$@"
