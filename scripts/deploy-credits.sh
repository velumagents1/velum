#!/usr/bin/env bash
# usage: scripts/deploy-credits.sh <treasury>
set -e
export PATH=$HOME/.foundry/bin:$PATH; cd "$(dirname "$0")/../contracts"; forge build -q
R=https://rpc-live.elysp.com; T=$1; cast to-checksum $T >/dev/null
KEY=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.velum-deployer.json')))['private_key'])"); A=$(cast wallet address $KEY); N=$(cast nonce $A --rpc-url $R)
BC=$(python3 -c "import json;print(json.load(open('out/VelumCredits.sol/VelumCredits.json'))['bytecode']['object'])")$(cast abi-encode "c(address)" $T | cut -c3-)
RAW=$(cast mktx --legacy --rpc-url $R --private-key $KEY --chain 99901 --nonce $N --gas-limit 800000 --gas-price 300000000 --create $BC)
for t in $(seq 1 20); do H=$(curl -s -m 90 $R -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_sendRawTransaction\",\"params\":[\"$RAW\"]}" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('result') or 'ERR '+json.dumps(d))"); case "$H" in ERR*) echo "$H" >&2; sleep 15;; *) break;; esac; done
echo "tx $H"; for i in $(seq 1 36); do S=$(cast receipt $H status --rpc-url $R 2>/dev/null) && break; sleep 5; done
echo "status $S addr $(cast receipt $H contractAddress --rpc-url $R)"
