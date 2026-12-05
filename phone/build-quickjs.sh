#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
version=2026-06-04
work="$root/.android-tools/quickjs"
output="$root/android/app/build/generated/stormusic/jniLibs/arm64-v8a"
assets="$root/android/app/build/generated/stormusic/assets/licenses"
flags=()
if [ -n "${ANDROID_CC:-}" ]; then
  compiler=$ANDROID_CC
elif [[ ${PREFIX:-} == */com.termux/* ]] && [ "$(uname -m)" = aarch64 ]; then
  compiler=clang
  flags+=(-fno-termux-rpath)
else
  : "${ANDROID_NDK_HOME:?Configure ANDROID_NDK_HOME ou ANDROID_CC para compilar o QuickJS.}"
  compilers=("$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/aarch64-linux-android26-clang)
  compiler=${compilers[0]}
fi
mkdir -p "$work" "$output" "$assets"
archive="$work/quickjs-$version.tar.xz"
[ -s "$archive" ] || curl -fLSs --retry 3 "https://bellard.org/quickjs/quickjs-$version.tar.xz" -o "$archive"
echo "b376e839b322978313d929fd20663b11ba58b75df5a46c126dd19ea2fa70ad2a  $archive" | sha256sum --check --status
tar -xJf "$archive" -C "$work"
cd "$work/quickjs-$version"
make -j2 qjsc
./qjsc -s -c -m -o repl.c repl.js
"$compiler" "${flags[@]}" -O2 -fPIE -pie -Wl,-z,max-page-size=16384 -D_GNU_SOURCE "-DCONFIG_VERSION=\"$version\"" \
  qjs.c repl.c quickjs.c dtoa.c libregexp.c libunicode.c cutils.c quickjs-libc.c -lm -ldl -pthread -o "$output/libqs.so"
cp LICENSE "$assets/QuickJS.txt"
