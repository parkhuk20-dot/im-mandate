# im-guide/ledger 재사용 계획

원본: `../../imbank/im-guide/ledger/`(읽기 전용, 2026-09-17 확인). 복사 위치: `im-mandate/ledger/`. 데이터(`data/*.db`, 키, `chain.json`)와 `node_modules`는 복사하지 않는다.

1. `src/canon.ts` — **그대로**. 정본 직렬화·sha256·Merkle·ISO/KST·EVM 읽기. 위임장 상태용 `STATUS_SELECTOR`·`readChainMandateStatus`만 추가.
2. `src/anchor.ts` — **확장**. `AnchorAdapter`(File/EVM)에 `registerMandate`·`revokeMandate`·`mandateStatus`를 더해 철회 레지스트리를 겸한다.
3. `src/ledger.ts` — **절반 유지**. 추가 전용 `append`(prevRecordHash 사슬)·`tx`·`anchor()`·`proof()`·키 로딩은 유지. 화면 기반 정책(`evaluate`, `riskOf`, screen/guide, 실행 토큰, confirm/result)과 `../../agent` import는 삭제.
4. `src/server.ts` — 입력 검증 헬퍼(`str/int/obj/arr/iso`)·세션·오류 매핑 구조를 `gateway/src/server.ts`로 옮기고 경로는 새 API로 교체.
5. `chain/` — Hardhat 3 설정 그대로. `AnchorRegistry.sol`에 위임장 상태(`register/revoke/status`, 되돌리는 함수 없음)를 더해 `MandateRegistry.sol`.
6. `scripts/verify-proof.ts`·`deploy.ts`·`anchor-demo.ts` — 복사. 검증에 "위임장 체인 상태" 단계 추가.
7. `tests/helper.ts`·`proof.test.ts`·`evm.test.ts` — 새 API에 맞춰 복사. `safety.test.ts`는 공격 목록(한도·동시·철회·기록 실패·형식·사칭)만 가져와 결제 요청 기준으로 다시 쓴다.
8. **서명 주체가 바뀐다.** im-guide는 서버(발급자) 키가 위임장에 서명했다. 여기서는 사용자 기기 키(ES256)가 서명하고, 서버 키는 결제 영수증 서명에만 쓴다.
9. **새로 쓰는 것**: 기기 키 등록·검증, Cart Mandate(가맹점 Ed25519), 멱등키, 모의 지갑·연결계좌, 단계 상승, 분쟁 판정(`docs/spec.md`).
