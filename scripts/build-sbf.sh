#!/usr/bin/env bash
# Builds the on-chain program and the LiteSVM test mocks (.so files) that
# `cargo test -p hive-vault` loads. Needs cargo-build-sbf (Agave/Solana CLI).
set -euo pipefail
cd "$(dirname "$0")/.."
cargo-build-sbf --manifest-path programs/hive-vault/Cargo.toml
for m in tests/programs/*/Cargo.toml; do
  cargo-build-sbf --manifest-path "$m"
done
