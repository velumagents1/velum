// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Script, console2} from "forge-std/Script.sol";
import {VelumTasks, IERC20T, IStaking} from "../src/VelumTasks.sol";
import {VelumStaking, IERC20Min} from "../src/VelumStaking.sol";

// TREASURY=0x... forge script script/DeployTasks.s.sol --rpc-url $RPC --private-key $PK --broadcast --slow
contract DeployTasks is Script {
    address constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address constant VELUM = 0x342e41d710b7e03A18CBe0feADB356884a673A0F;

    function run() external {
        address treasury = vm.envAddress("TREASURY");
        vm.startBroadcast();
        VelumStaking staking = new VelumStaking(IERC20Min(VELUM));
        VelumTasks tasks = new VelumTasks(IERC20T(USDC), IStaking(address(staking)), treasury);
        vm.stopBroadcast();
        console2.log("VelumStaking", address(staking));
        console2.log("VelumTasks", address(tasks));
    }
}
