// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {VelumPay, IERC20P} from "../src/VelumPay.sol";

interface IUSDCx {
    function balanceOf(address) external view returns (uint256);
    function nonces(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function approve(address, uint256) external returns (bool);
}

contract PermitToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function permit(address o, address s, uint256 v, uint256, uint8, bytes32, bytes32) external { allowance[o][s] = v; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract VelumPayTest is Test {
    PermitToken t;
    VelumPay pay;
    address payer;
    uint256 pk;
    address to = address(0xBEEF);

    function setUp() public {
        vm.warp(1_000_000);
        t = new PermitToken();
        pay = new VelumPay(IERC20P(address(t)));
        (payer, pk) = makeAddrAndKey("payer");
        t.mint(payer, 100e6);
    }

    function _sign(address from, address dst, uint256 v, uint256 a, uint256 b, bytes32 n) internal view returns (uint8, bytes32, bytes32) {
        bytes32 h = keccak256(abi.encode(pay.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), from, dst, v, a, b, n));
        return vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", pay.DOMAIN_SEPARATOR(), h)));
    }

    function testPayAndReplay() public {
        vm.prank(payer); t.approve(address(pay), type(uint256).max);
        (uint8 v, bytes32 r, bytes32 s) = _sign(payer, to, 1e6, 0, block.timestamp + 60, bytes32("n1"));
        vm.prank(address(0xF00));
        pay.transferWithAuthorization(payer, to, 1e6, 0, block.timestamp + 60, bytes32("n1"), v, r, s);
        assertEq(t.balanceOf(to), 1e6);
        assertTrue(pay.authorizationState(payer, bytes32("n1")));
        vm.expectRevert(VelumPay.Used.selector);
        pay.transferWithAuthorization(payer, to, 1e6, 0, block.timestamp + 60, bytes32("n1"), v, r, s);
    }

    function testTamperedRecipientFails() public {
        vm.prank(payer); t.approve(address(pay), type(uint256).max);
        (uint8 v, bytes32 r, bytes32 s) = _sign(payer, to, 1e6, 0, block.timestamp + 60, bytes32("n"));
        vm.expectRevert(VelumPay.BadSignature.selector);
        pay.transferWithAuthorization(payer, address(0xBAD), 1e6, 0, block.timestamp + 60, bytes32("n"), v, r, s);
        vm.expectRevert(VelumPay.BadSignature.selector);
        pay.transferWithAuthorization(payer, to, 2e6, 0, block.timestamp + 60, bytes32("n"), v, r, s);
    }

    function testWindow() public {
        vm.prank(payer); t.approve(address(pay), type(uint256).max);
        (uint8 v, bytes32 r, bytes32 s) = _sign(payer, to, 1e6, block.timestamp + 10, block.timestamp + 60, bytes32("n"));
        vm.expectRevert(VelumPay.NotYetValid.selector);
        pay.transferWithAuthorization(payer, to, 1e6, block.timestamp + 10, block.timestamp + 60, bytes32("n"), v, r, s);
        uint256 b = block.timestamp + 60;
        vm.warp(b);
        vm.expectRevert(VelumPay.Expired.selector);
        pay.transferWithAuthorization(payer, to, 1e6, b - 50, b, bytes32("n"), v, r, s);
    }

    function testCancel() public {
        bytes32 h = keccak256(abi.encode(pay.CANCEL_AUTHORIZATION_TYPEHASH(), payer, bytes32("n")));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", pay.DOMAIN_SEPARATOR(), h)));
        pay.cancelAuthorization(payer, bytes32("n"), v, r, s);
        (v, r, s) = _sign(payer, to, 1e6, 0, block.timestamp + 60, bytes32("n"));
        vm.prank(payer); t.approve(address(pay), type(uint256).max);
        vm.expectRevert(VelumPay.Used.selector);
        pay.transferWithAuthorization(payer, to, 1e6, 0, block.timestamp + 60, bytes32("n"), v, r, s);
    }

    // forge test --match-test testFork --fork-url https://rpc.elysium.kinetiq.xyz --evm-version cancun
    function testForkRealUsdcPermitAndPay() public {
        address USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
        if (block.chainid != 99901) return;
        VelumPay p = new VelumPay(IERC20P(USDC));
        pay = p;
        deal(USDC, payer, 10e6);
        uint256 dl = block.timestamp + 1 hours;
        bytes32 ph = keccak256(abi.encode(
            keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
            payer, address(p), type(uint256).max, IUSDCx(USDC).nonces(payer), dl));
        (uint8 pv, bytes32 pr, bytes32 ps) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", IUSDCx(USDC).DOMAIN_SEPARATOR(), ph)));
        (uint8 v, bytes32 r, bytes32 s) = _sign(payer, to, 1e4, 0, dl, bytes32("a"));
        vm.prank(address(0xF00));
        p.permitAndTransfer(VelumPay.Permit(type(uint256).max, dl, pv, pr, ps), VelumPay.Authorization(payer, to, 1e4, 0, dl, bytes32("a"), v, r, s));
        assertEq(IUSDCx(USDC).balanceOf(to), 1e4);
        (v, r, s) = _sign(payer, to, 2e4, 0, dl, bytes32("b"));
        p.transferWithAuthorization(payer, to, 2e4, 0, dl, bytes32("b"), v, r, s);
        assertEq(IUSDCx(USDC).balanceOf(to), 3e4);
        assertEq(IUSDCx(USDC).balanceOf(payer), 10e6 - 3e4);
    }
}
