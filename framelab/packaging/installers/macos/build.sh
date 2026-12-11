#!/bin/bash
# Builds "FrameLab Setup.app" and its disk image from a setup kit.
#
#   build.sh --handoff DIR --node-archive FILE --output-dir DIR [--node-runtime FILE] [--sign IDENTITY]
#
#   --handoff        setup kit folder written by build-package.py
#   --node-archive   official Node.js macOS arm64 tar.gz, as pinned in node-runtime.json
#   --output-dir     folder for the disk image; its "stage" and "dmg" subfolders must not exist yet
#   --node-runtime   pinned runtime record to use instead of node-runtime.json
#   --sign           "Developer ID Application" identity in the keychain. Without it the app is signed
#                    ad hoc: it runs on this Mac, and Gatekeeper rejects it elsewhere.
#
# Prints the path of the disk image on standard output; progress goes to standard error.
# Needs Python 3.9 or newer and the Xcode command line tools. Notarize a signed disk image afterwards.
set -euo pipefail
exec 3>&1 1>&2

here=$(cd "$(dirname "$0")" && pwd)
handoff="" node_archive="" output_dir="" node_runtime="" identity=""
while [ $# -gt 0 ]; do
  case "$1" in
    --handoff) handoff=$2 ;;
    --node-archive) node_archive=$2 ;;
    --output-dir) output_dir=$2 ;;
    --node-runtime) node_runtime=$2 ;;
    --sign) identity=$2 ;;
    *) echo "Unknown option: $1"; exit 2 ;;
  esac
  shift 2
done
if [ -z "$handoff" ] || [ -z "$node_archive" ] || [ -z "$output_dir" ]; then
  echo "Usage: build.sh --handoff DIR --node-archive FILE --output-dir DIR [--node-runtime FILE] [--sign IDENTITY]"
  exit 2
fi

mkdir -p "$output_dir"
output_dir=$(cd "$output_dir" && pwd)
stage="$output_dir/stage"
app="$output_dir/dmg/FrameLab Setup.app"
if [ -e "$output_dir/dmg" ]; then
  echo "Choose a new output folder; $output_dir/dmg already exists."
  exit 1
fi

stage_args=(--platform macos-arm64 --handoff "$handoff" --node-archive "$node_archive" --output "$stage")
if [ -n "$node_runtime" ]; then
  stage_args+=(--node-runtime "$node_runtime")
fi
python3 "$here/../stage.py" "${stage_args[@]}" > "$output_dir/stage.json"
field() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$output_dir/stage.json" "$1"; }
version=$(field version)
node_version=$(field nodeVersion)

mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
mv "$stage/node" "$stage/setup" "$stage/build-info.json" "$app/Contents/Resources/"
rmdir "$stage"
sed "s/@NODE_VERSION@/$node_version/g" "$here/launch.sh" > "$app/Contents/Resources/launch.sh"
chmod 755 "$app/Contents/Resources/launch.sh"
sed "s/@VERSION@/$version/g" "$here/Info.plist" > "$app/Contents/Info.plist"
clang -arch arm64 -mmacosx-version-min=13.5 -O2 -Wall -Wextra -Werror \
  -o "$app/Contents/MacOS/FrameLab Setup" "$here/launcher.c"

# The app ships the Node.js executable exactly as the Node.js project released it and relies on
# that project's Developer ID signature with the hardened runtime. Stop if a release lacks it.
node="$app/Contents/Resources/node/bin/node"
codesign --verify --strict "$node"
signature=$(codesign --display --verbose=2 "$node" 2>&1)
echo "$signature"
for expected in 'Authority=Developer ID Application: ' 'flags=0x[0-9a-f]*(.*runtime' 'Timestamp='; do
  if ! grep -q "$expected" <<< "$signature"; then
    echo "The bundled Node.js executable is not signed for distribution (missing $expected)."
    exit 1
  fi
done
"$node" --version

if [ -n "$identity" ]; then
  codesign --force --timestamp --options runtime --sign "$identity" "$app"
else
  codesign --force --sign - "$app"
fi
codesign --verify --deep --strict --verbose=2 "$app"

dmg="$output_dir/FrameLab-Agent-$version-macos-arm64.dmg"
for attempt in 1 2 3; do
  if hdiutil create -volname "FrameLab Setup" -srcfolder "$output_dir/dmg" -fs HFS+ -format UDZO -ov "$dmg"; then
    break
  fi
  if [ "$attempt" = 3 ]; then
    echo "hdiutil could not create the disk image."
    exit 1
  fi
  echo "hdiutil failed (attempt $attempt); retrying in 10 seconds."
  sleep 10
done
if [ -n "$identity" ]; then
  codesign --force --timestamp --sign "$identity" "$dmg"
  codesign --verify --strict --verbose=2 "$dmg"
fi
echo "$dmg" >&3
