// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {VelumTasks, IERC20T, IStaking} from "../src/VelumTasks.sol";
import {VelumStaking, IERC20Min} from "../src/VelumStaking.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract VelumTasksTest is Test {
    MockToken usdc;
    MockToken velum;
    VelumStaking staking;
    VelumTasks tasks;
    address client = address(0xC1);
    address provider = address(0xB0);
    address treasury = address(0x7E);
    address[] gs;

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new MockToken();
        velum = new MockToken();
        staking = new VelumStaking(IERC20Min(address(velum)));
        tasks = new VelumTasks(IERC20T(address(usdc)), IStaking(address(staking)), treasury);
        for (uint160 i = 1; i <= 5; i++) {
            address g = address(0x1000 + i);
            gs.push(g);
            velum.mint(g, 2_000_000e18);
            vm.startPrank(g);
            velum.approve(address(staking), type(uint256).max);
            staking.stake(1_000_000e18);
            vm.stopPrank();
        }
        usdc.mint(client, 10_000e6);
        usdc.mint(provider, 1_000e6);
        vm.prank(client);
        usdc.approve(address(tasks), type(uint256).max);
        vm.prank(provider);
        usdc.approve(address(tasks), type(uint256).max);
        vm.warp(block.timestamp + 1);
    }

    function _create(address p) internal returns (uint256 id) {
        vm.prank(client);
        id = tasks.createTask(p, 100e6, block.timestamp + 3 days, 2 days, keccak256("terms"), "ipfs://terms");
    }

    function _submit(uint256 id) internal {
        vm.prank(provider);
        tasks.submit(id, keccak256("proof"), "ipfs://proof");
    }

    function testOpenAcceptApprove() public {
        uint256 id = _create(address(0));
        assertEq(usdc.balanceOf(address(tasks)), 100e6);
        vm.prank(provider);
        tasks.accept(id);
        _submit(id);
        vm.prank(client);
        tasks.approve(id);
        assertEq(usdc.balanceOf(provider), 1_100e6);
        assertEq(uint8(tasks.getTask(id).status), uint8(VelumTasks.Status.Released));
    }

    function testFeeGoesToTreasury() public {
        tasks.setFee(250);
        uint256 id = _create(provider);
        _submit(id);
        vm.prank(client);
        tasks.approve(id);
        assertEq(usdc.balanceOf(treasury), 2.5e6);
        assertEq(usdc.balanceOf(provider), 1_097.5e6);
    }

    function testSilentClientClaim() public {
        uint256 id = _create(provider);
        _submit(id);
        vm.expectRevert(VelumTasks.TooEarly.selector);
        tasks.claim(id);
        vm.warp(block.timestamp + 2 days);
        tasks.claim(id);
        assertEq(usdc.balanceOf(provider), 1_100e6);
    }

    function testCancelOpenAndExpired() public {
        uint256 id = _create(address(0));
        vm.prank(client);
        tasks.cancel(id);
        assertEq(usdc.balanceOf(client), 10_000e6);
        id = _create(provider);
        vm.prank(client);
        vm.expectRevert(VelumTasks.TooEarly.selector);
        tasks.cancel(id);
        vm.warp(block.timestamp + 3 days);
        vm.prank(client);
        tasks.cancel(id);
        assertEq(usdc.balanceOf(client), 10_000e6);
    }

    function testRejectNoDisputeRefund() public {
        uint256 id = _create(provider);
        _submit(id);
        vm.prank(client);
        tasks.reject(id, keccak256("bad"));
        assertEq(tasks.getTask(id).bond, 5e6);
        vm.expectRevert(VelumTasks.TooEarly.selector);
        tasks.refundRejected(id);
        vm.warp(block.timestamp + 48 hours);
        tasks.refundRejected(id);
        assertEq(usdc.balanceOf(client), 10_000e6);
    }

    function _dispute() internal returns (uint256 id) {
        id = _create(provider);
        _submit(id);
        vm.prank(client);
        tasks.reject(id, keccak256("bad"));
        vm.prank(provider);
        tasks.dispute(id);
        vm.warp(block.timestamp + 1);
    }

    function testDisputeProviderWins() public {
        uint256 id = _dispute();
        vm.prank(gs[0]); tasks.vote(id, true);
        vm.prank(gs[1]); tasks.vote(id, true);
        vm.prank(gs[2]); tasks.vote(id, false);
        vm.expectRevert(VelumTasks.TooEarly.selector);
        tasks.resolve(id);
        vm.warp(block.timestamp + 48 hours);
        tasks.resolve(id);
        assertEq(usdc.balanceOf(provider), 1_100e6);
        assertEq(usdc.balanceOf(client), 9_895e6);
        assertEq(usdc.balanceOf(gs[0]), 2.5e6);
        assertEq(usdc.balanceOf(gs[1]), 2.5e6);
        assertEq(usdc.balanceOf(gs[2]), 0);
        assertEq(usdc.balanceOf(address(tasks)), 0);
    }

    function testDisputeClientWins() public {
        uint256 id = _dispute();
        vm.prank(gs[0]); tasks.vote(id, false);
        vm.prank(gs[1]); tasks.vote(id, false);
        vm.prank(gs[2]); tasks.vote(id, false);
        vm.prank(gs[3]); tasks.vote(id, true);
        vm.warp(block.timestamp + 48 hours);
        tasks.resolve(id);
        assertEq(usdc.balanceOf(client), 10_000e6);
        assertEq(usdc.balanceOf(provider), 995e6);
        assertEq(usdc.balanceOf(gs[0]), 1666666);
        assertEq(usdc.balanceOf(treasury), 2);
        assertEq(usdc.balanceOf(address(tasks)), 0);
    }

    function testDisputeNoVotesSplits() public {
        uint256 id = _dispute();
        vm.warp(block.timestamp + 48 hours);
        tasks.resolve(id);
        assertEq(usdc.balanceOf(client), 9_950e6);
        assertEq(usdc.balanceOf(provider), 1_050e6);
        assertEq(usdc.balanceOf(address(tasks)), 0);
    }

    function testTieSplitsAndPaysAll() public {
        uint256 id = _dispute();
        vm.prank(gs[0]); tasks.vote(id, true);
        vm.prank(gs[1]); tasks.vote(id, false);
        vm.warp(block.timestamp + 48 hours);
        tasks.resolve(id);
        assertEq(usdc.balanceOf(gs[0]), 5e6);
        assertEq(usdc.balanceOf(gs[1]), 5e6);
        assertEq(usdc.balanceOf(address(tasks)), 0);
    }

    function testGuardianRules() public {
        uint256 id = _dispute();
        vm.prank(client);
        vm.expectRevert(VelumTasks.Unauthorized.selector);
        tasks.vote(id, false);
        address late = address(0x9999);
        velum.mint(late, 1_000_000e18);
        vm.startPrank(late);
        velum.approve(address(staking), type(uint256).max);
        staking.stake(1_000_000e18);
        vm.expectRevert(VelumTasks.NotEligible.selector);
        tasks.vote(id, true);
        vm.stopPrank();
        vm.startPrank(gs[0]);
        tasks.vote(id, true);
        vm.expectRevert(VelumTasks.Unauthorized.selector);
        tasks.vote(id, true);
        vm.stopPrank();
        vm.prank(gs[1]);
        staking.requestWithdraw(1);
        vm.prank(gs[1]);
        vm.expectRevert(VelumTasks.NotEligible.selector);
        tasks.vote(id, true);
    }

    function testStakingCooldown() public {
        vm.startPrank(gs[0]);
        staking.requestWithdraw(400_000e18);
        assertEq(staking.activeStake(gs[0]), 600_000e18);
        vm.expectRevert(VelumStaking.Cooldown.selector);
        staking.withdraw();
        vm.warp(block.timestamp + 24 hours);
        staking.withdraw();
        assertEq(velum.balanceOf(gs[0]), 1_400_000e18);
        vm.stopPrank();
    }

    function testOnlyOwnerAndCaps() public {
        vm.prank(client);
        vm.expectRevert(VelumTasks.Unauthorized.selector);
        tasks.setFee(1);
        vm.expectRevert(VelumTasks.BadParams.selector);
        tasks.setFee(2001);
        vm.prank(client);
        vm.expectRevert(VelumTasks.BadParams.selector);
        tasks.createTask(provider, 5_001e6, block.timestamp + 1 days, 1 days, 0, "");
    }
}
