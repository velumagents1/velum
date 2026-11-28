// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/VelumCredits.sol";

contract VelumCreditsTest is Test {
    VelumCredits c;
    address payable treasury = payable(address(0xBEEF));
    bytes32 acct = keccak256("secret");

    function setUp() public {
        c = new VelumCredits(treasury);
        vm.deal(address(this), 10 ether);
    }

    function testDepositAccumulates() public {
        c.deposit{value: 1 ether}(acct);
        c.deposit{value: 0.5 ether}(acct);
        assertEq(c.deposited(acct), 1.5 ether);
        assertEq(c.totalDeposited(), 1.5 ether);
    }

    function testRejectsZero() public {
        vm.expectRevert(VelumCredits.ZeroAmount.selector);
        c.deposit{value: 0}(acct);
        vm.expectRevert(VelumCredits.ZeroAccount.selector);
        c.deposit{value: 1}(bytes32(0));
        (bool ok,) = address(c).call{value: 1}("");
        assertFalse(ok);
    }

    function testSweepToTreasuryByAnyone() public {
        c.deposit{value: 2 ether}(acct);
        vm.prank(address(0x1234));
        c.sweep();
        assertEq(treasury.balance, 2 ether);
        assertEq(address(c).balance, 0);
        assertEq(c.deposited(acct), 2 ether);
    }
}
