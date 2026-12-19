// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentSmartAccountFactory} from "../src/AgentSmartAccountFactory.sol";
import {ChainlinkPriceAdapter} from "../src/ChainlinkPriceAdapter.sol";
import {MockAggregatorV3} from "../src/MockAggregatorV3.sol";
import {MockERC20} from "../src/MockERC20.sol";

interface IBroadcastVm {
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @notice Deploys mocks, the price adapter, and the account factory.
/// Refuses every chain except Robinhood Chain testnet (46630).
/// Real-money mainnet (4663) is intentionally unsupported by this script.
contract DeployTestnet {
    IBroadcastVm internal constant vm = IBroadcastVm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    /// @dev Canonical EntryPoint v0.7, listed by Pimlico and Alchemy for chain 46630.
    address public constant ENTRY_POINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    function run() external {
        require(block.chainid == 46630, "Robinhood Chain testnet only (46630)");
        vm.startBroadcast();
        new MockERC20("vhand Mock USD", "mUSD", 6);
        new MockERC20("vhand Mock Ether", "mETH", 18);
        new MockERC20("vhand Mock Apple", "mAAPL", 18);
        new MockERC20("vhand Mock Tesla", "mTSLA", 18);
        MockAggregatorV3 btc = new MockAggregatorV3(8, "MOCK BTC / USD");
        btc.setRound(1, 100_000e8, block.timestamp, 1);
        MockAggregatorV3 aapl = new MockAggregatorV3(8, "MOCK AAPL / USD");
        aapl.setRound(1, 220e8, block.timestamp, 1);
        new ChainlinkPriceAdapter(1 hours);
        new AgentSmartAccountFactory();
        vm.stopBroadcast();
    }
}
