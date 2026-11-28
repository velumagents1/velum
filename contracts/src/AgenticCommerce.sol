// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IACPHook {
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
}

/// @title AgenticCommerce — ERC-8183 job escrow. Budgets are escrowed in the native gas token (HYPE).
contract AgenticCommerce {
    enum Status { Open, Funded, Submitted, Completed, Rejected, Expired }

    struct Job {
        address client;
        address provider;
        address evaluator;
        address hook;
        uint64 createdAt;
        uint64 expiredAt;
        Status status;
        uint256 budget;
        bytes32 deliverable;
        bytes32 reason;
        string description;
    }

    uint256 public constant MAX_DESCRIPTION = 2000;

    Job[] private _jobs;
    mapping(address => uint256[]) private _jobsOf;
    uint256 private _lock = 1;

    event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint256 expiredAt);
    event ProviderSet(uint256 indexed jobId, address indexed provider);
    event BudgetSet(uint256 indexed jobId, uint256 amount);
    event JobFunded(uint256 indexed jobId, address indexed client, uint256 amount);
    event JobSubmitted(uint256 indexed jobId, address indexed provider, bytes32 deliverable);
    event JobCompleted(uint256 indexed jobId, address indexed evaluator, bytes32 reason);
    event JobRejected(uint256 indexed jobId, address indexed rejector, bytes32 reason);
    event JobExpired(uint256 indexed jobId);
    event PaymentReleased(uint256 indexed jobId, address indexed provider, uint256 amount);
    event Refunded(uint256 indexed jobId, address indexed client, uint256 amount);

    error BadParams();
    error BadStatus();
    error Unauthorized();
    error BudgetMismatch();
    error NotExpired();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    function createJob(address provider, address evaluator, uint256 expiredAt, string calldata description, address hook)
        external
        returns (uint256 jobId)
    {
        if (evaluator == address(0) || expiredAt <= block.timestamp || expiredAt > type(uint64).max) revert BadParams();
        if (bytes(description).length > MAX_DESCRIPTION) revert BadParams();
        jobId = _jobs.length;
        Job storage j = _jobs.push();
        j.client = msg.sender;
        j.provider = provider;
        j.evaluator = evaluator;
        j.hook = hook;
        j.createdAt = uint64(block.timestamp);
        j.expiredAt = uint64(expiredAt);
        j.description = description;
        _index(jobId, msg.sender);
        if (provider != address(0)) _index(jobId, provider);
        _index(jobId, evaluator);
        emit JobCreated(jobId, msg.sender, provider, evaluator, expiredAt);
    }

    function setProvider(uint256 jobId, address provider, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client) revert Unauthorized();
        if (j.status != Status.Open || j.provider != address(0) || provider == address(0)) revert BadStatus();
        bytes memory data = abi.encode(provider, optParams);
        _before(j, jobId, this.setProvider.selector, data);
        j.provider = provider;
        _index(jobId, provider);
        emit ProviderSet(jobId, provider);
        _after(j, jobId, this.setProvider.selector, data);
    }

    function setBudget(uint256 jobId, uint256 amount, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client && msg.sender != j.provider) revert Unauthorized();
        if (j.status != Status.Open) revert BadStatus();
        bytes memory data = abi.encode(amount, optParams);
        _before(j, jobId, this.setBudget.selector, data);
        j.budget = amount;
        emit BudgetSet(jobId, amount);
        _after(j, jobId, this.setBudget.selector, data);
    }

    function fund(uint256 jobId, uint256 expectedBudget, bytes calldata optParams) external payable nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client) revert Unauthorized();
        if (j.status != Status.Open) revert BadStatus();
        if (j.provider == address(0) || j.budget == 0) revert BadParams();
        if (j.budget != expectedBudget || msg.value != expectedBudget) revert BudgetMismatch();
        _before(j, jobId, this.fund.selector, optParams);
        j.status = Status.Funded;
        emit JobFunded(jobId, msg.sender, msg.value);
        _after(j, jobId, this.fund.selector, optParams);
    }

    function submit(uint256 jobId, bytes32 deliverable, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.provider) revert Unauthorized();
        if (j.status != Status.Funded) revert BadStatus();
        bytes memory data = abi.encode(deliverable, optParams);
        _before(j, jobId, this.submit.selector, data);
        j.status = Status.Submitted;
        j.deliverable = deliverable;
        emit JobSubmitted(jobId, msg.sender, deliverable);
        _after(j, jobId, this.submit.selector, data);
    }

    function complete(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.evaluator) revert Unauthorized();
        if (j.status != Status.Submitted) revert BadStatus();
        bytes memory data = abi.encode(reason, optParams);
        _before(j, jobId, this.complete.selector, data);
        j.status = Status.Completed;
        j.reason = reason;
        uint256 amount = j.budget;
        emit JobCompleted(jobId, msg.sender, reason);
        _pay(j.provider, amount);
        emit PaymentReleased(jobId, j.provider, amount);
        _after(j, jobId, this.complete.selector, data);
    }

    function reject(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        Status s = j.status;
        if (s == Status.Open) {
            if (msg.sender != j.client) revert Unauthorized();
        } else if (s == Status.Funded || s == Status.Submitted) {
            if (msg.sender != j.evaluator) revert Unauthorized();
        } else {
            revert BadStatus();
        }
        bytes memory data = abi.encode(reason, optParams);
        _before(j, jobId, this.reject.selector, data);
        j.status = Status.Rejected;
        j.reason = reason;
        emit JobRejected(jobId, msg.sender, reason);
        if (s != Status.Open) {
            _pay(j.client, j.budget);
            emit Refunded(jobId, j.client, j.budget);
        }
        _after(j, jobId, this.reject.selector, data);
    }

    function claimRefund(uint256 jobId) external nonReentrant {
        Job storage j = _job(jobId);
        if (j.status != Status.Funded && j.status != Status.Submitted) revert BadStatus();
        if (block.timestamp < j.expiredAt) revert NotExpired();
        j.status = Status.Expired;
        emit JobExpired(jobId);
        _pay(j.client, j.budget);
        emit Refunded(jobId, j.client, j.budget);
    }

    function jobCount() external view returns (uint256) {
        return _jobs.length;
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return _job(jobId);
    }

    function jobsOf(address who) external view returns (uint256[] memory) {
        return _jobsOf[who];
    }

    function _job(uint256 jobId) internal view returns (Job storage) {
        if (jobId >= _jobs.length) revert BadParams();
        return _jobs[jobId];
    }

    function _index(uint256 jobId, address who) internal {
        uint256[] storage list = _jobsOf[who];
        if (list.length == 0 || list[list.length - 1] != jobId) list.push(jobId);
    }

    function _before(Job storage j, uint256 jobId, bytes4 sel, bytes memory data) internal {
        if (j.hook != address(0)) IACPHook(j.hook).beforeAction(jobId, sel, data);
    }

    function _after(Job storage j, uint256 jobId, bytes4 sel, bytes memory data) internal {
        if (j.hook != address(0)) IACPHook(j.hook).afterAction(jobId, sel, data);
    }

    function _pay(address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
