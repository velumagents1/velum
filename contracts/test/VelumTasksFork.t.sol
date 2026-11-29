// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {VelumTasks, IERC20T, IStaking} from "../src/VelumTasks.sol";
import {VelumStaking, IERC20Min} from "../src/VelumStaking.sol";

interface IUSDC {
    function balanceOf(address) external view returns (uint256);
    function nonces(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

// forge test --match-contract VelumTasksFork --fork-url https://rpc.elysium.kinetiq.xyz --evm-version cancun
contract VelumTasksForkTest is Test {
    address constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address constant VELUM = 0x342e41d710b7e03A18CBe0feADB356884a673A0F;

    function testRealUsdcPermitFlow() public {
        if (block.chainid != 99901) return;
        VelumStaking staking = new VelumStaking(IERC20Min(VELUM));
        VelumTasks tasks = new VelumTasks(IERC20T(USDC), IStaking(address(staking)), address(0x7E));
        (address client, uint256 pk) = makeAddrAndKey("client");
        address provider = makeAddr("provider");
        deal(USDC, client, 100e6);
        assertEq(IUSDC(USDC).balanceOf(client), 100e6);

        uint256 amount = 25e6;
        uint256 dl = block.timestamp + 1 hours;
        bytes32 structHash = keccak256(abi.encode(
            keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
            client, address(tasks), amount, IUSDC(USDC).nonces(client), dl));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", IUSDC(USDC).DOMAIN_SEPARATOR(), structHash)));
        vm.prank(client);
        uint256 id = tasks.createTaskWithPermit(provider, amount, block.timestamp + 1 days, 1 days, keccak256("t"), "brief", dl, v, r, s);
        assertEq(IUSDC(USDC).balanceOf(address(tasks)), amount);

        vm.prank(provider);
        tasks.submit(id, keccak256("p"), "https://example.com/out");
        vm.prank(client);
        tasks.approve(id);
        assertEq(IUSDC(USDC).balanceOf(provider), amount);
        assertEq(IUSDC(USDC).balanceOf(address(tasks)), 0);

        deal(VELUM, provider, 2_000_000e18);
        vm.startPrank(provider);
        (bool ok,) = VELUM.call(abi.encodeWithSignature("approve(address,uint256)", address(staking), type(uint256).max));
        assertTrue(ok);
        staking.stake(1_000_000e18);
        vm.stopPrank();
        assertEq(staking.activeStake(provider), 1_000_000e18);
    }
}
