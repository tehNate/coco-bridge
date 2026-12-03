// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {CocoBridgeHost} from "./CocoBridgeHost.sol";

/// @title CoCo Bridge Factory
/// @notice Deploys isolated, user-owned CocoBridgeHost contracts. The host
///         owner is the caller, so the platform never owns or controls the
///         host's locked principal. Platform fee recipients and relayer set
///         are fixed for each deployment; changing them only affects future
///         bridges.
contract CocoBridgeFactory is Ownable2Step {
    uint256 public constant MAX_HOST_FEE_BPS = 100; // 1.00%
    uint256 public constant MAX_PLATFORM_FEE_BPS = 25; // 0.25%

    address public platformTaxes;
    address public platformExpenses;
    address public platformAdmin;
    uint256 public platformFeeBps;
    uint256 public maxGasPrice;

    address[] private _relayers;
    uint256 public threshold;

    address[] public bridges;
    mapping(address => bool) public isBridge;

    event BridgeDeployed(
        address indexed host,
        address indexed bridge,
        uint256 hostFeeBps,
        uint256 platformFeeBps
    );
    event PlatformConfigChanged(
        address platformTaxes,
        address platformExpenses,
        address platformAdmin,
        uint256 platformFeeBps
    );
    event RelayersChanged(uint256 count, uint256 threshold);
    event GasPriceLimitChanged(uint256 maxGasPrice);

    error ZeroAddress();
    error InvalidFee();
    error InvalidThreshold();
    error Unauthorized();

    constructor(
        address initialOwner,
        address _platformTaxes,
        address _platformExpenses,
        address _platformAdmin,
        uint256 _platformFeeBps,
        uint256 _maxGasPrice,
        address[] memory relayers,
        uint256 newThreshold
    ) Ownable(initialOwner) {
        if (
            initialOwner == address(0) ||
            _platformTaxes == address(0) ||
            _platformExpenses == address(0) ||
            _platformAdmin == address(0)
        ) revert ZeroAddress();
        if (_platformFeeBps > MAX_PLATFORM_FEE_BPS) revert InvalidFee();

        platformTaxes = _platformTaxes;
        platformExpenses = _platformExpenses;
        platformAdmin = _platformAdmin;
        platformFeeBps = _platformFeeBps;
        maxGasPrice = _maxGasPrice;
        _setRelayers(relayers, newThreshold);
    }

    /// @notice Deploy a new host bridge owned by the caller.
    /// @param hostTaxes C-Chain address that receives the host's profit share.
    /// @param hostExpenses C-Chain address that receives the host's gas/growth share.
    /// @param hostFeeBps Host fee in basis points (max 100 = 1.00%).
    function createBridge(
        address hostTaxes,
        address hostExpenses,
        uint256 hostFeeBps
    ) external returns (address bridge) {
        if (hostTaxes == address(0) || hostExpenses == address(0)) revert ZeroAddress();
        if (hostFeeBps > MAX_HOST_FEE_BPS) revert InvalidFee();

        CocoBridgeHost host = new CocoBridgeHost(
            msg.sender,
            hostTaxes,
            hostExpenses,
            platformTaxes,
            platformExpenses,
            platformAdmin,
            hostFeeBps,
            platformFeeBps,
            maxGasPrice,
            _relayers,
            threshold
        );

        bridge = address(host);
        bridges.push(bridge);
        isBridge[bridge] = true;
        emit BridgeDeployed(msg.sender, bridge, hostFeeBps, platformFeeBps);
    }

    function setPlatformConfig(
        address newPlatformTaxes,
        address newPlatformExpenses,
        address newPlatformAdmin,
        uint256 newPlatformFeeBps
    ) external onlyOwner {
        if (
            newPlatformTaxes == address(0) ||
            newPlatformExpenses == address(0) ||
            newPlatformAdmin == address(0)
        ) revert ZeroAddress();
        if (newPlatformFeeBps > MAX_PLATFORM_FEE_BPS) revert InvalidFee();

        platformTaxes = newPlatformTaxes;
        platformExpenses = newPlatformExpenses;
        platformAdmin = newPlatformAdmin;
        platformFeeBps = newPlatformFeeBps;
        emit PlatformConfigChanged(
            newPlatformTaxes,
            newPlatformExpenses,
            newPlatformAdmin,
            newPlatformFeeBps
        );
    }

    function setRelayers(address[] calldata relayers, uint256 newThreshold) external onlyOwner {
        _setRelayers(relayers, newThreshold);
    }

    function setMaxGasPrice(uint256 newMaxGasPrice) external onlyOwner {
        maxGasPrice = newMaxGasPrice;
        emit GasPriceLimitChanged(newMaxGasPrice);
    }

    function bridgeCount() external view returns (uint256) {
        return bridges.length;
    }

    function getRelayers() external view returns (address[] memory) {
        return _relayers;
    }

    function _setRelayers(address[] memory relayers, uint256 newThreshold) internal {
        delete _relayers;

        for (uint256 i = 0; i < relayers.length; i++) {
            address relayer = relayers[i];
            if (relayer == address(0)) revert ZeroAddress();
            _relayers.push(relayer);
        }

        if (newThreshold == 0 || newThreshold > _relayers.length) revert InvalidThreshold();
        threshold = newThreshold;
        emit RelayersChanged(_relayers.length, newThreshold);
    }
}
