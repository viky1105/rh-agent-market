// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "./lib/ECDSA.sol";
import {IERC20} from "./interfaces/Interfaces.sol";

/// @title AgentSmartAccount
/// @notice ERC-4337 compatible account with owner control and session keys.
///
/// Session keys may trade only through `trade`: an allowlisted token is
/// approved to an allowlisted router, up to a per-trade and daily cap.
/// They cannot send ETH, call this account, or invoke token transfer
/// selectors. `withdrawETH` and `withdrawToken` are owner-only, so an agent
/// can never withdraw the user's funds.
contract AgentSmartAccount {
    struct SessionKey {
        address key;
        uint48 validAfter;
        uint48 validUntil;
        uint256 maxTradeSize;
        uint256 maxDailySpend;
        uint256 spentToday;
        uint32 spentDay;
        uint16 maxAllocationBps;
        uint8 maxLeverage;
        bool active;
        bool revoked;
    }

    /// @dev Mirrors the PackedUserOperation used by EntryPoint v0.7.
    struct PackedUserOperation {
        address sender;
        uint256 nonce;
        bytes initCode;
        bytes callData;
        bytes32 accountGasLimits;
        uint256 preVerificationGas;
        bytes32 gasFees;
        bytes paymasterAndData;
        bytes signature;
    }

    address public owner;
    address public immutable entryPoint;
    address public validatedSigner;

    mapping(address => SessionKey) private _sessions;
    mapping(address => mapping(address => bool)) public approvedAsset;
    mapping(address => mapping(address => bool)) public approvedTarget;

    error Unauthorized();
    error SessionInactive();
    error SessionRevoked();
    error SessionExpired();
    error WithdrawalBlocked();
    error AssetNotApproved();
    error TargetNotApproved();
    error TradeTooLarge();
    error DailySpendExceeded();
    error AllocationExceeded();
    error LeverageExceeded();
    error ValueNotAllowed();
    error SelfCallBlocked();

    event SessionKeyAdded(address indexed key, uint48 validUntil);
    event SessionKeyRevoked(address indexed key);
    event TradeExecuted(address indexed signer, address indexed token, address indexed router, uint256 spendAmount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);

    bytes4 private constant TRANSFER = 0xa9059cbb;
    bytes4 private constant TRANSFER_FROM = 0x23b872dd;

    constructor(address owner_, address entryPoint_) {
        if (owner_ == address(0) || entryPoint_ == address(0)) revert Unauthorized();
        owner = owner_;
        entryPoint = entryPoint_;
    }

    receive() external payable {}

    function sessionKeys(address key)
        external
        view
        returns (
            address session,
            uint48 validAfter,
            uint48 validUntil,
            uint256 maxTradeSize,
            uint256 maxDailySpend,
            uint256 spentToday,
            uint16 maxAllocationBps,
            uint8 maxLeverage,
            bool active,
            bool revoked
        )
    {
        SessionKey storage stored = _sessions[key];
        return (
            stored.key,
            stored.validAfter,
            stored.validUntil,
            stored.maxTradeSize,
            stored.maxDailySpend,
            stored.spentToday,
            stored.maxAllocationBps,
            stored.maxLeverage,
            stored.active,
            stored.revoked
        );
    }

    function addSessionKey(
        address key,
        uint48 validAfter,
        uint48 validUntil,
        uint256 maxTradeSize,
        uint256 maxDailySpend,
        uint16 maxAllocationBps,
        uint8 maxLeverage,
        address[] calldata assets,
        address[] calldata targets
    ) external {
        if (msg.sender != owner) revert Unauthorized();
        if (key == address(0) || key == owner || key == address(this)) revert Unauthorized();
        if (maxAllocationBps > 10_000) revert AllocationExceeded();
        if (maxLeverage == 0 || maxLeverage > 20) revert LeverageExceeded();
        SessionKey storage session = _sessions[key];
        session.key = key;
        session.validAfter = validAfter;
        session.validUntil = validUntil;
        session.maxTradeSize = maxTradeSize;
        session.maxDailySpend = maxDailySpend;
        session.spentToday = 0;
        session.spentDay = uint32(block.timestamp / 1 days);
        session.maxAllocationBps = maxAllocationBps;
        session.maxLeverage = maxLeverage;
        session.active = true;
        session.revoked = false;
        for (uint256 i = 0; i < assets.length; i++) {
            approvedAsset[key][assets[i]] = true;
        }
        for (uint256 i = 0; i < targets.length; i++) {
            if (targets[i] == address(this)) revert SelfCallBlocked();
            approvedTarget[key][targets[i]] = true;
        }
        emit SessionKeyAdded(key, validUntil);
    }

    function revokeSessionKey(address key) external {
        if (msg.sender != owner) revert Unauthorized();
        SessionKey storage session = _sessions[key];
        if (!session.active) revert SessionInactive();
        session.revoked = true;
        emit SessionKeyRevoked(key);
    }

    function withdrawETH(address payable to, uint256 amount) external {
        if (msg.sender != owner) revert Unauthorized();
        if (to == address(0)) revert Unauthorized();
        (bool ok,) = to.call{value: amount}("");
        require(ok, "ETH_WITHDRAW_FAILED");
        emit Withdrawn(address(0), to, amount);
    }

    function withdrawToken(address token, address to, uint256 amount) external {
        if (msg.sender != owner) revert Unauthorized();
        if (to == address(0) || token == address(0)) revert Unauthorized();
        require(IERC20(token).transfer(to, amount), "TOKEN_WITHDRAW_FAILED");
        emit Withdrawn(token, to, amount);
    }

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        returns (uint256 validationData)
    {
        if (msg.sender != entryPoint) revert Unauthorized();
        if (userOp.sender != address(this)) revert Unauthorized();
        address signer = ECDSA.recover(userOpHash, userOp.signature);
        if (signer == address(0)) revert Unauthorized();
        if (signer == owner) {
            validatedSigner = owner;
            _prefund(missingAccountFunds);
            return 0;
        }
        _requireLive(signer);
        validatedSigner = signer;
        _prefund(missingAccountFunds);
        SessionKey storage session = _sessions[signer];
        // authorizer = 0 (valid), validUntil in bits 48..95, validAfter in bits 0..47.
        return (uint256(session.validUntil) << 48) | uint256(session.validAfter);
    }

    /// @notice Owner execution, or an EntryPoint execution that was just validated.
    /// Session keys are rejected: they must use `trade`, which cannot withdraw.
    function execute(address target, uint256 value, bytes calldata data) external {
        address signer = _consumeSigner();
        if (signer != owner) {
            if (value != 0) revert ValueNotAllowed();
            if (target == address(this)) revert SelfCallBlocked();
            revert WithdrawalBlocked();
        }
        _call(target, value, data);
    }

    function trade(
        address token,
        address router,
        uint256 spendAmount,
        uint16 allocationBps,
        uint8 leverage,
        bytes calldata routerData
    ) external {
        address signer = _consumeSigner();
        if (router == address(this) || token == address(this) || router == token) revert SelfCallBlocked();
        if (signer != owner) {
            _enforceSessionTrade(signer, token, router, spendAmount, allocationBps, leverage, routerData);
        }
        require(IERC20(token).approve(router, spendAmount), "APPROVE_FAILED");
        if (routerData.length > 0) {
            _rejectTransferSelector(routerData);
            _call(router, 0, routerData);
        }
        emit TradeExecuted(signer, token, router, spendAmount);
    }

    function _consumeSigner() internal returns (address signer) {
        if (msg.sender == owner) return owner;
        if (msg.sender == entryPoint) {
            signer = validatedSigner;
            if (signer == address(0)) revert Unauthorized();
            validatedSigner = address(0);
            return signer;
        }
        if (_sessions[msg.sender].active && _sessions[msg.sender].key == msg.sender) {
            _requireLive(msg.sender);
            return msg.sender;
        }
        revert Unauthorized();
    }

    function _requireLive(address key) internal view {
        SessionKey storage session = _sessions[key];
        if (!session.active || session.key != key) revert SessionInactive();
        if (session.revoked) revert SessionRevoked();
        if (block.timestamp < session.validAfter) revert SessionExpired();
        if (session.validUntil != 0 && block.timestamp > session.validUntil) revert SessionExpired();
    }

    function _enforceSessionTrade(
        address key,
        address token,
        address router,
        uint256 spendAmount,
        uint16 allocationBps,
        uint8 leverage,
        bytes calldata routerData
    ) internal {
        _requireLive(key);
        SessionKey storage session = _sessions[key];
        if (!approvedAsset[key][token]) revert AssetNotApproved();
        if (!approvedTarget[key][router]) revert TargetNotApproved();
        if (spendAmount == 0 || spendAmount > session.maxTradeSize) revert TradeTooLarge();
        if (allocationBps > session.maxAllocationBps) revert AllocationExceeded();
        if (leverage == 0 || leverage > session.maxLeverage) revert LeverageExceeded();
        _rejectTransferSelector(routerData);
        uint32 day = uint32(block.timestamp / 1 days);
        if (day != session.spentDay) {
            session.spentDay = day;
            session.spentToday = 0;
        }
        if (session.spentToday + spendAmount > session.maxDailySpend) revert DailySpendExceeded();
        session.spentToday += spendAmount;
    }

    function _rejectTransferSelector(bytes calldata data) internal pure {
        if (data.length < 4) return;
        bytes4 selector = bytes4(data[0:4]);
        if (selector == TRANSFER || selector == TRANSFER_FROM) revert WithdrawalBlocked();
    }

    function _prefund(uint256 missingAccountFunds) internal {
        if (missingAccountFunds == 0) return;
        (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
        require(ok, "PREFUND_FAILED");
    }

    function _call(address target, uint256 value, bytes memory data) internal {
        (bool ok, bytes memory result) = target.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
    }
}
