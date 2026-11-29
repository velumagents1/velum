// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapExactIn {
    PoolKey key;
    bool zeroForOne;
    uint128 amountIn;
    uint128 minOut;
    address recipient;
    uint256 deadline;
}

interface IMontraRouter {
    function swapExactIn(SwapExactIn calldata p) external payable returns (uint256);
}

/// @title VelumRevenueRouter
/// @notice Draft, not deployed. Velum revenue in HYPE lands here. Every run splits the
/// balance at a fixed, immutable ratio (buybackBps): that share buys $VELUM on Montra and
/// the $VELUM is sent to the treasury; the rest of the HYPE goes to the treasury too.
/// Nothing else can move the HYPE. The share is set at deploy and cannot change.
contract VelumRevenueRouter {
    uint256 public constant FALLBACK_DELAY = 3 days;
    uint256 public constant FALLBACK_MAX = 0.5 ether;

    IMontraRouter public immutable router;
    address public immutable velum;
    address public immutable hook;
    address payable public immutable treasury;
    uint16 public immutable buybackBps;

    address public owner;
    address public keeper;
    uint256 public lastRun;
    uint256 public totalIn;
    uint256 public totalBoughtBack;
    uint256 public totalVelumBought;
    uint256 public totalToTreasury;
    bool private locked;

    event Received(address indexed from, uint256 amount);
    event Run(address indexed caller, uint256 spent, uint256 velumBought, uint256 hypeToTreasury);
    event KeeperSet(address keeper);
    event OwnerSet(address owner);

    error NotAllowed();
    error BadConfig();
    error NothingToRun();
    error TransferFailed();
    error Reentrant();

    constructor(address router_, address velum_, address hook_, address payable treasury_, uint16 buybackBps_, address keeper_) {
        if (buybackBps_ > 10_000 || treasury_ == address(0) || velum_ == address(0) || router_ == address(0)) revert BadConfig();
        router = IMontraRouter(router_);
        velum = velum_;
        hook = hook_;
        treasury = treasury_;
        buybackBps = buybackBps_;
        owner = msg.sender;
        keeper = keeper_;
        lastRun = block.timestamp;
    }

    receive() external payable {
        totalIn += msg.value;
        emit Received(msg.sender, msg.value);
    }

    function poolKey() public view returns (PoolKey memory) {
        return PoolKey(address(0), velum, 0x800000, 200, hook);
    }

    /// @notice Split the balance. The keeper passes a quoted minOut to cap slippage.
    /// If the keeper has been idle for FALLBACK_DELAY, anyone can run it, capped at FALLBACK_MAX.
    function run(uint128 minOut) external returns (uint256 bought) {
        if (locked) revert Reentrant();
        locked = true;
        uint256 bal = address(this).balance;
        if (msg.sender != keeper && msg.sender != owner) {
            if (block.timestamp < lastRun + FALLBACK_DELAY) revert NotAllowed();
            if (bal > FALLBACK_MAX) bal = FALLBACK_MAX;
        }
        if (bal == 0) revert NothingToRun();
        lastRun = block.timestamp;

        uint256 buy = bal * buybackBps / 10_000;
        uint256 rest = bal - buy;
        if (buy > 0) {
            bought = router.swapExactIn{value: buy}(
                SwapExactIn(poolKey(), true, uint128(buy), minOut, treasury, block.timestamp)
            );
            totalBoughtBack += buy;
            totalVelumBought += bought;
        }
        if (rest > 0) {
            (bool ok,) = treasury.call{value: rest}("");
            if (!ok) revert TransferFailed();
            totalToTreasury += rest;
        }
        emit Run(msg.sender, buy, bought, rest);
        locked = false;
    }

    function setKeeper(address k) external {
        if (msg.sender != owner) revert NotAllowed();
        keeper = k;
        emit KeeperSet(k);
    }

    function setOwner(address o) external {
        if (msg.sender != owner) revert NotAllowed();
        owner = o;
        emit OwnerSet(o);
    }
}
