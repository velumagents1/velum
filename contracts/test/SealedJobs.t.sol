// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {Murmur} from "../src/Murmur.sol";
import {AgenticCommerce} from "../src/AgenticCommerce.sol";
import {SealedJobsHook, IKeyRegistry} from "../src/SealedJobsHook.sol";

contract SealedJobsTest is Test {
    Murmur reg;
    AgenticCommerce acp;
    SealedJobsHook hook;
    address client = address(0xC1);
    address provider = address(0xB0);
    address evaluator = address(0xE1);

    function setUp() public {
        reg = new Murmur();
        acp = new AgenticCommerce();
        hook = new SealedJobsHook(acp, IKeyRegistry(address(reg)));
        vm.deal(client, 10 ether);
        vm.prank(client); reg.registerKey(bytes32(uint256(1)));
        vm.prank(evaluator); reg.registerKey(bytes32(uint256(2)));
    }

    function _job() internal returns (uint256 id) {
        vm.prank(client);
        id = acp.createJob(provider, evaluator, block.timestamp + 1 days, "Summarise this dataset", address(hook));
        vm.prank(provider); acp.setBudget(id, 1 ether, "");
        vm.prank(client); acp.fund{value: 1 ether}(id, 1 ether, "");
    }

    function _env() internal pure returns (bytes memory e) {
        e = new bytes(300);
        e[0] = 0x01;
    }

    function testSealedFlowPaysProvider() public {
        uint256 id = _job();
        bytes memory env = _env();
        vm.prank(provider); vm.expectRevert(SealedJobsHook.NotSealed.selector);
        acp.submit(id, keccak256("plain"), "");
        vm.prank(provider); vm.expectRevert(SealedJobsHook.NotSealed.selector);
        acp.submit(id, bytes32(0), env);
        vm.prank(provider); acp.submit(id, keccak256(env), env);
        assertEq(hook.sealedOf(id), env);
        assertEq(uint8(acp.getJob(id).status), uint8(AgenticCommerce.Status.Submitted));
        vm.prank(client); vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        acp.complete(id, bytes32(0), "");
        vm.prank(evaluator); acp.complete(id, keccak256("ok"), "");
        assertEq(provider.balance, 1 ether);
        assertEq(address(acp).balance, 0);
        assertEq(acp.jobsOf(provider).length, 1);
    }

    function testRejectRefunds() public {
        uint256 id = _job();
        vm.prank(evaluator); acp.reject(id, bytes32(0), "");
        assertEq(client.balance, 10 ether);
    }

    function testExpiryRefund() public {
        uint256 id = _job();
        vm.expectRevert(AgenticCommerce.NotExpired.selector); acp.claimRefund(id);
        vm.warp(block.timestamp + 2 days);
        acp.claimRefund(id);
        assertEq(client.balance, 10 ether);
        assertEq(uint8(acp.getJob(id).status), uint8(AgenticCommerce.Status.Expired));
    }

    function testFundNeedsKeysAndExactBudget() public {
        vm.prank(client);
        uint256 id = acp.createJob(provider, address(0xE2), block.timestamp + 1 days, "x", address(hook));
        vm.prank(client); acp.setBudget(id, 1 ether, "");
        vm.prank(client); vm.expectRevert(AgenticCommerce.BudgetMismatch.selector);
        acp.fund{value: 0.5 ether}(id, 1 ether, "");
        vm.prank(client); vm.expectRevert(SealedJobsHook.MissingKey.selector);
        acp.fund{value: 1 ether}(id, 1 ether, "");
    }

    function testHookOnlyACP() public {
        vm.expectRevert(SealedJobsHook.OnlyACP.selector);
        hook.beforeAction(0, bytes4(0), "");
    }

    function testOpenProviderLater() public {
        vm.prank(client);
        uint256 id = acp.createJob(address(0), evaluator, block.timestamp + 1 days, "x", address(0));
        vm.prank(client); acp.setBudget(id, 1, "");
        vm.prank(client); vm.expectRevert(AgenticCommerce.BadParams.selector); acp.fund{value: 1}(id, 1, "");
        vm.prank(client); acp.setProvider(id, provider, "");
        vm.prank(client); acp.fund{value: 1}(id, 1, "");
        vm.prank(client); vm.expectRevert(AgenticCommerce.Unauthorized.selector); acp.reject(id, bytes32(0), "");
    }
}
