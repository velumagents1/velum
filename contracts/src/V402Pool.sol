// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IPoseidon2 {
    function poseidon(uint256[2] calldata input) external pure returns (uint256);
}

interface IV402Verifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[6] calldata input
    ) external view returns (bool);
}

/// @title V402Pool
/// @notice Fixed-denomination shielded pool for v402 private x402 payments.
/// Agents deposit notes once, then each payment spends one note to a merchant
/// with a zero-knowledge proof, usually submitted by a relayer, so the payment
/// cannot be linked to the depositing wallet. `memo` binds a spend to a
/// merchant's payment request.
contract V402Pool {
    uint256 public constant FIELD = 21888242871839275222246405745257894186394575701042327255885658330852209125617;
    uint32 public constant LEVELS = 20;
    uint32 public constant ROOT_HISTORY = 64;

    IV402Verifier public immutable verifier;
    IPoseidon2 public immutable hasher;
    uint256 public immutable denomination;

    uint256[LEVELS] public filledSubtrees;
    uint256[LEVELS] public zeros;
    uint256[ROOT_HISTORY] public roots;
    uint32 public currentRootIndex;
    uint32 public nextIndex;

    uint256[] public commitments;
    mapping(uint256 => bool) public committed;
    mapping(uint256 => bool) public spent;

    event Deposit(uint256 indexed commitment, uint32 leafIndex, uint256 timestamp);
    event Withdrawal(address indexed recipient, uint256 indexed nullifierHash, address indexed relayer, uint256 fee, uint256 memo);

    error BadValue();
    error BadCommitment();
    error TreeFull();
    error UnknownRoot();
    error Spent();
    error BadFee();
    error BadProof();
    error FieldOverflow();
    error TransferFailed();

    constructor(IV402Verifier verifier_, IPoseidon2 hasher_, uint256 denomination_) {
        verifier = verifier_;
        hasher = hasher_;
        denomination = denomination_;
        uint256 z = 0;
        for (uint32 i = 0; i < LEVELS; i++) {
            zeros[i] = z;
            filledSubtrees[i] = z;
            z = hasher_.poseidon([z, z]);
        }
        roots[0] = z;
    }

    function deposit(uint256 commitment) external payable {
        if (msg.value != denomination) revert BadValue();
        if (commitment == 0 || commitment >= FIELD || committed[commitment]) revert BadCommitment();
        uint32 idx = nextIndex;
        if (idx >= uint32(1) << LEVELS) revert TreeFull();
        uint256 cur = commitment;
        uint32 i2 = idx;
        for (uint32 i = 0; i < LEVELS; i++) {
            if (i2 % 2 == 0) {
                filledSubtrees[i] = cur;
                cur = hasher.poseidon([cur, zeros[i]]);
            } else {
                cur = hasher.poseidon([filledSubtrees[i], cur]);
            }
            i2 /= 2;
        }
        uint32 ri = (currentRootIndex + 1) % ROOT_HISTORY;
        currentRootIndex = ri;
        roots[ri] = cur;
        nextIndex = idx + 1;
        committed[commitment] = true;
        commitments.push(commitment);
        emit Deposit(commitment, idx, block.timestamp);
    }

    function withdraw(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256 root,
        uint256 nullifierHash,
        address payable recipient,
        address payable relayer,
        uint256 fee,
        uint256 memo
    ) external {
        if (spent[nullifierHash]) revert Spent();
        if (!isKnownRoot(root)) revert UnknownRoot();
        if (fee > denomination) revert BadFee();
        if (nullifierHash >= FIELD || memo >= FIELD) revert FieldOverflow();
        uint256[6] memory input = [root, nullifierHash, uint256(uint160(address(recipient))), uint256(uint160(address(relayer))), fee, memo];
        if (!verifier.verifyProof(a, b, c, input)) revert BadProof();
        spent[nullifierHash] = true;
        (bool ok,) = recipient.call{value: denomination - fee}("");
        if (!ok) revert TransferFailed();
        if (fee > 0) {
            (ok,) = relayer.call{value: fee}("");
            if (!ok) revert TransferFailed();
        }
        emit Withdrawal(recipient, nullifierHash, relayer, fee, memo);
    }

    function isKnownRoot(uint256 root) public view returns (bool) {
        if (root == 0) return false;
        uint32 i = currentRootIndex;
        for (uint32 n = 0; n < ROOT_HISTORY; n++) {
            if (roots[i] == root) return true;
            i = i == 0 ? ROOT_HISTORY - 1 : i - 1;
        }
        return false;
    }

    function lastRoot() external view returns (uint256) {
        return roots[currentRootIndex];
    }

    function commitmentCount() external view returns (uint256) {
        return commitments.length;
    }

    function commitmentsRange(uint256 start, uint256 limit) external view returns (uint256[] memory out) {
        uint256 n = commitments.length;
        if (start >= n) return new uint256[](0);
        uint256 end = start + limit > n ? n : start + limit;
        out = new uint256[](end - start);
        for (uint256 i = start; i < end; i++) out[i - start] = commitments[i];
    }
}
