// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @title VelumStakingRewards
/// @notice Stake $VELUM, earn $VELUM. Separate from VelumStaking (Guardian stake for Tasks). No owner, no admin, no lock, no minting.
/// Rewards are $VELUM that someone sends in (the treasury, or the revenue router's holder
/// pool). Any $VELUM in the contract beyond stakes and owed rewards is picked up
/// automatically and streamed to stakers pro rata over the next 7 days, so staking right
/// before a top-up earns almost nothing. Stakers can unstake and claim at any time.
contract VelumStakingRewards {
    uint256 public constant DURATION = 7 days;
    uint256 private constant P = 1e18;

    IERC20 public immutable token;

    uint256 public totalStaked;
    mapping(address => uint256) public balanceOf;

    /// @notice $VELUM held for rewards: still streaming plus earned and not claimed yet.
    uint256 public rewardReserve;
    uint256 public rewardRate;
    uint256 public periodFinish;
    uint256 public lastUpdate;
    uint256 public rewardPerTokenStored;
    uint256 public totalRewardsAdded;
    uint256 public totalClaimed;
    mapping(address => uint256) public userRewardPerTokenPaid;
    mapping(address => uint256) public rewards;

    bool private locked;

    event Staked(address indexed user, uint256 amount);
    event Unstaked(address indexed user, uint256 amount);
    event Claimed(address indexed user, uint256 amount);
    event RewardAdded(uint256 amount, uint256 rate, uint256 finish);

    error Zero();
    error TooMuch();
    error TransferFailed();
    error Reentrant();

    modifier guarded() {
        if (locked) revert Reentrant();
        locked = true;
        _;
        locked = false;
    }

    constructor(address token_) {
        if (token_ == address(0)) revert Zero();
        token = IERC20(token_);
    }

    function lastTimeRewardApplicable() public view returns (uint256) {
        return block.timestamp < periodFinish ? block.timestamp : periodFinish;
    }

    function rewardPerToken() public view returns (uint256) {
        if (totalStaked == 0) return rewardPerTokenStored;
        return rewardPerTokenStored + (lastTimeRewardApplicable() - lastUpdate) * rewardRate * P / totalStaked;
    }

    function earned(address a) public view returns (uint256) {
        return rewards[a] + balanceOf[a] * (rewardPerToken() - userRewardPerTokenPaid[a]) / P;
    }

    /// @notice $VELUM sitting in the contract that is not yet streaming.
    function pending() public view returns (uint256) {
        uint256 bal = token.balanceOf(address(this));
        uint256 held = totalStaked + rewardReserve;
        uint256 idle = totalStaked == 0 ? (lastTimeRewardApplicable() - _min(lastUpdate, lastTimeRewardApplicable())) * rewardRate : 0;
        return bal + idle > held ? bal + idle - held : 0;
    }

    function stake(uint256 amount) external guarded {
        if (amount == 0) revert Zero();
        _update(msg.sender);
        _sync();
        uint256 before = token.balanceOf(address(this));
        _call(abi.encodeCall(IERC20.transferFrom, (msg.sender, address(this), amount)));
        uint256 got = token.balanceOf(address(this)) - before;
        balanceOf[msg.sender] += got;
        totalStaked += got;
        emit Staked(msg.sender, got);
    }

    function unstake(uint256 amount) public guarded {
        if (amount == 0) revert Zero();
        if (amount > balanceOf[msg.sender]) revert TooMuch();
        _update(msg.sender);
        _sync();
        balanceOf[msg.sender] -= amount;
        totalStaked -= amount;
        _call(abi.encodeCall(IERC20.transfer, (msg.sender, amount)));
        emit Unstaked(msg.sender, amount);
    }

    function claim() public guarded returns (uint256 r) {
        _update(msg.sender);
        _sync();
        r = rewards[msg.sender];
        if (r > 0) {
            rewards[msg.sender] = 0;
            rewardReserve -= r;
            totalClaimed += r;
            _call(abi.encodeCall(IERC20.transfer, (msg.sender, r)));
            emit Claimed(msg.sender, r);
        }
    }

    function exit() external {
        uint256 b = balanceOf[msg.sender];
        if (b > 0) unstake(b);
        claim();
    }

    /// @notice Pull $VELUM from the caller and stream it to stakers. Needs an approval.
    function addRewards(uint256 amount) external guarded {
        if (amount == 0) revert Zero();
        _update(address(0));
        _call(abi.encodeCall(IERC20.transferFrom, (msg.sender, address(this), amount)));
        _sync();
    }

    /// @notice Start streaming any $VELUM that was sent here directly.
    function sync() external guarded {
        _update(address(0));
        _sync();
    }

    function _update(address a) internal {
        uint256 t = lastTimeRewardApplicable();
        if (totalStaked == 0 && t > lastUpdate) {
            // Nobody was staked: release what streamed into the void so it streams again.
            rewardReserve -= (t - lastUpdate) * rewardRate;
        }
        rewardPerTokenStored = rewardPerToken();
        lastUpdate = t;
        if (a != address(0)) {
            rewards[a] = earned(a);
            userRewardPerTokenPaid[a] = rewardPerTokenStored;
        }
    }

    function _sync() internal {
        uint256 bal = token.balanceOf(address(this));
        uint256 held = totalStaked + rewardReserve;
        if (bal <= held) return;
        uint256 extra = bal - held;
        uint256 left = block.timestamp < periodFinish ? (periodFinish - block.timestamp) * rewardRate : 0;
        uint256 rate = (extra + left) / DURATION;
        if (rate == 0) return;
        rewardReserve += extra;
        rewardRate = rate;
        lastUpdate = block.timestamp;
        periodFinish = block.timestamp + DURATION;
        totalRewardsAdded += extra;
        emit RewardAdded(extra, rate, periodFinish);
    }

    function _call(bytes memory data) internal {
        (bool ok, bytes memory ret) = address(token).call(data);
        if (!ok || (ret.length > 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }
}
