#!/usr/bin/env bash
# Release artifact for devnet/mainnet deploys. Devnet (and mainnet once SIMD-0500 activates) only
# accepts sBPFv3 programs for new deploys and upgrades. Needs a current Agave toolchain (4.x):
#   sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
# The Agave 2.2 cargo-build-sbf `--arch v3` output is NOT accepted by current clusters.
# LiteSVM 0.6 (used by `cargo test`) cannot load v3, so tests keep using scripts/build-sbf.sh (v0).
set -euo pipefail
cd "$(dirname "$0")/.."
cargo-build-sbf --version
cargo-build-sbf --manifest-path programs/hive-vault/Cargo.toml --arch v3
readelf -h target/deploy/hive_vault.so | grep -q "Flags:.*0x3" && echo "sBPFv3 OK: target/deploy/hive_vault.so"
