// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/VelumStakingRewards.sol";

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

contract VelumStakingRewardsTest is Test {
    MockToken t;
    VelumStakingRewards s;
    address A = address(0xA11CE);
    address B = address(0xB0B);
    address TREASURY = address(0x7EA5);

    function setUp() public {
        vm.warp(1_800_000_000);
        t = new MockToken();
        s = new VelumStakingRewards(address(t));
        for (uint256 i; i < 3; i++) {
            address u = [A, B, TREASURY][i];
            t.mint(u, 1_000_000 ether);
            vm.prank(u);
            t.approve(address(s), type(uint256).max);
        }
    }

    function _stake(address u, uint256 a) internal { vm.prank(u); s.stake(a); }
    function _fund(uint256 a) internal { vm.prank(TREASURY); t.transfer(address(s), a); s.sync(); }
    function _solvent() internal view {
        assertGe(t.balanceOf(address(s)), s.totalStaked() + s.rewardReserve());
        assertGe(s.rewardReserve(), s.earned(A) + s.earned(B));
    }

    function test_stakeWithoutRewardsAndUnstake() public {
        _stake(A, 100 ether);
        vm.warp(block.timestamp + 1 days);
        _stake(A, 50 ether);
        assertEq(s.balanceOf(A), 150 ether);
        vm.prank(A); s.unstake(150 ether);
        assertEq(t.balanceOf(A), 1_000_000 ether);
        assertEq(s.totalStaked(), 0);
    }

    function test_streamsToSingleStaker() public {
        _stake(A, 100 ether);
        _fund(700 ether);
        assertEq(s.periodFinish(), block.timestamp + 7 days);
        vm.warp(block.timestamp + 1 days);
        assertApproxEqRel(s.earned(A), 100 ether, 1e12);
        vm.warp(block.timestamp + 30 days);
        assertApproxEqAbs(s.earned(A), 700 ether, 1e6);
        _solvent();
        vm.prank(A); s.exit();
        assertApproxEqAbs(t.balanceOf(A), 1_000_000 ether + 700 ether, 1e6);
        assertEq(s.balanceOf(A), 0);
        assertLe(t.balanceOf(address(s)), 1e6);
    }

    function test_proRataTwoStakers() public {
        _stake(A, 100 ether);
        _stake(B, 300 ether);
        _fund(400 ether);
        vm.warp(block.timestamp + 8 days);
        assertApproxEqAbs(s.earned(A), 100 ether, 1e6);
        assertApproxEqAbs(s.earned(B), 300 ether, 1e6);
        _solvent();
    }

    function test_flashStakeEarnsAlmostNothing() public {
        _stake(A, 100 ether);
        _fund(7000 ether);
        _stake(B, 100_000 ether);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(B); s.exit();
        uint256 gain = t.balanceOf(B) - 1_000_000 ether;
        assertLt(gain, 7000 ether / 160);
        _solvent();
    }

    function test_directTransferPickedUpOnNextStake() public {
        _stake(A, 100 ether);
        vm.prank(TREASURY); t.transfer(address(s), 70 ether);
        assertEq(s.pending(), 70 ether);
        _stake(B, 100 ether);
        assertEq(s.pending(), 0);
        assertEq(s.totalRewardsAdded(), 70 ether);
        assertEq(s.balanceOf(B), 100 ether);
    }

    function test_rewardsWithNoStakersRollOver() public {
        _fund(700 ether);
        vm.warp(block.timestamp + 3 days);
        assertApproxEqAbs(s.pending(), 300 ether, 1e6);
        _stake(A, 10 ether);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(s.earned(A), 700 ether, 2e6);
        _solvent();
    }

    function test_topUpMidStreamExtends() public {
        _stake(A, 100 ether);
        _fund(700 ether);
        vm.warp(block.timestamp + 3 days);
        vm.prank(TREASURY); s.addRewards(400 ether);
        assertEq(s.periodFinish(), block.timestamp + 7 days);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(s.earned(A), 1100 ether, 2e6);
        _solvent();
    }

    function test_cannotUnstakeMoreOrTakeOthers() public {
        _stake(A, 100 ether);
        _fund(100 ether);
        vm.prank(B);
        vm.expectRevert(VelumStakingRewards.TooMuch.selector);
        s.unstake(1);
        vm.prank(A);
        vm.expectRevert(VelumStakingRewards.TooMuch.selector);
        s.unstake(101 ether);
        vm.prank(B);
        assertEq(s.claim(), 0);
    }

    function testFuzz_solvency(uint96 a, uint96 b, uint96 r, uint32 dt1, uint32 dt2) public {
        a = uint96(bound(a, 1, 500_000 ether));
        b = uint96(bound(b, 1, 500_000 ether));
        r = uint96(bound(r, 1 ether, 500_000 ether));
        _stake(A, a);
        _fund(r);
        vm.warp(block.timestamp + bound(dt1, 0, 20 days));
        _stake(B, b);
        vm.warp(block.timestamp + bound(dt2, 0, 20 days));
        _solvent();
        vm.prank(A); s.exit();
        vm.prank(B); s.exit();
        assertEq(s.totalStaked(), 0);
        assertGe(t.balanceOf(address(s)), s.rewardReserve());
        assertLe(t.balanceOf(A) + t.balanceOf(B), 2_000_000 ether + uint256(r));
    }
}

interface IERC20Full { function balanceOf(address) external view returns (uint256); function approve(address, uint256) external returns (bool); }

contract VelumStakingRewardsForkTest is Test {
    address constant VELUM = 0x342e41d710b7e03A18CBe0feADB356884a673A0F;

    function test_realVelumStakeFundExit() public {
        vm.createSelectFork(vm.envOr("FORK_RPC", string("https://rpc.montramarkets.xyz")));
        VelumStakingRewards s = new VelumStakingRewards(VELUM);
        address u = address(0xA11CE);
        deal(VELUM, u, 2_000_000 ether);
        deal(VELUM, address(this), 70_000 ether);
        vm.startPrank(u);
        IERC20Full(VELUM).approve(address(s), type(uint256).max);
        s.stake(1_000_000 ether);
        vm.stopPrank();
        IERC20Full(VELUM).approve(address(s), type(uint256).max);
        s.addRewards(70_000 ether);
        vm.warp(block.timestamp + 8 days);
        vm.prank(u); s.exit();
        assertApproxEqAbs(IERC20Full(VELUM).balanceOf(u), 2_070_000 ether, 1e6);
    }
}
