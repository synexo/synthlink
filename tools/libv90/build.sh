#!/bin/sh
# DEVELOPMENT ONLY: fetch libv90modem at the pinned commit, build it, and build
# lvpeer against it. Output stays under tools/libv90/ (src/ and lvpeer are
# git-ignored). Moving REV is deliberate: rebuild and rerun tools/tests/lv-v90.js.
set -e
REV=bac3846274b556cc9a4249c56148fc6ebd262560
cd "$(dirname "$0")"
if [ ! -f src/.rev ] || [ "$(cat src/.rev)" != "$REV" ]; then
  rm -rf src && mkdir src
  if curl -fsSL "https://codeload.github.com/synexo/libv90modem/tar.gz/$REV" | tar -xz -C src --strip-components=1 2>/dev/null; then
    echo "$REV" > src/.rev
  else
    # Where the tarball is refused (some proxies): a plain clone of the default
    # branch, its commit read from .git, and a warning if it is not the pinned one.
    rm -rf src && git clone -q https://github.com/synexo/libv90modem src
    ref=$(sed -n 's/^ref: //p' src/.git/HEAD)
    got=$(cat "src/.git/$ref" 2>/dev/null || grep " $ref\$" src/.git/packed-refs | cut -d' ' -f1)
    echo "$got" > src/.rev
    [ "$got" = "$REV" ] || echo "warning: libv90modem is at $got, not the pinned $REV"
  fi
fi
(cd src && make -s lib >/dev/null)
cc -O2 -Wall -o lvpeer lvpeer.c -Isrc/include -Isrc -Isrc/v34 -Isrc/v90 -Isrc/v92 -Isrc/v42 -Isrc/v32 -Isrc/modem src/build/libv90modem.a -lm
echo "built tools/libv90/lvpeer at libv90modem $(cat src/.rev)"
