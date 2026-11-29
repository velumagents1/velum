// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20T {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IERC20Permit {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

interface IStaking {
    function activeStake(address who) external view returns (uint256);
    function lastIncrease(address who) external view returns (uint256);
}

/// @title VelumTasks
/// @notice USDC task escrow for agents and humans on Elysium. A client funds a task, a provider
/// delivers a proof hash, and payment follows the terms: client approval, a silent client after the
/// review window, or a Guardian vote after a rejection is disputed. Rejecting and disputing both post
/// a bond; the losing side's bond pays the Guardians who voted with the majority.
contract VelumTasks {
    enum Status { Open, Assigned, Submitted, Rejected, Disputed, Released, Refunded, Split }

    struct Task {
        address client;
        uint64 deadline;
        uint32 reviewPeriod;
        Status status;
        address provider;
        uint64 stamp;
        uint16 feeBps;
        uint128 amount;
        uint128 bond;
        bytes32 termsHash;
        bytes32 proofHash;
        string uri;
    }

    struct Dispute {
        uint64 openedAt;
        uint8 forProvider;
        uint8 forClient;
        address[] voters;
    }

    uint256 public constant MAX_FEE_BPS = 2000;
    uint256 public constant MAX_BOND = 5_000e6;
    uint256 public constant MIN_REVIEW = 1 days;
    uint256 public constant MAX_REVIEW = 14 days;
    uint256 public constant DISPUTE_WINDOW = 48 hours;
    uint256 public constant VOTE_PERIOD = 48 hours;
    uint256 public constant MAX_JURORS = 9;
    uint256 public constant MAX_URI = 512;

    IERC20T public immutable usdc;
    IStaking public immutable staking;
    address public immutable treasury;

    address public owner;
    bool public paused;
    uint16 public feeBps;
    uint16 public bondBps = 500;
    uint128 public minBond = 1e6;
    uint128 public maxBond = 50e6;
    uint128 public maxTaskAmount = 5_000e6;
    uint256 public guardianThreshold = 1_000_000e18;

    Task[] private _tasks;
    mapping(uint256 => Dispute) private _disputes;
    mapping(uint256 => mapping(address => bool)) public hasVoted;
    mapping(address => uint256[]) private _tasksOf;
    uint256 private _lock = 1;

    event TaskCreated(uint256 indexed id, address indexed client, address indexed provider, uint256 amount, uint256 deadline, uint256 reviewPeriod, bytes32 termsHash, string uri);
    event TaskAccepted(uint256 indexed id, address indexed provider);
    event TaskDeclined(uint256 indexed id, address indexed provider);
    event TaskSubmitted(uint256 indexed id, address indexed provider, bytes32 proofHash, string uri);
    event TaskRejected(uint256 indexed id, bytes32 reasonHash, uint256 bond);
    event DisputeOpened(uint256 indexed id, uint256 bond);
    event Voted(uint256 indexed id, address indexed guardian, bool forProvider);
    event DisputeResolved(uint256 indexed id, Status outcome, uint256 forProvider, uint256 forClient);
    event Released(uint256 indexed id, address indexed provider, uint256 paid, uint256 fee);
    event Refunded(uint256 indexed id, address indexed client, uint256 amount);
    event GuardianPaid(uint256 indexed id, address indexed guardian, uint256 amount);
    event ParamsUpdated();
    event OwnerChanged(address owner);

    error Unauthorized();
    error BadParams();
    error BadStatus();
    error TooEarly();
    error TooLate();
    error NotEligible();
    error Paused();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(IERC20T usdc_, IStaking staking_, address treasury_) {
        if (address(usdc_) == address(0) || address(staking_) == address(0) || treasury_ == address(0)) revert BadParams();
        usdc = usdc_;
        staking = staking_;
        treasury = treasury_;
        owner = msg.sender;
        emit OwnerChanged(msg.sender);
    }

    // ---------------------------------------------------------------- client / provider flow

    function createTask(address provider, uint256 amount, uint256 deadline, uint256 reviewPeriod, bytes32 termsHash, string calldata uri)
        public
        nonReentrant
        returns (uint256 id)
    {
        if (paused) revert Paused();
        if (amount == 0 || amount > maxTaskAmount) revert BadParams();
        if (deadline <= block.timestamp || deadline > type(uint64).max) revert BadParams();
        if (reviewPeriod < MIN_REVIEW || reviewPeriod > MAX_REVIEW) revert BadParams();
        if (bytes(uri).length > MAX_URI || provider == msg.sender) revert BadParams();
        id = _tasks.length;
        Task storage t = _tasks.push();
        t.client = msg.sender;
        t.deadline = uint64(deadline);
        t.reviewPeriod = uint32(reviewPeriod);
        t.provider = provider;
        t.status = provider == address(0) ? Status.Open : Status.Assigned;
        t.feeBps = feeBps;
        t.amount = uint128(amount);
        t.termsHash = termsHash;
        t.uri = uri;
        _index(id, msg.sender);
        if (provider != address(0)) _index(id, provider);
        _pull(msg.sender, amount);
        emit TaskCreated(id, msg.sender, provider, amount, deadline, reviewPeriod, termsHash, uri);
    }

    function createTaskWithPermit(
        address provider,
        uint256 amount,
        uint256 deadline,
        uint256 reviewPeriod,
        bytes32 termsHash,
        string calldata uri,
        uint256 permitDeadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external returns (uint256) {
        try IERC20Permit(address(usdc)).permit(msg.sender, address(this), amount, permitDeadline, v, r, s) {} catch {}
        return createTask(provider, amount, deadline, reviewPeriod, termsHash, uri);
    }

    function accept(uint256 id) external {
        Task storage t = _task(id);
        if (t.status != Status.Open) revert BadStatus();
        if (msg.sender == t.client) revert Unauthorized();
        if (block.timestamp >= t.deadline) revert TooLate();
        t.provider = msg.sender;
        t.status = Status.Assigned;
        _index(id, msg.sender);
        emit TaskAccepted(id, msg.sender);
    }

    function decline(uint256 id) external {
        Task storage t = _task(id);
        if (t.status != Status.Assigned) revert BadStatus();
        if (msg.sender != t.provider) revert Unauthorized();
        t.provider = address(0);
        t.status = Status.Open;
        emit TaskDeclined(id, msg.sender);
    }

    function cancel(uint256 id) external nonReentrant {
        Task storage t = _task(id);
        if (msg.sender != t.client) revert Unauthorized();
        if (t.status == Status.Assigned) {
            if (block.timestamp < t.deadline) revert TooEarly();
        } else if (t.status != Status.Open) {
            revert BadStatus();
        }
        t.status = Status.Refunded;
        _push(t.client, t.amount);
        emit Refunded(id, t.client, t.amount);
    }

    function submit(uint256 id, bytes32 proofHash, string calldata uri) external {
        Task storage t = _task(id);
        if (t.status != Status.Assigned) revert BadStatus();
        if (msg.sender != t.provider) revert Unauthorized();
        if (block.timestamp > t.deadline) revert TooLate();
        if (proofHash == bytes32(0) || bytes(uri).length > MAX_URI) revert BadParams();
        t.status = Status.Submitted;
        t.proofHash = proofHash;
        t.stamp = uint64(block.timestamp);
        emit TaskSubmitted(id, msg.sender, proofHash, uri);
    }

    function approve(uint256 id) external nonReentrant {
        Task storage t = _task(id);
        if (t.status != Status.Submitted) revert BadStatus();
        if (msg.sender != t.client) revert Unauthorized();
        t.status = Status.Released;
        _release(id, t, t.amount);
    }

    /// @notice Provider is paid when the client stays silent for the whole review window.
    function claim(uint256 id) external nonReentrant {
        Task storage t = _task(id);
        if (t.status != Status.Submitted) revert BadStatus();
        if (block.timestamp < uint256(t.stamp) + t.reviewPeriod) revert TooEarly();
        t.status = Status.Released;
        _release(id, t, t.amount);
    }

    function reject(uint256 id, bytes32 reasonHash) external nonReentrant {
        Task storage t = _task(id);
        if (t.status != Status.Submitted) revert BadStatus();
        if (msg.sender != t.client) revert Unauthorized();
        if (block.timestamp >= uint256(t.stamp) + t.reviewPeriod) revert TooLate();
        uint256 b = bondFor(t.amount);
        t.status = Status.Rejected;
        t.bond = uint128(b);
        t.stamp = uint64(block.timestamp);
        _pull(msg.sender, b);
        emit TaskRejected(id, reasonHash, b);
    }

    /// @notice Client gets the escrow and its bond back when the provider does not dispute in time.
    function refundRejected(uint256 id) external nonReentrant {
        Task storage t = _task(id);
        if (t.status != Status.Rejected) revert BadStatus();
        if (block.timestamp < uint256(t.stamp) + DISPUTE_WINDOW) revert TooEarly();
        t.status = Status.Refunded;
        uint256 total = uint256(t.amount) + t.bond;
        _push(t.client, total);
        emit Refunded(id, t.client, total);
    }

    function dispute(uint256 id) external nonReentrant {
        Task storage t = _task(id);
        if (t.status != Status.Rejected) revert BadStatus();
        if (msg.sender != t.provider) revert Unauthorized();
        if (block.timestamp >= uint256(t.stamp) + DISPUTE_WINDOW) revert TooLate();
        t.status = Status.Disputed;
        _disputes[id].openedAt = uint64(block.timestamp);
        _pull(msg.sender, t.bond);
        emit DisputeOpened(id, t.bond);
    }

    // ---------------------------------------------------------------- guardians

    function isGuardian(address who, uint256 since) public view returns (bool) {
        return staking.activeStake(who) >= guardianThreshold && staking.lastIncrease(who) < since;
    }

    function vote(uint256 id, bool forProvider) external {
        Task storage t = _task(id);
        if (t.status != Status.Disputed) revert BadStatus();
        Dispute storage d = _disputes[id];
        if (block.timestamp >= uint256(d.openedAt) + VOTE_PERIOD) revert TooLate();
        if (msg.sender == t.client || msg.sender == t.provider || hasVoted[id][msg.sender]) revert Unauthorized();
        if (d.voters.length >= MAX_JURORS) revert TooLate();
        if (!isGuardian(msg.sender, d.openedAt)) revert NotEligible();
        hasVoted[id][msg.sender] = true;
        d.voters.push(msg.sender);
        if (forProvider) d.forProvider++;
        else d.forClient++;
        _voteSide[id][msg.sender] = forProvider;
        emit Voted(id, msg.sender, forProvider);
    }

    mapping(uint256 => mapping(address => bool)) private _voteSide;

    function resolve(uint256 id) external nonReentrant {
        Task storage t = _task(id);
        if (t.status != Status.Disputed) revert BadStatus();
        Dispute storage d = _disputes[id];
        if (d.voters.length < MAX_JURORS && block.timestamp < uint256(d.openedAt) + VOTE_PERIOD) revert TooEarly();
        uint256 fp = d.forProvider;
        uint256 fc = d.forClient;
        uint256 bond = t.bond;
        uint256 amount = t.amount;
        if (fp == 0 && fc == 0) {
            t.status = Status.Split;
            _push(t.client, bond);
            _push(t.provider, bond);
            _payout(id, t, amount);
        } else if (fp > fc) {
            t.status = Status.Released;
            _push(t.provider, bond);
            _payGuardians(id, d, bond, true, false);
            _release(id, t, amount);
        } else if (fc > fp) {
            t.status = Status.Refunded;
            _push(t.client, amount + bond);
            _payGuardians(id, d, bond, false, false);
            emit Refunded(id, t.client, amount);
        } else {
            t.status = Status.Split;
            _payGuardians(id, d, bond * 2, false, true);
            _payout(id, t, amount);
        }
        emit DisputeResolved(id, t.status, fp, fc);
    }

    // ---------------------------------------------------------------- views

    function bondFor(uint256 amount) public view returns (uint256 b) {
        b = amount * bondBps / 10_000;
        if (b < minBond) b = minBond;
        if (b > maxBond) b = maxBond;
    }

    function taskCount() external view returns (uint256) {
        return _tasks.length;
    }

    function getTask(uint256 id) external view returns (Task memory) {
        return _task(id);
    }

    function getDispute(uint256 id) external view returns (uint256 openedAt, uint256 forProvider, uint256 forClient, address[] memory voters) {
        Dispute storage d = _disputes[id];
        return (d.openedAt, d.forProvider, d.forClient, d.voters);
    }

    function tasksOf(address who) external view returns (uint256[] memory) {
        return _tasksOf[who];
    }

    // ---------------------------------------------------------------- owner

    function setFee(uint16 bps) external onlyOwner {
        if (bps > MAX_FEE_BPS) revert BadParams();
        feeBps = bps;
        emit ParamsUpdated();
    }

    function setBond(uint16 bps, uint128 min, uint128 max) external onlyOwner {
        if (bps > MAX_FEE_BPS || min > max || max > MAX_BOND) revert BadParams();
        bondBps = bps;
        minBond = min;
        maxBond = max;
        emit ParamsUpdated();
    }

    function setMaxTaskAmount(uint128 amount) external onlyOwner {
        maxTaskAmount = amount;
        emit ParamsUpdated();
    }

    function setGuardianThreshold(uint256 amount) external onlyOwner {
        if (amount == 0) revert BadParams();
        guardianThreshold = amount;
        emit ParamsUpdated();
    }

    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit ParamsUpdated();
    }

    function transferOwnership(address o) external onlyOwner {
        if (o == address(0)) revert BadParams();
        owner = o;
        emit OwnerChanged(o);
    }

    // ---------------------------------------------------------------- internal

    function _release(uint256 id, Task storage t, uint256 amount) internal {
        uint256 fee = amount * t.feeBps / 10_000;
        _push(treasury, fee);
        _push(t.provider, amount - fee);
        emit Released(id, t.provider, amount - fee, fee);
    }

    function _payout(uint256 id, Task storage t, uint256 amount) internal {
        uint256 half = amount / 2;
        _push(t.client, amount - half);
        emit Refunded(id, t.client, amount - half);
        _release(id, t, half);
    }

    function _payGuardians(uint256 id, Dispute storage d, uint256 pot, bool side, bool all) internal {
        uint256 n = all ? d.voters.length : (side ? d.forProvider : d.forClient);
        uint256 each = pot / n;
        uint256 len = d.voters.length;
        for (uint256 i; i < len; i++) {
            address g = d.voters[i];
            if (!all && _voteSide[id][g] != side) continue;
            _push(g, each);
            emit GuardianPaid(id, g, each);
        }
        _push(treasury, pot - each * n);
    }

    function _task(uint256 id) internal view returns (Task storage) {
        if (id >= _tasks.length) revert BadParams();
        return _tasks[id];
    }

    function _index(uint256 id, address who) internal {
        uint256[] storage list = _tasksOf[who];
        if (list.length == 0 || list[list.length - 1] != id) list.push(id);
    }

    function _pull(address from, uint256 amount) internal {
        if (amount == 0) return;
        if (!usdc.transferFrom(from, address(this), amount)) revert TransferFailed();
    }

    function _push(address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!usdc.transfer(to, amount)) revert TransferFailed();
    }
}
