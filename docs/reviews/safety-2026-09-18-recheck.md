# 안전 재검토: 커밋 eb3b65d의 수정분 + 분쟁 검증기·앱 (2026-09-18)

검토자: safety-reviewer. 코드는 고치지 않았다. 앞선 보고서: `docs/reviews/safety-2026-09-18-gateway-agent.md`(판정 차단).
대상: `git diff HEAD~1`의 `gateway/src`, `ledger/src`, `agent/src`, `merchants/src`, `MandateRegistry.sol`, 그리고 새 코드 `ledger/src/verify.ts`, `gateway/tests/dispute.test.ts`, `app/src/{App,Dispute,api,device}`.
시연 서버(8546·8790·8795·880x·5183)는 건드리지 않았다. 테스트는 임시 포트·임시 디렉터리로 돌렸다.

## 판정: **수정 후 재검토** (차단 해제)

"돈이 잘못 움직임"은 더 재현되지 않는다. 앞선 F1~F8은 모두 막혔다. 남은 것은 기록 누락 1건(수정이 새로 만든 것)과 분쟁 검증기의 탐지 공백 2건, 문서화 부족이다. R2a와 R4는 이 프로젝트가 내세우는 불변 규칙("모든 실행은 기록된다", "철회 뒤 실행은 드러난다")에 닿으므로 시연 전에 고치기를 권한다. 둘 다 몇 줄이다.

## 앞선 지적의 수정 확인

| # | 수정 | 확인 방법 | 결과 |
|---|---|---|---|
| F1 | `creditOk` + ⑥ `max(totalKrw, creditKrw)` + 챌린지에 `creditKrw` | `attacks.test.ts` 6c(todo 해제), 신규 `recheck.test.ts` R1a·R1b | **통과.** 20% 정확히는 승인, 1원 넘으면 `CART_CREDIT_INVALID`, 적립 < 결제액 거절, 품목 액면과 다른 적립액 거절, 적립액이 1회 한도를 넘으면 `PER_TX_LIMIT`. S3(27,900 → 30,000)는 그대로 승인. `null`·0·음수·소수·NaN·문자열은 false, topup이 아닌데 적립액이 있으면 false. 앱의 승인 시트가 `creditKrw`를 보여 준다(`App.tsx:180`) |
| F1 | 정수 넘침 | R1b | **통과(정보 1건).** `creditKrw × 80`이 2^53을 넘으면 1원 단위가 뭉개질 수 있으나(9천조 원대에서 1원) 2원 차이는 잡히고, ⑥의 1회 한도가 먼저 막는다. 월 한도는 `totalKrw` 기준 그대로다(의도대로) |
| F2 | 철회는 DB 먼저 → 체인 | 4b(todo 해제) | **통과.** 체인 REVOKED·DB ACTIVE 구간이 없어졌다. 부작용은 아래 R2a |
| F3 | 두 번째 기기 키부터 `authorizedBy` | 7b(todo 해제), 신규 R3 | **통과.** 다른 키용 서명 재사용, 위임장 서명, 단계 상승 서명, 새 키의 자기 서명, 기존 키 ID 흉내, 다른 사용자 이름으로 만든 서명, 다른 사용자의 키 → 전부 403. 남의 키 등록은 409. 서명에 nonce·만료가 없어 재사용은 되지만 "같은 사용자에게 같은 키"만 다시 등록되므로(멱등) 얻는 것이 없다. **기기 키 삭제 API를 만들면 그때는 nonce가 필요하다**(지운 키를 옛 서명으로 되살릴 수 있다) |
| F4 | 에이전트 서버 `x-app-token` + 허용 출처 CORS + 127.0.0.1 | 신규 `agent/tests/safety/server-auth.test.ts`(자식 프로세스, 임시 포트) | **통과.** 토큰 없음·기본 토큰(환경변수로 바꾼 뒤)·은행 세션 → 401. 허용되지 않은 출처의 사전 요청에는 CORS 헤더가 없다. LAN 주소로는 접속 거부. 에이전트 소스에 은행 세션이 없다는 8a도 그대로 통과 |
| F5 | 정본 직렬화가 `__proto__`를 담음 | 6d(todo 해제) | **통과.** `canon.ts`, `verify.ts:33`, `app/src/device.ts:13` 세 곳이 같은 방식(`Object.create(null)`)이다 |
| F6 | 컨트랙트 쓰기는 배포자만 | 코드 검토(실행 안 함) | **통과(코드상).** `register`·`revoke`·`anchor` 모두 `onlyOwner`, `owner`는 immutable. 되살리기 함수 없음, 같은 batchId 덮어쓰기 불가 그대로. 게이트웨이의 서명 키가 배포자와 다르면 모든 쓰기가 revert → 등록 503(닫히는 방향). 컨트랙트를 실제로 실행하는 테스트는 여전히 없다 |
| F7 | 본문 제한은 바이트 | 코드 검토 | **통과(게이트웨이).** `merchants.ts:128`, `agent/src/server.ts`는 여전히 문자 수다(정보) |
| F8 | 남의 위임장 결제 요청은 404·기록 없음 | 2c(기대값 변경분) | **통과.** DB 컬럼(`agent_id`)으로 먼저 거르고, 서명된 본문의 `agentId`는 ⓪에서 다시 본다 |

## 남은 항목 (심각도순)

| # | 공격·상황 | 재현 | 결과 | 심각도 | 고치는 방법 |
|---|---|---|---|---|---|
| R4 | **은행이 철회를 무시하고 승인한 결제를 분쟁 검증기가 "범위 안 정상 실행"으로 판정** | `gateway/tests/safety/recheck.test.ts` R4 (todo). 체인 어댑터가 ACTIVE라고 거짓말하고 DB를 되돌린 은행을 흉내 냄 | **실패.** 증거 안에 결제보다 seq가 앞선 `MANDATE_REVOKED` 기록이 있고 체인도 REVOKED인데 판정은 OK. 검증기는 체인 상태를 "UNKNOWN이 아닌가"로만 표시하고 판정에 쓰지 않는다(`ledger/src/verify.ts:96`). 같은 이유로 체인에 없는 위임장(UNKNOWN)이어도 OK가 나온다. 돈을 움직이는 구멍은 아니지만, "은행을 믿지 않는 검증기"가 가장 중요한 분쟁(철회했는데 결제됨)을 못 잡는다 | **중간** | APPROVED일 때 (a) 증거에 그 결제보다 seq가 앞선 `MANDATE_REVOKED`가 있거나 (b) 체인의 철회 시각(`mandates(hash).updatedAt`)이 결제 기록 시각보다 앞서거나 (c) 체인 상태가 UNKNOWN이면 `SCOPE_VIOLATION`. 체인을 못 읽었으면 PENDING |
| R2a | **철회 기록 누락(수정이 새로 만든 것).** `revokeMandate()`가 DB 철회(tx 1) → 체인 → 기록(tx 2)으로 나뉨 | 같은 파일 R2a (todo) | **실패.** 기록 쓰기가 한 번 실패하면(또는 tx 1과 tx 2 사이에 프로세스가 죽으면) 철회는 됐는데 `MANDATE_REVOKED` 기록이 없다. 다시 철회해도 `newlyRevoked=false`, `chainRef=null`이라 영영 생기지 않는다(`gateway/src/gateway.ts:113-117`). 결제는 막히므로 안전한 방향이지만 "모든 실행은 기록된다"가 깨지고, R4를 고칠 때 근거가 될 기록이 빠진다 | **중간** | tx 1에서 상태 변경과 `MANDATE_REVOKED`(chainRef: null)를 함께 쓴다. 기록 실패 → 철회도 롤백 → 500 → 사용자가 다시 누른다. 체인 철회가 끝나면 chainRef를 담은 기록을 덧붙인다 |
| V1 | **검증기가 컨트랙트 주소를 증거(`anchor.ref`)에서 가져옴** | 코드 검토(`verify.ts:128-137`, `Dispute.tsx:15`) | 은행이 같은 체인에 다른 컨트랙트를 배포하고 그 주소를 ref에 넣으면 검증기는 은행이 고른 컨트랙트에서 루트·상태를 읽는다. chainId만 대조한다. 로컬 모의 체인에서는 의미가 작지만 "체인은 직접 읽는다"는 주장의 전제다 | 중간(모의에서는 낮음) | 검증기에 컨트랙트 주소를 고정 입력으로 준다(앱 빌드 설정·`ledger/data/chain.json`·스크립트 인자). ref의 주소가 다르면 TAMPERED |
| R5 | 검증기의 범위 재계산이 `creditKrw`를 보지 않음 | R5 (todo, 소스 검사) | **실패.** `verify.ts:110`은 `totalKrw`만 본다. 은행이 부풀린 충전을 승인했어도 OK. 게이트웨이 정책과 검증기가 어긋났다 | 낮음 | `policy.ts`의 `creditOk`를 가져와 "범위: 적립액" 줄을 추가하고 1회 한도를 `max(totalKrw, creditKrw)`로 |
| R2b | 체인 장애 중 철회 → "DB는 REVOKED, 체인은 ACTIVE"로 남음 | R2b (todo). 수정 전에도 같았다 | **실패(기존 한계).** 결제는 DB가 막는다(통과). 그러나 사용자가 다시 누르기 전에는 아무도 체인 철회를 재시도하지 않고, 그동안 DB를 ACTIVE로 되돌리면 결제가 승인된다. 분쟁 검증기는 그 거절을 BLOCKED(체인 ACTIVE)로 보여 주므로 모순은 없다. 전제: 체인 장애 + DB 쓰기 권한 | 낮음 | DB REVOKED·체인 ACTIVE인 위임장을 게이트웨이가 스스로 재시도(시작 시·주기적·그 위임장으로 요청이 올 때). 앱은 503이면 "철회 확정 대기"를 표시. 최소한 spec 5절에 이 구간을 한계로 적는다 |
| D1 | **앱 토큰이 소스에 고정된 한계가 문서에 없음** | `agent/src/server.ts:3`(주석에만 있음), `docs/spec.md:214`, `docs/proposal.md` | spec·제안서는 토큰을 "요구한다"고만 쓴다. 토큰은 앱 번들에 들어가는 공개 상수라 같은 기기의 다른 프로세스는 부를 수 있고, 막는 것은 CORS와 127.0.0.1 바인딩이다. DNS 리바인딩(공격자 도메인을 127.0.0.1로 돌림)은 같은 출처가 돼 CORS가 적용되지 않는다. 피해는 위임 범위 안으로 묶인다 | 낮음(문서) | spec 11절·제안서 한계 항목에 "앱-에이전트 토큰은 모의 고정값이며 실제라면 사용자 로그인으로 발급" 명시. `Host` 헤더가 `127.0.0.1:포트`·`localhost:포트`가 아니면 거절 |
| D2 | 게이트웨이 CORS가 여전히 `*`이고 세션이 공개 상수 | `gateway/src/server.ts:81`, `app/src/api.ts:11` | 아무 웹페이지나 사용자의 브라우저를 통해 잔액·이력·증거를 읽고, 철회·단계 상승 거절·앵커를 할 수 있다. 기기 서명이 필요한 것(위임장 발급, 기기 추가, 단계 상승 승인)은 못 한다(F3 수정 덕분) | 낮음(모의 세션) | 에이전트 서버처럼 허용 출처만. 세션이 모의라는 점은 이미 문서화돼 있다 |
| A1 | 앱이 승인 시트의 품목(`s.cart`)을 `challenge.cartHash`와 대조하지 않음 | `App.tsx:168-184` | 서명 대상(받는 곳·금액·적립액)은 화면의 챌린지를 직접 해시한 것이라 안전하다. 품목 목록만 은행 응답을 그대로 믿는다 | 정보 | Cart core를 해시해 `challenge.cartHash`와 다르면 승인 버튼을 막는다 |
| A2 | 분쟁 화면이 증거의 `deviceKey`를 이 브라우저의 기기 키와 비교하지 않음 | `Dispute.tsx` | 은행이 통째로 지어낸 위임장(은행이 만든 키로 서명)을 구별할 근거는 "내 기기 키와 같은가"뿐인데 표시하지 않는다 | 정보 | "이 위임장은 이 기기의 키로 서명됐다" 줄 추가 |

## 새 코드에서 확인한 것 (통과)

- **단계 상승 서명**: 앱은 은행이 준 `challengeHash`를 쓰지 않고 화면에 띄운 `s.challenge`를 직접 정본 해시해 서명한다(`app/src/App.tsx:168`). 받는 곳·금액·적립액이 그 챌린지에서 그려진다(`:179-180`).
- **기기 키**: `generateKey(..., false, ["sign","verify"])`(`app/src/device.ts:37`) → extractable:false. IndexedDB에 CryptoKey 그대로 보관. 개인키를 내보내는 코드 없음.
- **세션 분리**: 은행 세션은 게이트웨이에만, 에이전트에는 앱 토큰만 보낸다(`app/src/api.ts:11`).
- **검증기**: leafHash 재계산, 앞 기록과의 사슬, Merkle 증명, 체인 루트 대조, 위임장·Cart·영수증 서명, 기록된 Cart와 제출된 Cart 대조, 단계 상승 서명 재검증 — `gateway/tests/dispute.test.ts` 6건과 같이 동작한다. 앵커 전·체인 읽기 실패는 PENDING(안전한 기본값). 가맹점 텍스트는 판정에 쓰이지 않는다.
- 앱에 `dangerouslySetInnerHTML`·`innerHTML` 없음 → 가맹점 텍스트는 글자로만 그려진다.

## 추가한 테스트

- `gateway/tests/safety/recheck.test.ts` — 7개(통과 3: R1a·R1b·R3, todo 4: R2a·R2b·R4·R5)
- `agent/tests/safety/server-auth.test.ts` — 1개(통과)

## `npm test` 결과 (루트, 2026-09-18)

```
ℹ tests 76
ℹ suites 0
ℹ pass 72
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 4
⚠ R2a 철회 기록: 기록 쓰기가 한 번 실패해도, 다시 철회하면 MANDATE_REVOKED 기록이 남아야 한다 # 현재 기록이 영영 빠진다. gateway/src/gateway.ts revokeMandate(): DB 철회와 기록이 다른 트랜잭션
⚠ R2b 체인 장애 중 철회: 체인이 돌아오면 게이트웨이가 스스로 체인 철회를 끝내야 DB 되돌리기로 되살릴 수 없다 # 현재 사용자가 다시 누를 때까지 체인은 ACTIVE. DB를 되돌리면 되살아난다
⚠ R4 분쟁 검증기: 은행이 철회를 무시하고 승인한 결제는 '범위 안 정상 실행'이 아니어야 한다 # 현재 OK. ledger/src/verify.ts는 철회 시점과 결제 시점을 비교하지 않는다
⚠ R5 분쟁 검증기: 적립액 검사(creditOk·1회 한도)를 다시 계산해야 한다 # 현재 verify.ts에 creditKrw 검사가 없다
```

종료 코드 0. 앞선 todo 4건(4b·6c·6d·7b)은 todo가 떼어진 채 통과한다. `npx tsc -p .` 오류 없음.

## 확인하지 못한 것

- 컨트랙트를 실제 EVM에서 실행하지 않았다(시연용 8546을 건드리지 않았다). F6·V1은 코드 검토다.
- 앱은 브라우저에서 돌려 보지 않았다. 소스 검토만 했다.
- 실제 OpenAI 모델로는 돌리지 않았다.
