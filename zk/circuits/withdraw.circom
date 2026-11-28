pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/bitify.circom";

// v402 note spend: proves knowledge of (nullifier, secret) whose commitment
// Poseidon(nullifier, secret) is a leaf under `root`, without revealing which.
template MerkleProof(levels) {
    signal input leaf;
    signal input pathElements[levels];
    signal input pathIndices[levels];
    signal output root;

    component h[levels];
    signal cur[levels + 1];
    signal l[levels];
    signal r[levels];
    cur[0] <== leaf;
    for (var i = 0; i < levels; i++) {
        pathIndices[i] * (1 - pathIndices[i]) === 0;
        l[i] <== cur[i] + pathIndices[i] * (pathElements[i] - cur[i]);
        r[i] <== pathElements[i] + pathIndices[i] * (cur[i] - pathElements[i]);
        h[i] = Poseidon(2);
        h[i].inputs[0] <== l[i];
        h[i].inputs[1] <== r[i];
        cur[i + 1] <== h[i].out;
    }
    root <== cur[levels];
}

template Withdraw(levels) {
    signal input root;
    signal input nullifierHash;
    signal input recipient;
    signal input relayer;
    signal input fee;
    signal input memo;

    signal input nullifier;
    signal input secret;
    signal input pathElements[levels];
    signal input pathIndices[levels];

    component nb = Num2Bits(248);
    nb.in <== nullifier;
    component sb = Num2Bits(248);
    sb.in <== secret;

    component cm = Poseidon(2);
    cm.inputs[0] <== nullifier;
    cm.inputs[1] <== secret;

    component nh = Poseidon(1);
    nh.inputs[0] <== nullifier;
    nh.out === nullifierHash;

    component tree = MerkleProof(levels);
    tree.leaf <== cm.out;
    for (var i = 0; i < levels; i++) {
        tree.pathElements[i] <== pathElements[i];
        tree.pathIndices[i] <== pathIndices[i];
    }
    tree.root === root;

    // bind the public spend parameters to the proof
    signal rSq <== recipient * recipient;
    signal relSq <== relayer * relayer;
    signal feeSq <== fee * fee;
    signal memoSq <== memo * memo;
}

component main {public [root, nullifierHash, recipient, relayer, fee, memo]} = Withdraw(20);
