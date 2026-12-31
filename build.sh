#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Rust panic messages may embed local paths even in stripped binaries.
# Cargo's unit separator keeps paths containing spaces in one argument.
sep=$(printf '\037')
flags=${CARGO_ENCODED_RUSTFLAGS:-}
if [ -z "$flags" ] && [ -n "${RUSTFLAGS:-}" ]; then
    set -f
    for flag in $RUSTFLAGS; do
        flags="${flags:+$flags$sep}$flag"
    done
fi
flags="${flags:+$flags$sep}--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
export CARGO_ENCODED_RUSTFLAGS="$flags$sep--remap-path-prefix=$PWD=/dubl"
cargo build --locked --target wasm32-unknown-unknown --release
cp "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/dubl.wasm" web/dubl.wasm
