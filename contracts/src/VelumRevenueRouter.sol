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

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

interface IMontraRouter {
    function swapExactIn(SwapExactIn calldata p) external payable returns (uint256);
}

/// @title VelumRevenueRouter
/// @notice Draft, not deployed. Velum revenue in HYPE lands here. Every run splits the
/// balance at a fixed, immutable ratio (buybackBps): that share buys $VELUM on Montra,
/// the rest of the HYPE goes to the treasury. Of the $VELUM bought, half is sent to the
/// burn address and half to the holder-benefit pool. Nothing else can move the funds.
contract VelumRevenueRouter {
    address public constant BURN = 0x000000000000000000000000000000000000dEaD;
    uint16 public constant BURN_BPS = 5_000;
    uint256 public constant FALLBACK_DELAY = 3 days;
    uint256 public constant FALLBACK_MAX = 0.5 ether;

    IMontraRouter public immutable router;
    address public immutable velum;
    address public immutable hook;
    address payable public immutable treasury;
    address public immutable holderPool;
    uint16 public immutable buybackBps;

    address public owner;
    address public keeper;
    uint256 public lastRun;
    uint256 public totalIn;
    uint256 public totalBoughtBack;
    uint256 public totalVelumBought;
    uint256 public totalBurned;
    uint256 public totalToHolders;
    uint256 public totalToTreasury;
    bool private locked;

    event Received(address indexed from, uint256 amount);
    event Run(address indexed caller, uint256 spent, uint256 burned, uint256 toHolders, uint256 hypeToTreasury);
    event KeeperSet(address keeper);
    event OwnerSet(address owner);

    error NotAllowed();
    error BadConfig();
    error NothingToRun();
    error TransferFailed();
    error Reentrant();
    error Slippage();

    constructor(
        address router_,
        address velum_,
        address hook_,
        address payable treasury_,
        address holderPool_,
        uint16 buybackBps_,
        address keeper_
    ) {
        if (buybackBps_ > 10_000 || treasury_ == address(0) || holderPool_ == address(0) || velum_ == address(0) || router_ == address(0)) revert BadConfig();
        router = IMontraRouter(router_);
        velum = velum_;
        hook = hook_;
        treasury = treasury_;
        holderPool = holderPool_;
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
        uint256 burned;
        uint256 toHolders;
        if (buy > 0) {
            IERC20Min token = IERC20Min(velum);
            uint256 before = token.balanceOf(address(this));
            router.swapExactIn{value: buy}(
                SwapExactIn(poolKey(), true, uint128(buy), minOut, address(this), block.timestamp)
            );
            bought = token.balanceOf(address(this)) - before;
            if (bought < minOut) revert Slippage();
            burned = bought * BURN_BPS / 10_000;
            toHolders = bought - burned;
            if (!token.transfer(BURN, burned)) revert TransferFailed();
            if (!token.transfer(holderPool, toHolders)) revert TransferFailed();
            totalBoughtBack += buy;
            totalVelumBought += bought;
            totalBurned += burned;
            totalToHolders += toHolders;
        }
        if (rest > 0) {
            (bool ok,) = treasury.call{value: rest}("");
            if (!ok) revert TransferFailed();
            totalToTreasury += rest;
        }
        emit Run(msg.sender, buy, burned, toHolders, rest);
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
