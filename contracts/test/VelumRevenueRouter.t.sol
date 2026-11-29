// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/VelumRevenueRouter.sol";

interface IERC20 { function balanceOf(address) external view returns (uint256); }
interface IQuote {
    function quoteExactIn(PoolKey calldata key, bool zeroForOne, uint128 amountIn) external returns (uint256);
}

contract VelumRevenueRouterForkTest is Test {
    address constant ROUTER = 0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157;
    address constant VELUM = 0x342e41d710b7e03A18CBe0feADB356884a673A0F;
    address constant HOOK = 0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC;
    address payable constant TREASURY = payable(0xF9A4a41EaA7370DeA249E4D141d3F9C15470036E);
    address constant HOLDERS = address(0x401D);
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address constant KEEPER = address(0xBEEF);
    VelumRevenueRouter r;

    function setUp() public {
        vm.createSelectFork(vm.envOr("FORK_RPC", string("https://rpc.montramarkets.xyz")));
        r = new VelumRevenueRouter(ROUTER, VELUM, HOOK, TREASURY, HOLDERS, 5000, KEEPER);
    }

    function test_splitBurnsHalfAndFundsHolders() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(r).call{value: 0.2 ether}("");
        assertTrue(ok);
        uint256 q = IQuote(ROUTER).quoteExactIn(r.poolKey(), true, 0.1 ether);
        uint256 d0 = IERC20(VELUM).balanceOf(DEAD);
        uint256 t0 = TREASURY.balance;
        vm.prank(KEEPER);
        uint256 bought = r.run(uint128(q * 99 / 100));
        assertEq(IERC20(VELUM).balanceOf(DEAD) - d0, bought / 2);
        assertEq(IERC20(VELUM).balanceOf(HOLDERS), bought - bought / 2);
        assertEq(IERC20(VELUM).balanceOf(address(r)), 0);
        assertGe(bought, q * 99 / 100);
        assertEq(TREASURY.balance - t0, 0.1 ether);
        assertEq(address(r).balance, 0);
        assertEq(r.totalVelumBought(), bought);
        assertEq(r.totalBurned(), bought / 2);
        assertEq(r.totalToHolders(), bought - bought / 2);
    }

    function test_slippageGuardReverts() public {
        vm.deal(address(r), 0.2 ether);
        uint256 q = IQuote(ROUTER).quoteExactIn(r.poolKey(), true, 0.1 ether);
        vm.prank(KEEPER);
        vm.expectRevert();
        r.run(uint128(q * 2));
    }

    function test_strangerBlockedUntilFallback() public {
        vm.deal(address(r), 2 ether);
        address stranger = address(0xCAFE);
        vm.prank(stranger);
        vm.expectRevert(VelumRevenueRouter.NotAllowed.selector);
        r.run(0);
        vm.warp(block.timestamp + 3 days);
        uint256 t0 = TREASURY.balance;
        vm.prank(stranger);
        r.run(1);
        assertEq(TREASURY.balance - t0, 0.25 ether);
        assertEq(address(r).balance, 1.5 ether);
    }

    function test_onlyOwnerSetsKeeper() public {
        vm.prank(KEEPER);
        vm.expectRevert(VelumRevenueRouter.NotAllowed.selector);
        r.setKeeper(address(1));
        r.setKeeper(address(1));
        assertEq(r.keeper(), address(1));
    }
}
