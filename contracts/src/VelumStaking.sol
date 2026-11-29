// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title VelumStaking
/// @notice Stake $VELUM. Active stake makes a wallet a Guardian for Velum Tasks disputes
/// (above the Tasks threshold) and is the base for future Velum AI compute limits.
/// Unstaking has a 24 hour cooldown; a pending withdrawal stops counting immediately.
contract VelumStaking {
    struct Account {
        uint128 staked;
        uint128 pending;
        uint64 unlockAt;
        uint64 lastIncrease;
    }

    uint256 public constant COOLDOWN = 24 hours;
    IERC20Min public immutable token;
    uint256 public totalStaked;
    mapping(address => Account) public accounts;
    uint256 private _lock = 1;

    event Staked(address indexed who, uint256 amount);
    event WithdrawRequested(address indexed who, uint256 amount, uint256 unlockAt);
    event WithdrawCancelled(address indexed who, uint256 amount);
    event Withdrawn(address indexed who, uint256 amount);

    error ZeroAmount();
    error Insufficient();
    error NothingPending();
    error Cooldown();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(IERC20Min token_) {
        token = token_;
    }

    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Account storage a = accounts[msg.sender];
        a.staked += uint128(amount);
        a.lastIncrease = uint64(block.timestamp);
        totalStaked += amount;
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        emit Staked(msg.sender, amount);
    }

    function requestWithdraw(uint256 amount) external {
        Account storage a = accounts[msg.sender];
        if (amount == 0) revert ZeroAmount();
        if (amount > a.staked) revert Insufficient();
        a.staked -= uint128(amount);
        a.pending += uint128(amount);
        a.unlockAt = uint64(block.timestamp + COOLDOWN);
        totalStaked -= amount;
        emit WithdrawRequested(msg.sender, amount, a.unlockAt);
    }

    function cancelWithdraw() external {
        Account storage a = accounts[msg.sender];
        uint256 p = a.pending;
        if (p == 0) revert NothingPending();
        a.pending = 0;
        a.unlockAt = 0;
        a.staked += uint128(p);
        a.lastIncrease = uint64(block.timestamp);
        totalStaked += p;
        emit WithdrawCancelled(msg.sender, p);
    }

    function withdraw() external nonReentrant {
        Account storage a = accounts[msg.sender];
        uint256 p = a.pending;
        if (p == 0) revert NothingPending();
        if (block.timestamp < a.unlockAt) revert Cooldown();
        a.pending = 0;
        a.unlockAt = 0;
        if (!token.transfer(msg.sender, p)) revert TransferFailed();
        emit Withdrawn(msg.sender, p);
    }

    function activeStake(address who) external view returns (uint256) {
        return accounts[who].staked;
    }

    function lastIncrease(address who) external view returns (uint256) {
        return accounts[who].lastIncrease;
    }
}
