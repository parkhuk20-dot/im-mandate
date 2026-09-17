// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title AnchorRegistry — im-guide 원장 배치의 Merkle Root만 기록한다.
/// @notice 배치 ID·루트·시각·제출자만 저장한다. 기록 본문, 개인정보, 금액은 절대 올라오지 않는다. 모의(로컬 EVM).
contract AnchorRegistry {
    struct Anchor { bytes32 root; uint256 timestamp; address submitter; }
    mapping(bytes32 => Anchor) public roots;

    event Anchored(bytes32 indexed batchId, bytes32 root, uint256 timestamp, address submitter);

    /// @param batchId sha256(utf8(batchId 문자열)) — 원장의 배치 ID를 32바이트로 고정한 값
    /// @param root    배치의 Merkle Root(sha256)
    function anchor(bytes32 batchId, bytes32 root) external {
        require(root != bytes32(0), "root required");
        require(roots[batchId].root == bytes32(0), "batch already anchored");
        roots[batchId] = Anchor(root, block.timestamp, msg.sender);
        emit Anchored(batchId, root, block.timestamp, msg.sender);
    }
}
