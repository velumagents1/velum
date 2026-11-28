#!/usr/bin/env bash
# Deploys Veilnet to Elysium mainnet (99901) from ~/.velum-deployer.json and wires the address into site/veilnet.v1.js.
set -euo pipefail
export PATH=$HOME/.foundry/bin:$PATH
RPC=${RPC:-https://rpc-live.elysp.com}  # boxa proxy holds creation txs ("nonce reserved"), ronspad rejects CREATE
ROOT=$(cd "$(dirname "$0")/.." && pwd)
KEY=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.velum-deployer.json')))['private_key'])")
[ "$(cast chain-id --rpc-url "$RPC")" = 99901 ] || { echo "wrong chain"; exit 1; }
echo "deployer $(cast wallet address "$KEY") balance $(cast balance "$(cast wallet address "$KEY")" --rpc-url "$RPC" -e) HYPE"
cd "$ROOT/contracts"
OUT=$(forge create src/Murmur.sol:Murmur --rpc-url "$RPC" --private-key "$KEY" --broadcast --gas-limit 1500000 --json)
ADDR=$(echo "$OUT" | python3 -c "import json,sys;print(json.load(sys.stdin)['deployedTo'])")
mkdir -p deployments && echo "{\"chainId\":99901,\"Veilnet\":\"$ADDR\",\"tx\":$(echo "$OUT" | python3 -c "import json,sys;print(json.dumps(json.load(sys.stdin)['transactionHash']))")}" > deployments/99901.json
sed -i -E "s#veilnet: \"0x[0-9a-fA-F]{40}\"#veilnet: \"$ADDR\"#" "$ROOT/site/veilnet.v1.js"
echo "Veilnet $ADDR"
