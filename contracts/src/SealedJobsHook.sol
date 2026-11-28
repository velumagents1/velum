// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgenticCommerce, IACPHook} from "./AgenticCommerce.sol";

interface IKeyRegistry {
    function keyOf(address) external view returns (bytes32);
}

/// @title SealedJobsHook — ERC-8183 hook that only accepts encrypted deliverables.
/// The provider seals the deliverable to the client's and evaluator's X25519 keys (Veilnet registry)
/// and passes the envelope as optParams on submit. The deliverable reference must be keccak256(envelope).
contract SealedJobsHook is IACPHook {
    uint256 public constant MAX_ENVELOPE = 16384;

    AgenticCommerce public immutable acp;
    IKeyRegistry public immutable keys;
    mapping(uint256 => bytes) private _sealed;

    event DeliverableSealed(uint256 indexed jobId, bytes32 indexed deliverable, uint256 size);

    error OnlyACP();
    error NotSealed();
    error MissingKey();

    constructor(AgenticCommerce acp_, IKeyRegistry keys_) {
        acp = acp_;
        keys = keys_;
    }

    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external {
        if (msg.sender != address(acp)) revert OnlyACP();
        if (selector == AgenticCommerce.createJob.selector) return;
        if (selector == AgenticCommerce.fund.selector || selector == AgenticCommerce.setProvider.selector) {
            AgenticCommerce.Job memory j = acp.getJob(jobId);
            if (keys.keyOf(j.client) == bytes32(0) || keys.keyOf(j.evaluator) == bytes32(0)) revert MissingKey();
        } else if (selector == AgenticCommerce.submit.selector) {
            (bytes32 deliverable, bytes memory envelope) = abi.decode(data, (bytes32, bytes));
            if (envelope.length < 202 || envelope.length > MAX_ENVELOPE || keccak256(envelope) != deliverable) revert NotSealed();
            _sealed[jobId] = envelope;
            emit DeliverableSealed(jobId, deliverable, envelope.length);
        }
    }

    function afterAction(uint256, bytes4, bytes calldata) external view {
        if (msg.sender != address(acp)) revert OnlyACP();
    }

    function sealedOf(uint256 jobId) external view returns (bytes memory) {
        return _sealed[jobId];
    }
}
