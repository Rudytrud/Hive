#!/usr/bin/env bash
# Deploys hive-vault to Solana DEVNET and runs one full flywheel cycle against the real Pump program.
# Devnet only: the runner refuses any other cluster. Uses free devnet SOL; no real funds.
#
# On your server (Ubuntu, x86_64), from the repo folder:
#   HIVE_DEVNET_RPC="https://devnet.helius-rpc.com/?api-key=YOUR_KEY" bash scripts/devnet/deploy.sh
#
# Safe to rerun: tools, wallet, program address and progress are reused.
set -euo pipefail

: "${HIVE_DEVNET_RPC:?Set HIVE_DEVNET_RPC to your devnet RPC URL first}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
TOOLS="$HOME/.hive-tools"
WALLET="$HOME/.config/solana/hive-devnet.json"
PROGRAM_KEY="$HOME/.config/solana/hive-vault-devnet-program.json"
mkdir -p "$TOOLS" "$(dirname "$WALLET")"
say() { printf '\n\033[1m== %s\033[0m\n' "$1"; }

say "1/6 Tools"
if ! command -v cargo >/dev/null 2>&1; then
  curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
fi
# shellcheck disable=SC1091
source "$HOME/.cargo/env"
if [ ! -x "$TOOLS/solana-release/bin/solana" ]; then
  curl -sL https://github.com/anza-xyz/agave/releases/download/v2.2.14/solana-release-x86_64-unknown-linux-gnu.tar.bz2 | tar xj -C "$TOOLS"
fi
if [ ! -x "$TOOLS/anchor" ]; then
  curl -sL -o "$TOOLS/anchor" https://github.com/solana-foundation/anchor/releases/download/v0.31.1/anchor-0.31.1-x86_64-unknown-linux-gnu
  chmod +x "$TOOLS/anchor"
fi
export PATH="$TOOLS:$TOOLS/solana-release/bin:$PATH"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "Node.js 20 or newer is needed. Install it, then rerun:"
  echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"
  exit 1
fi
command -v pnpm >/dev/null 2>&1 || npm install -g pnpm@10.28.0
solana --version
anchor --version
pnpm install --frozen-lockfile --silent

say "2/6 Devnet wallet"
[ -f "$WALLET" ] || solana-keygen new --no-bip39-passphrase --silent -o "$WALLET"
solana config set --url "$HIVE_DEVNET_RPC" --keypair "$WALLET" >/dev/null
if [ "$(solana genesis-hash)" != "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ]; then
  echo "That RPC URL is not Solana devnet. Stopping."
  exit 1
fi
ADDR="$(solana address)"
echo "Wallet: $ADDR"
need=4000000000
bal() { solana balance --lamports | awk '{print $1}'; }
if [ "$(bal)" -lt "$need" ]; then
  solana airdrop 2 >/dev/null 2>&1 || true
fi
while [ "$(bal)" -lt "$need" ]; do
  echo "Balance $(solana balance). Needs 4 SOL (devnet, free)."
  echo "  Open https://faucet.solana.com, pick Devnet, paste $ADDR, request 5 SOL."
  echo "  Waiting... (checks every 30 s, Ctrl+C to stop)"
  sleep 30
done
echo "Balance $(solana balance)"

say "3/6 Program address"
[ -f "$PROGRAM_KEY" ] || solana-keygen new --no-bip39-passphrase --silent -o "$PROGRAM_KEY"
PROGRAM_ID="$(solana address -k "$PROGRAM_KEY")"
echo "Program: $PROGRAM_ID"

say "4/6 Build"
# The program ID is compiled in. Set it for this build only, then put the file back.
cp programs/hive-vault/src/lib.rs /tmp/hive-vault-lib.rs.bak
trap 'cp /tmp/hive-vault-lib.rs.bak "$ROOT/programs/hive-vault/src/lib.rs"' EXIT
sed -i "s/declare_id!(\"[^\"]*\")/declare_id!(\"$PROGRAM_ID\")/" programs/hive-vault/src/lib.rs
anchor build --no-idl 2>&1 | grep -E "^error|Finished" || true
test -f target/deploy/hive_vault.so

say "5/6 Deploy to devnet"
solana program deploy target/deploy/hive_vault.so --program-id "$PROGRAM_KEY" --keypair "$WALLET" --url "$HIVE_DEVNET_RPC"

say "6/6 Full cycle against devnet Pump"
HIVE_PROGRAM_ID="$PROGRAM_ID" HIVE_WALLET="$WALLET" pnpm --filter @hive/keeper exec tsx scripts/devnet.ts 2>&1 | tee "$ROOT/scripts/devnet/last-run.log"
echo
echo "Log saved to scripts/devnet/last-run.log"
