// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Script, console2} from "forge-std/Script.sol";
import {VelumPay, IERC20P} from "../src/VelumPay.sol";

// forge script script/DeployPay.s.sol --rpc-url $RPC --private-key $PK --broadcast --slow
contract DeployPay is Script {
    address constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;

    function run() external {
        vm.startBroadcast();
        VelumPay pay = new VelumPay(IERC20P(USDC));
        vm.stopBroadcast();
        console2.log("VelumPay", address(pay));
    }
}
