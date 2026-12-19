// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AggregatorV3Interface} from "./interfaces/Interfaces.sol";

/// @title ChainlinkPriceAdapter
/// @notice Validates an AggregatorV3 answer before any strategy can use it.
/// Checks the feed address, a positive answer, decimals, the round timestamp,
/// staleness, and that the round is complete.
contract ChainlinkPriceAdapter {
    uint256 public immutable maxStaleSeconds;
    uint8 public constant NORMALIZED_DECIMALS = 8;

    error InvalidFeed();
    error InvalidPrice();
    error StalePrice(uint256 updatedAt, uint256 currentTime);
    error IncompleteRound(uint80 roundId, uint80 answeredInRound);

    constructor(uint256 maxStaleSeconds_) {
        if (maxStaleSeconds_ == 0 || maxStaleSeconds_ > 7 days) revert InvalidFeed();
        maxStaleSeconds = maxStaleSeconds_;
    }

    function getNormalizedPrice(address feed)
        external
        view
        returns (uint256 price, uint8 decimals, uint256 updatedAt)
    {
        if (feed == address(0)) revert InvalidFeed();
        AggregatorV3Interface oracle = AggregatorV3Interface(feed);
        (uint80 roundId, int256 answer, , uint256 updatedAt_, uint80 answeredInRound) = oracle.latestRoundData();
        if (answer <= 0) revert InvalidPrice();
        if (updatedAt_ == 0 || updatedAt_ > block.timestamp || block.timestamp - updatedAt_ > maxStaleSeconds) {
            revert StalePrice(updatedAt_, block.timestamp);
        }
        if (answeredInRound < roundId) revert IncompleteRound(roundId, answeredInRound);
        uint8 feedDecimals = oracle.decimals();
        return (_scale(uint256(answer), feedDecimals, NORMALIZED_DECIMALS), NORMALIZED_DECIMALS, updatedAt_);
    }

    function _scale(uint256 value, uint8 fromDecimals, uint8 toDecimals) internal pure returns (uint256) {
        if (fromDecimals == toDecimals) return value;
        if (fromDecimals < toDecimals) {
            return value * (10 ** (toDecimals - fromDecimals));
        }
        return value / (10 ** (fromDecimals - toDecimals));
    }
}
