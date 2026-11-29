// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20P {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @title VelumPay
/// @notice EIP-3009 style signed transfers for a token that only has EIP-2612 permit (USDC on
/// Elysium), so x402 "exact" payments work there. The payer approves this contract once (or passes a
/// permit with the first payment) and then signs one authorization per payment; anyone can submit it.
contract VelumPay {
    IERC20P public immutable token;
    bytes32 public immutable DOMAIN_SEPARATOR;

    bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 public constant CANCEL_AUTHORIZATION_TYPEHASH = keccak256("CancelAuthorization(address authorizer,bytes32 nonce)");
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    mapping(address => mapping(bytes32 => bool)) public authorizationState;

    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);
    event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce);
    event Paid(address indexed from, address indexed to, uint256 value, bytes32 indexed nonce);

    error Expired();
    error NotYetValid();
    error Used();
    error BadSignature();
    error TransferFailed();

    constructor(IERC20P token_) {
        token = token_;
        DOMAIN_SEPARATOR = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("VelumPay"), keccak256("1"), block.chainid, address(this)
        ));
    }

    function transferWithAuthorization(
        address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce,
        uint8 v, bytes32 r, bytes32 s
    ) public {
        if (block.timestamp <= validAfter) revert NotYetValid();
        if (block.timestamp >= validBefore) revert Expired();
        if (authorizationState[from][nonce]) revert Used();
        bytes32 h = keccak256(abi.encode(TRANSFER_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce));
        _check(from, h, v, r, s);
        authorizationState[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
        if (!token.transferFrom(from, to, value)) revert TransferFailed();
        emit Paid(from, to, value, nonce);
    }

    struct Permit { uint256 value; uint256 deadline; uint8 v; bytes32 r; bytes32 s; }
    struct Authorization {
        address from; address to; uint256 value; uint256 validAfter; uint256 validBefore; bytes32 nonce;
        uint8 v; bytes32 r; bytes32 s;
    }

    /// @notice First payment from a wallet: sets the allowance with an EIP-2612 permit, then pays.
    /// A permit that was already used (front-run) is ignored as long as the allowance is in place.
    function permitAndTransfer(Permit calldata p, Authorization calldata a) external {
        try token.permit(a.from, address(this), p.value, p.deadline, p.v, p.r, p.s) {} catch {}
        transferWithAuthorization(a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, a.v, a.r, a.s);
    }

    function cancelAuthorization(address authorizer, bytes32 nonce, uint8 v, bytes32 r, bytes32 s) external {
        if (authorizationState[authorizer][nonce]) revert Used();
        _check(authorizer, keccak256(abi.encode(CANCEL_AUTHORIZATION_TYPEHASH, authorizer, nonce)), v, r, s);
        authorizationState[authorizer][nonce] = true;
        emit AuthorizationCanceled(authorizer, nonce);
    }

    function _check(address signer, bytes32 structHash, uint8 v, bytes32 r, bytes32 s) internal view {
        if (uint256(s) > HALF_N) revert BadSignature();
        address got = ecrecover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash)), v, r, s);
        if (got == address(0) || got != signer) revert BadSignature();
    }
}
