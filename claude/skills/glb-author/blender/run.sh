#!/bin/sh
# Build props in headless Blender, then render each GLB they write with preview.py.
#   bash run.sh /abs/crate.blend.py [/abs/barrel.blend.py ...]          build + preview
#   bash run.sh --preview /abs/model.glb /abs/out.png [preview options]  preview only (see preview.py)
# Env: PREVIEW=0 skips the preview, GOLDEN=1 uses the golden-hour look, REF=/abs/img.png adds a reference tile,
#      GLB_DEBUG=1 prints where a master piece crosses itself,
#      BLENDER overrides the command (default: blender on PATH, else the flatpak).
# Previews go to <glb dir>/look/<name>-blender.png. Build scripts `import lib` (this folder is put on sys.path).
# The flatpak cannot see /tmp and does not start in your working directory: paths are made absolute here,
# and must not be under /tmp.
D=$(cd "$(dirname "$0")" && pwd)
if [ -z "$BLENDER" ]; then
  if command -v blender >/dev/null 2>&1; then BLENDER=blender; else BLENDER="flatpak run --env=GLB_DEBUG=${GLB_DEBUG:-} org.blender.Blender"; fi
fi
run() { $BLENDER -b --factory-startup --python-expr "import sys; sys.path.insert(0, '$D')" "$@"; }
abs() { case "$1" in /*) echo "$1" ;; *) echo "$(pwd)/$1" ;; esac; }
under_tmp() { case "$1" in /tmp/*) echo "run.sh: $1 is under /tmp, which the Blender flatpak cannot see; use a path under \$HOME" >&2; return 0 ;; esac; return 1; }

if [ "$1" = "--preview" ]; then
  shift; g=$(abs "$1"); o=$(abs "$2"); shift 2
  case "$BLENDER" in flatpak*) under_tmp "$g" && exit 2; under_tmp "$o" && exit 2 ;; esac
  run -P "$D/preview.py" -- "$g" "$o" "$@" 2>&1 | grep -E "^\[preview\]|Traceback|Error" | grep -v HIPEW
  exit 0
fi

status=0
for s in "$@"; do
  s=$(abs "$s")
  case "$BLENDER" in flatpak*) under_tmp "$s" && { status=2; continue; } ;; esac
  log=$(run -P "$s" 2>&1)
  echo "$log" | grep -E "^\[|Traceback|Error|^  File|line [0-9]+" | grep -v HIPEW
  echo "$log" | grep -q "Traceback\|^\[lib\] .*is not its rest pose\|^\[lib\] master topology errors" && { status=1; continue; }
  [ "${PREVIEW:-1}" = 1 ] || continue
  for g in $(echo "$log" | sed -n 's/^\[lib\] wrote \(.*\.glb\):.*/\1/p'); do
    mkdir -p "$(dirname "$g")/look"
    run -P "$D/preview.py" -- "$g" "$(dirname "$g")/look/$(basename "$g" .glb)-blender.png" ${GOLDEN:+--golden} ${REF:+--ref="$REF"} 2>&1 | grep -E "^\[preview\]|Traceback|Error" | grep -v HIPEW
  done
done
exit $status
