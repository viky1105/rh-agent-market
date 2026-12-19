// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentSmartAccount} from "../src/AgentSmartAccount.sol";
import {AgentSmartAccountFactory} from "../src/AgentSmartAccountFactory.sol";
import {ChainlinkPriceAdapter} from "../src/ChainlinkPriceAdapter.sol";
import {MockAggregatorV3} from "../src/MockAggregatorV3.sol";
import {MockERC20} from "../src/MockERC20.sol";
import {DeployTestnet} from "../script/DeployTestnet.s.sol";

interface Vm {
    function prank(address msgSender) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function warp(uint256 newTimestamp) external;
    function deal(address account, uint256 newBalance) external;
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external pure returns (address);
    function expectRevert() external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
}

contract MockRouter {
    event Pinged(uint256 amount);

    function ping(uint256 amount) external {
        emit Pinged(amount);
    }
}

contract MockEntryPoint {
    function validate(
        AgentSmartAccount account,
        AgentSmartAccount.PackedUserOperation calldata userOp,
        bytes32 userOpHash
    ) external returns (uint256) {
        return account.validateUserOp(userOp, userOpHash, 0);
    }

    function executeFromEntry(AgentSmartAccount account, address target, uint256 value, bytes calldata data) external {
        account.execute(target, value, data);
    }

    function tradeFromEntry(
        AgentSmartAccount account,
        address token,
        address router,
        uint256 spendAmount,
        uint16 allocationBps,
        uint8 leverage,
        bytes calldata routerData
    ) external {
        account.trade(token, router, spendAmount, allocationBps, leverage, routerData);
    }
}

contract VireoContractsTest {
    Vm internal constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    uint256 internal ownerKey = 0xA11CE;
    address internal owner;
    address internal session;
    MockEntryPoint internal entryPoint;
    AgentSmartAccount internal account;
    MockERC20 internal token;
    MockRouter internal router;

    function setUp() public {
        owner = vm.addr(ownerKey);
        session = vm.addr(0xBEEF);
        entryPoint = new MockEntryPoint();
        account = new AgentSmartAccount(owner, address(entryPoint));
        token = new MockERC20("Mock USD", "mUSD", 6);
        router = new MockRouter();
        token.mint(address(account), 1_000_000e6);
        vm.deal(address(account), 5 ether);
        vm.prank(owner);
        address[] memory assets = new address[](1);
        assets[0] = address(token);
        address[] memory targets = new address[](1);
        targets[0] = address(router);
        account.addSessionKey(
            session,
            uint48(block.timestamp),
            uint48(block.timestamp + 1 days),
            100e6,
            150e6,
            5_000,
            2,
            assets,
            targets
        );
    }

    function testOwnerCanWithdrawEthAndToken() public {
        address payable recipient = payable(address(0x1234));
        vm.prank(owner);
        account.withdrawETH(recipient, 1 ether);
        require(recipient.balance == 1 ether, "eth");
        vm.prank(owner);
        account.withdrawToken(address(token), recipient, 25e6);
        require(token.balanceOf(recipient) == 25e6, "token");
    }

    function testSessionCannotWithdrawEth() public {
        vm.expectRevert(AgentSmartAccount.Unauthorized.selector);
        vm.prank(session);
        account.withdrawETH(payable(session), 1 ether);
    }

    function testSessionCannotWithdrawToken() public {
        vm.expectRevert(AgentSmartAccount.Unauthorized.selector);
        vm.prank(session);
        account.withdrawToken(address(token), session, 1);
    }

    function testSessionExecuteCannotSendValueOrCallSelf() public {
        vm.expectRevert(AgentSmartAccount.ValueNotAllowed.selector);
        vm.prank(session);
        account.execute(address(router), 1, "");

        vm.expectRevert(AgentSmartAccount.SelfCallBlocked.selector);
        vm.prank(session);
        account.execute(address(account), 0, abi.encodeWithSelector(account.withdrawETH.selector, session, 1));
    }

    function testSessionExecuteIsNotAGeneralCall() public {
        vm.expectRevert(AgentSmartAccount.WithdrawalBlocked.selector);
        vm.prank(session);
        account.execute(address(token), 0, abi.encodeWithSelector(token.transfer.selector, session, 1));
    }

    function testSessionTradeRespectsAllowlistAndCaps() public {
        vm.prank(session);
        account.trade(address(token), address(router), 40e6, 2_000, 1, abi.encodeWithSelector(MockRouter.ping.selector, 40e6));
        require(token.allowance(address(account), address(router)) == 40e6, "allowance");

        vm.expectRevert(AgentSmartAccount.TradeTooLarge.selector);
        vm.prank(session);
        account.trade(address(token), address(router), 101e6, 100, 1, "");

        vm.prank(session);
        account.trade(address(token), address(router), 100e6, 100, 1, "");
        vm.expectRevert(AgentSmartAccount.DailySpendExceeded.selector);
        vm.prank(session);
        account.trade(address(token), address(router), 20e6, 100, 1, "");

        vm.expectRevert(AgentSmartAccount.AllocationExceeded.selector);
        vm.prank(session);
        account.trade(address(token), address(router), 10e6, 5_001, 1, "");

        vm.expectRevert(AgentSmartAccount.LeverageExceeded.selector);
        vm.prank(session);
        account.trade(address(token), address(router), 10e6, 100, 3, "");
    }

    function testDailySpendResetsNextDay() public {
        vm.prank(session);
        account.trade(address(token), address(router), 100e6, 100, 1, "");
        vm.expectRevert(AgentSmartAccount.DailySpendExceeded.selector);
        vm.prank(session);
        account.trade(address(token), address(router), 60e6, 100, 1, "");

        vm.warp(block.timestamp + 1 days);
        vm.prank(session);
        account.trade(address(token), address(router), 60e6, 100, 1, "");
    }

    function testExpiryAndRevocation() public {
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(AgentSmartAccount.SessionExpired.selector);
        vm.prank(session);
        account.trade(address(token), address(router), 1e6, 100, 1, "");

        // Fresh account so revocation is not confused with expiry.
        AgentSmartAccount fresh = new AgentSmartAccount(owner, address(entryPoint));
        token.mint(address(fresh), 10e6);
        vm.prank(owner);
        address[] memory assets = new address[](1);
        assets[0] = address(token);
        address[] memory targets = new address[](1);
        targets[0] = address(router);
        fresh.addSessionKey(session, 0, 0, 10e6, 10e6, 10_000, 1, assets, targets);
        vm.prank(owner);
        fresh.revokeSessionKey(session);
        vm.expectRevert(AgentSmartAccount.SessionRevoked.selector);
        vm.prank(session);
        fresh.trade(address(token), address(router), 1e6, 100, 1, "");
    }

    function testUnapprovedAssetAndTargetAndTransferSelector() public {
        MockERC20 other = new MockERC20("Other", "OTH", 18);
        vm.expectRevert(AgentSmartAccount.AssetNotApproved.selector);
        vm.prank(session);
        account.trade(address(other), address(router), 1e6, 100, 1, "");

        MockRouter stranger = new MockRouter();
        vm.expectRevert(AgentSmartAccount.TargetNotApproved.selector);
        vm.prank(session);
        account.trade(address(token), address(stranger), 1e6, 100, 1, "");

        vm.expectRevert(AgentSmartAccount.WithdrawalBlocked.selector);
        vm.prank(session);
        account.trade(
            address(token),
            address(router),
            1e6,
            100,
            1,
            abi.encodeWithSelector(token.transfer.selector, session, 1)
        );
    }

    function testValidateUserOpOwnerAndSessionAndOutsider() public {
        bytes32 hash = keccak256("owner-op");
        bytes memory signature = _sign(ownerKey, hash);
        uint256 validation = entryPoint.validate(account, _op(signature), hash);
        require(validation == 0, "owner validation");

        bytes32 sessionHash = keccak256("session-op");
        bytes memory sessionSig = _sign(0xBEEF, sessionHash);
        uint256 packed = entryPoint.validate(account, _op(sessionSig), sessionHash);
        uint48 validAfter = uint48(packed);
        uint48 validUntil = uint48(packed >> 48);
        require(validAfter == uint48(block.timestamp), "validAfter");
        require(validUntil == uint48(block.timestamp + 1 days), "validUntil");

        vm.expectRevert(AgentSmartAccount.Unauthorized.selector);
        vm.prank(address(0x999));
        account.validateUserOp(_op(signature), hash, 0);

        vm.prank(owner);
        account.revokeSessionKey(session);
        vm.expectRevert(AgentSmartAccount.SessionRevoked.selector);
        entryPoint.validate(account, _op(sessionSig), sessionHash);
    }

    function testEntryPointTradeUsesValidatedSession() public {
        bytes32 hash = keccak256("trade-op");
        entryPoint.validate(account, _op(_sign(0xBEEF, hash)), hash);
        entryPoint.tradeFromEntry(account, address(token), address(router), 5e6, 100, 1, "");
        require(token.allowance(address(account), address(router)) == 5e6, "entry trade");
    }

    function testFactoryPredictMatchesCreate() public {
        AgentSmartAccountFactory factory = new AgentSmartAccountFactory();
        bytes32 salt = bytes32(uint256(46630));
        address predicted = factory.predict(owner, salt, address(entryPoint));
        AgentSmartAccount created = factory.createAccount(owner, salt, address(entryPoint));
        require(address(created) == predicted, "predict");
        require(created.owner() == owner, "owner");
        AgentSmartAccount again = factory.createAccount(owner, salt, address(entryPoint));
        require(address(again) == predicted, "idempotent");
    }

    function testDeployScriptRefusesNonTestnet() public {
        DeployTestnet script = new DeployTestnet();
        vm.expectRevert(bytes("Robinhood Chain testnet only (46630)"));
        script.run();
    }

    function testPriceAdapterAcceptsFreshNormalizedAnswer() public {
        vm.warp(1_700_000_000);
        ChainlinkPriceAdapter adapter = new ChainlinkPriceAdapter(1 hours);
        MockAggregatorV3 feed = new MockAggregatorV3(8, "BTC");
        feed.setRound(4, 64_000e8, block.timestamp, 4);
        (uint256 price, uint8 decimals, uint256 updatedAt) = adapter.getNormalizedPrice(address(feed));
        require(price == 64_000e8, "price8");
        require(decimals == 8, "decimals");
        require(updatedAt == block.timestamp, "time");

        MockAggregatorV3 fine = new MockAggregatorV3(18, "ETH");
        fine.setRound(2, 2_000e18, block.timestamp - 10, 2);
        (uint256 normalized,,) = adapter.getNormalizedPrice(address(fine));
        require(normalized == 2_000e8, "scaled");
    }

    function testPriceAdapterRejectsStaleZeroNegativeAndIncomplete() public {
        vm.warp(1_700_000_000);
        ChainlinkPriceAdapter adapter = new ChainlinkPriceAdapter(1 hours);
        MockAggregatorV3 feed = new MockAggregatorV3(8, "BTC");

        feed.setRound(1, 1e8, block.timestamp - 2 hours, 1);
        vm.expectRevert(
            abi.encodeWithSelector(ChainlinkPriceAdapter.StalePrice.selector, block.timestamp - 2 hours, block.timestamp)
        );
        adapter.getNormalizedPrice(address(feed));

        feed.setRound(1, 0, block.timestamp, 1);
        vm.expectRevert(ChainlinkPriceAdapter.InvalidPrice.selector);
        adapter.getNormalizedPrice(address(feed));

        feed.setRound(1, -5, block.timestamp, 1);
        vm.expectRevert(ChainlinkPriceAdapter.InvalidPrice.selector);
        adapter.getNormalizedPrice(address(feed));

        feed.setRound(5, 1e8, block.timestamp, 4);
        vm.expectRevert(abi.encodeWithSelector(ChainlinkPriceAdapter.IncompleteRound.selector, uint80(5), uint80(4)));
        adapter.getNormalizedPrice(address(feed));

        feed.setRound(1, 1e8, 0, 1);
        vm.expectRevert(abi.encodeWithSelector(ChainlinkPriceAdapter.StalePrice.selector, uint256(0), block.timestamp));
        adapter.getNormalizedPrice(address(feed));

        vm.expectRevert(ChainlinkPriceAdapter.InvalidFeed.selector);
        adapter.getNormalizedPrice(address(0));
    }

    function _op(bytes memory signature) internal view returns (AgentSmartAccount.PackedUserOperation memory op) {
        op.sender = address(account);
        op.signature = signature;
    }

    function _sign(uint256 key, bytes32 hash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, hash);
        return abi.encodePacked(r, s, v);
    }
}
