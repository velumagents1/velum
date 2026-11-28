// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {Murmur} from "../src/Murmur.sol";

contract MurmurTest is Test {
    Murmur m;
    address a = address(0xA);
    address b = address(0xB);

    function setUp() public { m = new Murmur(); }

    function testFlow() public {
        vm.prank(a); m.registerKey(bytes32(uint256(1)));
        vm.prank(a); vm.expectRevert(Murmur.NoRecipientKey.selector); m.send(b, hex"01");
        vm.prank(b); m.registerKey(bytes32(uint256(2)));
        vm.prank(a); m.send(b, hex"deadbeef");
        vm.prank(b); m.send(a, hex"cafe");
        assertEq(m.threadCount(a), 2);
        assertEq(m.threadCount(b), 2);
        (uint256[] memory ids, Murmur.Message[] memory msgs) = m.thread(b, 0, 10);
        assertEq(ids.length, 2);
        assertEq(msgs[0].from, a);
        assertEq(msgs[1].ciphertext, hex"cafe");
        (ids,) = m.thread(b, 5, 10);
        assertEq(ids.length, 0);
    }

    function testBadCiphertext() public {
        vm.prank(a); m.registerKey(bytes32(uint256(1)));
        vm.prank(a); vm.expectRevert(Murmur.BadCiphertext.selector); m.send(a, "");
    }
}
