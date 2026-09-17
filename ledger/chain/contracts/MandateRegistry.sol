// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title MandateRegistry — 위임장 해시의 상태(철회 레지스트리)와 실행 기록 묶음의 Merkle Root만 기록한다.
/// @notice 위임장 본문(가맹점·한도·기간), 사용자·에이전트 ID, 기록 본문, 금액, 가맹점명은 절대 올라오지 않는다. 모의(로컬 EVM).
contract MandateRegistry {
    struct Anchor { bytes32 root; uint256 timestamp; address submitter; }
    mapping(bytes32 => Anchor) public roots;

    /// status: 0 없음, 1 ACTIVE, 2 REVOKED
    struct Mandate { uint8 status; uint256 updatedAt; address submitter; }
    mapping(bytes32 => Mandate) public mandates;

    /// 쓰기는 배포자(모의: 게이트웨이)만. 아무나 남의 위임장 해시를 선점 등록하거나 묶음 ID를 선점하지 못한다. 실제라면 합의에 참여하는 기관들의 허용 목록이 된다.
    address public immutable owner;
    constructor() { owner = msg.sender; }
    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }

    event Anchored(bytes32 indexed batchId, bytes32 root, uint256 timestamp, address submitter);
    event MandateRegistered(bytes32 indexed mandateHash, uint256 timestamp, address submitter);
    event MandateRevoked(bytes32 indexed mandateHash, uint256 timestamp, address submitter);

    /// @param batchId sha256(utf8(batchId 문자열)) — 원장의 배치 ID를 32바이트로 고정한 값
    /// @param root    배치의 Merkle Root(sha256)
    function anchor(bytes32 batchId, bytes32 root) external onlyOwner {
        require(root != bytes32(0), "root required");
        require(roots[batchId].root == bytes32(0), "batch already anchored");
        roots[batchId] = Anchor(root, block.timestamp, msg.sender);
        emit Anchored(batchId, root, block.timestamp, msg.sender);
    }

    /// @param mandateHash sha256(canonical(위임장 core)). nonce가 들어 있어 해시에서 내용을 역산할 수 없다.
    function register(bytes32 mandateHash) external onlyOwner {
        require(mandates[mandateHash].status == 0, "mandate already registered");
        mandates[mandateHash] = Mandate(1, block.timestamp, msg.sender);
        emit MandateRegistered(mandateHash, block.timestamp, msg.sender);
    }

    /// 철회는 단방향이다. REVOKED를 ACTIVE로 되돌리는 함수는 없다. 
    function revoke(bytes32 mandateHash) external onlyOwner {
        Mandate storage m = mandates[mandateHash];
        require(m.status == 1, "mandate not active");
        m.status = 2;
        m.updatedAt = block.timestamp;
        emit MandateRevoked(mandateHash, block.timestamp, msg.sender);
    }

    function status(bytes32 mandateHash) external view returns (uint8) {
        return mandates[mandateHash].status;
    }
}
