// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title VelumCredits
/// @notice Prepaid HYPE credits for Velum AI. An account is keccak256 of a random
/// secret held in the user's browser, so credits are not tied to a wallet login.
contract VelumCredits {
    address payable public immutable treasury;
    mapping(bytes32 => uint256) public deposited;
    uint256 public totalDeposited;

    event Deposit(bytes32 indexed account, uint256 amount);
    event Swept(uint256 amount);

    error ZeroAmount();
    error ZeroAccount();
    error SweepFailed();

    constructor(address payable treasury_) {
        treasury = treasury_;
    }

    function deposit(bytes32 account) external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (account == bytes32(0)) revert ZeroAccount();
        deposited[account] += msg.value;
        totalDeposited += msg.value;
        emit Deposit(account, msg.value);
    }

    function sweep() external {
        uint256 bal = address(this).balance;
        (bool ok,) = treasury.call{value: bal}("");
        if (!ok) revert SweepFailed();
        emit Swept(bal);
    }

    receive() external payable {
        revert ZeroAccount();
    }
}
