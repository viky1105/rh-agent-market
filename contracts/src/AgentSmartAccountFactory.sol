// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentSmartAccount} from "./AgentSmartAccount.sol";

/// @notice CREATE2 factory for AgentSmartAccount. The predicted address is
/// stable for an owner, salt, and EntryPoint, so the app can show it before
/// the account is deployed on Robinhood Chain testnet.
contract AgentSmartAccountFactory {
    event AccountCreated(address indexed account, address indexed owner, bytes32 indexed salt);

    function predict(address owner, bytes32 salt, address entryPoint) public view returns (address) {
        bytes memory initCode = abi.encodePacked(type(AgentSmartAccount).creationCode, abi.encode(owner, entryPoint));
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(initCode)));
        return address(uint160(uint256(hash)));
    }

    function createAccount(address owner, bytes32 salt, address entryPoint) external returns (AgentSmartAccount account) {
        address predicted = predict(owner, salt, entryPoint);
        if (predicted.code.length > 0) {
            return AgentSmartAccount(payable(predicted));
        }
        account = new AgentSmartAccount{salt: salt}(owner, entryPoint);
        require(address(account) == predicted, "CREATE2_MISMATCH");
        emit AccountCreated(address(account), owner, salt);
    }
}
