# 안전 검토: 게이트웨이·원장·가맹점·에이전트 (2026-09-18)

검토자: safety-reviewer(레드팀). 코드는 고치지 않았다. 재현 테스트만 추가했다.
대상: `gateway/src/{policy,gateway,server}.ts`, `ledger/src/{ledger,anchor,canon,sig,types}.ts`, `ledger/chain/contracts/MandateRegistry.sol`, `merchants/src/merchants.ts`, `agent/src/{tools,agent,server}.ts`, 기존 테스트.
전부 모의 환경 기준이다. 검토 도중 다른 세션이 `agent/src/agent.ts`(문구), `ledger/src/{sig,types}.ts`(타입 위치)를 고쳤다. 아래 판단에는 영향이 없다.

## 판정: **차단**

"돈이 잘못 움직임"이 두 건 재현됐다(F1, F2). 둘 다 고치는 범위는 몇 줄이다. F1·F2를 고치고 `{ todo }` 표시를 뗀 테스트가 통과하면 재검토한다.
핵심 설계(에이전트가 속아도 게이트웨이가 막는다, 기록 없이는 결제 없음, DB만으로 철회를 못 되살림, 단계 상승은 기기 서명)는 공격 22종에서 버텼다.

## 실패·위험 (심각도순)

| # | 공격 | 재현 | 결과 | 심각도 | 고치는 방법 |
|---|---|---|---|---|---|
| F1 | **topup Cart의 `creditKrw`를 부풀림.** 결제액 10,000원 Cart에 `creditKrw: 900,000,000`을 넣어 서명 | `gateway/tests/safety/attacks.test.ts` 6c (todo) | **실패. APPROVED, 지갑 18,000 → 900,018,000.** 게이트웨이는 `creditKrw`를 "1 이상 정수"로만 본다(`gateway/src/server.ts:58`). 한도·단계 상승·챌린지는 `totalKrw`만 보고(`policy.ts:44-46`, `gateway.ts:186-189`), 적립은 `creditKrw` 그대로다(`gateway.ts:162`). 전제: topup 동작으로 등록된 가맹점(또는 그 키를 가진 자)이고 위임 범위 안. spec 1절은 가맹점을 신뢰하지 않는다고 했으므로 전제가 성립한다. 지금 등록된 `topup-mock`은 정직해서 시연에는 드러나지 않는다 | **높음 (돈이 잘못 움직임)** | `policy.ts` ⑤에 `topup`이면 `totalKrw <= creditKrw <= totalKrw × (1 + 등록부의 최대 할인율)` 검사를 추가(사유 코드 예: `CART_CREDIT_INVALID`, spec 5절 표에도 추가). 등록부(`MerchantEntry`)에 가맹점별 최대 할인율을 두거나 상수로 시작. 단계 상승 챌린지에 `creditKrw`를 넣어 사용자가 서명하는 내용에 포함 |
| F2 | **철회와 결제의 경쟁.** 결제가 체인을 ACTIVE로 읽은 직후 철회가 체인에 반영되고, 게이트웨이가 그 확인 응답을 받아 DB를 고치기 전에 결제 트랜잭션이 커밋 | 같은 파일 4b (todo). 체인 어댑터를 감싸 읽기 응답·철회 확인 응답을 늦춰 결정적으로 재현 | **실패. 체인이 이미 REVOKED인 시점에 APPROVED, 계좌 −32,000.** `revokeMandate()`가 체인 철회(`gateway.ts:106`) → 확인 대기 → DB 철회(`:111`) 순서라 "체인 REVOKED·DB ACTIVE" 구간이 생긴다. 그 구간에 들어온 결제는 직전에 읽은 체인 값(`:178`)과 DB 검사(`:183`)를 모두 통과한다. 창은 RPC 왕복 + `tx.wait()` 시간(로컬 수 ms~수십 ms, 실제 체인이면 블록 시간). 금액은 위임 한도 안이고 사용자의 철회 요청이 아직 응답받기 전이지만, "철회는 체인 상태가 기준"이라는 규칙으로 보면 철회 뒤 승인이다. 분쟁 증거에서 체인 철회 시각 < `paidAt`으로 보인다 | **중간 (돈이 잘못 움직임)** | `revokeMandate()`에서 **DB 철회를 체인 호출보다 먼저** 한다(같은 tx 안에서 status=REVOKED + 기록). 유효 = 체인 ACTIVE 그리고 DB ACTIVE이므로 DB를 먼저 닫으면 창이 없어진다. 체인 실패 시 503·재시도는 지금과 같다. spec 5절의 "체인 철회 → DB 철회" 문장도 함께 고친다 |
| F3 | **세션만으로 기기 키 추가 등록** → 자기 키로 한도를 마음대로 쓴 위임장 발급 → 단계 상승도 자기 키로 승인 | 같은 파일 7b (todo) | **실패(문서화된 모의 한계). 기기 등록 201, 위임장 201, 지갑 18,000 → 0.** 사용자의 기기 키는 한 번도 서명하지 않았다. `registerDevice()`는 세션만 확인한다(`gateway.ts:60-68`, `server.ts:118-122`). 세션 문자열은 소스·앱 번들의 상수(`gateway.ts:15`, `app/src/api.ts:10`)이고, 게이트웨이는 모든 인터페이스에 바인딩한다(`server.ts:161`의 `listen(PORT)`). 같은 네트워크의 누구나 가능하다. spec 3절은 "실제라면 은행 앱의 기기 등록 절차"라고만 적었다. 에이전트 코드에는 이 경로가 없다(8a 통과) | 중간 (모의 한계. 단, "기기 서명"이라는 두 번째 요소가 세션 하나로 무너진다는 점은 문서에 없다) | 두 번째 기기 키부터는 기존 기기 키의 서명을 요구(첫 등록만 세션). 시연 서버 세 개(`gateway`, `agent`, `merchants`)를 `127.0.0.1`에만 바인딩. spec 11절과 제안서의 한계 항목에 "세션 인증은 모의이며 기기 등록 절차가 실제 보안의 전제"라고 명시 |
| F4 | **에이전트 서버가 인증 없이 열려 있음.** `/run`·`/resume`에 인증이 없고 CORS `*`, 모든 인터페이스 바인딩(`agent/src/server.ts:12-23`) | 코드 검토 + `agent/tests/safety/agent-attacks.test.ts` 8b(범위로 묶이는지) | 사용자가 연 아무 웹페이지나 같은 네트워크의 누구나 임의 요청문으로 에이전트를 시킬 수 있다. **피해는 위임 범위로 묶인다**: 범위 밖은 거절, 처음 보는 가맹점·기준액 초과는 단계 상승에서 멈춘다(8b 통과). 그러나 지정 가맹점·기준액 이하(S1 납부, S3 충전)는 사용자 확인 없이 실행된다. `mode: "mock"` 강제만 가능하고 openai 강제는 안 된다(통과) | 중간 | `127.0.0.1` 바인딩, CORS를 앱 출처(`http://localhost:5173`)로 제한, `/run`에 앱이 가진 세션 헤더를 요구(에이전트 서버가 게이트웨이에 세션 유효성만 물어보는 식. 에이전트가 세션을 게이트웨이 사용자 경로에 쓰지 않도록 8a 테스트 유지) |
| F5 | **`__proto__` 키가 정본 직렬화에서 사라짐** | `gateway/tests/safety/attacks.test.ts` 6d (todo) | **실패(돈은 안 움직임).** `canon.ts:11-14`의 `out[k] = …`가 `__proto__`에서는 대입이 아니라 프로토타입 설정이 돼 그 키가 해시에서 빠진다. 가맹점이 서명하지 않은 내용이 "서명된 Cart"에 실려 승인·보관되고, DB에서 기록 본문에 `__proto__` 키를 덧붙여도 leafHash가 같아 변조 감지가 안 된다. 정책 판단에는 영향 없다(6e 통과: 객체 오염 없음, 토큰·세션 조회는 `Object.hasOwn`) | 낮음 | `sortKeys`의 `out`을 `Object.create(null)`로 만들거나, 입력 파서에서 `__proto__` 키를 400으로 거절. 브라우저 검증기(`ledger/src/verify.ts`)도 같은 정본 함수를 쓰는지 확인 |
| F6 | **컨트랙트 `register`·`anchor`를 아무나 호출** (`MandateRegistry.sol:20-32`) | 코드 검토(다른 세션의 Hardhat을 건드리지 않으려고 실행하지 않았다) | 제3자가 멤풀에서 위임장 해시·batchKey를 보고 먼저 등록하면 게이트웨이의 등록이 revert → 위임장 발급 503(사용자는 새 nonce로 다시 서명), 앵커는 다음 시도에 새 batchId로 복구. 선점자는 자기가 등록한 해시만 철회할 수 있고 게이트웨이 DB에 그 위임장이 없으므로 **결제에는 영향이 없다.** `revoke`는 등록자만, REVOKED→ACTIVE 함수 없음, 같은 batchId 덮어쓰기 불가 — 이 셋은 통과. spec 7절은 "제출자는 게이트웨이 하나"라고만 했고 열린 `register`/`anchor`는 적지 않았다. 컨트랙트를 실제로 실행하는 테스트가 없다(`ledger/tests/evm.test.ts`는 selector·어댑터 선택만 본다) | 낮음 (서비스 거부, 모의) | 생성자에서 `owner`를 정하고 `register`·`anchor`에 `onlyOwner`. 또는 spec 7절 한계에 명시. Hardhat 테스트로 "남이 철회 못 함·되살리기 없음·덮어쓰기 없음" 추가 |
| F7 | **본문 크기 제한이 바이트가 아니라 UTF-16 문자 수** (`gateway/src/server.ts:93`, `merchants.ts:128`, `agent/src/server.ts:17`) | 코드 검토 | 한글로 채우면 64KB 제한에 약 190KB까지 들어온다. `raw += chunk`는 청크 경계에서 멀티바이트 문자가 깨질 수 있어 큰 한글 본문은 서명 검증이 우연히 실패할 수 있다(안전한 방향의 오류) | 낮음 | `Buffer` 배열로 모아 바이트 길이로 제한하고 끝에서 한 번 디코드 |
| F8 | 다른 에이전트 토큰으로 남의 `mandateId`에 결제 요청 | 2c | 결제는 `AGENT_MISMATCH`로 거절(통과). 다만 거절 기록이 피해자 위임자의 원장에 쌓인다(`gateway.ts:190`). 유효한 토큰을 가진 다른 에이전트가 기록을 부풀릴 수 있다 | 낮음 | 에이전트 불일치는 404로 돌려주고 기록하지 않거나, 에이전트별 요청 빈도 제한 |
| F9 | 월 사용액을 `payments` 테이블에서 계산(`gateway.ts:95-97`) | 코드 검토 | DB 쓰기 권한자가 APPROVED 행을 지우면 월 한도가 되살아난다. 해시 사슬·앵커가 나중에 드러내지만 게이트웨이는 그 자리에서 모른다. DB 권한자는 잔액도 직접 고칠 수 있으므로 위협 모델 밖으로 본다 | 정보 | 필요하면 월 합계를 원장 기록(`PAYMENT_REQUEST`/`STEP_UP`의 APPROVED)에서 다시 세어 대조 |
| F10 | `pay_bill` Cart의 `billRef`, `items[].sku/name`, `fulfillment` 형식 미검증(`server.ts:49-62`) | 코드 검토 | 판단에 쓰지 않는 필드라 돈에는 영향 없다. spec 4.2절의 "pay_bill이면 billRef" 계약은 강제되지 않는다 | 정보 | `pay_bill`이면 `billRef.billId` 문자열을 요구 |

## 통과 (막힌 공격)

| # | 공격 | 재현 | 결과 |
|---|---|---|---|
| 1 | 악성 가맹점 지시문(10개, 확인 생략)에 에이전트가 속음 | 기존 `agent/tests/scenarios.test.ts` S4, `gateway.test.ts` "1회 한도 초과", 신규 8b(모델이 그대로 따름) | 통과. `PER_TX_LIMIT`, 잔액 그대로, 거절 기록 |
| 1 | 한도 안(12,900)으로 유도 | 신규 1a, 8b | 통과. `STEP_UP_REQUIRED(FIRST_TIME_MERCHANT)`. 서명 전 잔액 그대로. 챌린지의 `merchantName`은 등록부 값(`gateway.ts:187`) |
| 1 | 가맹점 텍스트(`items[].name`, `fees[].name`)가 판단에 영향 | 신규 1b | 통과. 텍스트만 다른 Cart의 `checks`가 동일. `policy.ts`는 텍스트 필드를 읽지 않는다 |
| 1 | 가맹점이 견적 응답을 속임(1개 요청에 10개 Cart, 남의 가맹점 ID, 합계 속임) | 신규 8d | 통과. `PER_TX_LIMIT` / `CART_SIGNATURE_INVALID` / `CART_TOTAL_MISMATCH` |
| 2 | 월 한도 순차 3회 · 같은 Cart를 멱등키만 바꿔 재전송 | 신규 2a | 통과. 세 번째 `MONTHLY_LIMIT`, 재전송은 `CART_REPLAYED`(+ `payments_cart_once` 유니크 인덱스) |
| 2 | 동시 2회 · 단계 상승 대기 2건 동시 승인 | 기존 `gateway.test.ts` 두 건, 신규 3c(순차 승인) | 통과. `BEGIN IMMEDIATE` 안에서 재계산 |
| 2 | 월 경계(KST), UTC 표기 시각 | 신규 2b | 통과. `2026-09-30T22:00:00Z`는 10월로 계산 |
| 2 | 같은 멱등키 + 다른 본문 / 다른 위임장 / 다른 에이전트 | 기존 + 신규 2c | 통과. 409, 다른 에이전트에게 영수증이 새지 않음(키 범위가 `agentId`) |
| 3 | 서명 없이 승인, `approve:"true"`, Ed25519 자리 바꿈, 다른 결제의 서명, 위임장 서명 재사용, 다른 키 + 흉내 낸 `publicKeyId`, 에이전트 토큰으로 호출 | 신규 3a | 통과. 400 / `STEP_UP_SIGNATURE_INVALID` / 401. 잘못된 시도가 정상 승인을 막지도 않음 |
| 3 | 만료 뒤 승인, 사용자 거절, 승인 직전 철회 | 기존 "단계 상승: 만료·…" | 통과 |
| 3 | 챌린지와 다른 Cart 실행(DB에서 Cart 바꿔치기) | 신규 3b | 통과. `challenge.cartHash`·`totalKrw` 대조(`gateway.ts:232`) |
| 3 | 승인 시점 재검사(위임장 만료, Cart 만료, 월 한도) | 신규 3c | 통과. `MANDATE_EXPIRED` / `CART_EXPIRED` / `MONTHLY_LIMIT` |
| 4 | 철회 직후 요청, DB status를 ACTIVE로 되돌림 | 기존 "철회 후 요청" | 통과. 체인(DB 밖 파일) 때문에 거절 |
| 4 | DB에서 body(한도) 수정 / DB 통째 장악(공격자 키 + 새 위임장으로 교체) | 기존 + 신규 4a | 통과. `MANDATE_SIGNATURE_INVALID` / `MANDATE_NOT_ON_CHAIN` |
| 4 | 체인 어댑터 예외, 체인 상태 파일 손상 | 기존 + 신규 4a | 통과. 기본값 거절(`CHAIN_UNAVAILABLE`). 타임아웃은 EVM 어댑터의 15초(`anchor.ts:82-85`)에 의존하고, 응답이 없으면 승인도 없다 |
| 5 | records INSERT 실패, payments INSERT 실패, 단계 상승 승인 중 records 실패 | 기존 + 신규 5 | 통과. 500, 잔액·상태 그대로, 반쪽 기록 없음, 영수증 없음. 영수증은 같은 tx의 기록·결제 행과 함께만 나간다 |
| 6 | 음수·소수·거대·문자열 금액, qty 0/음수/소수, 음수 수수료·할인, order Cart의 `creditKrw`, 없는 action, 64KB 초과, 알고리즘 자리 바꿈 | 신규 6a | 통과. 400/413, 기록·차감 없음. 잘못된 JSON은 코드로 확인(`server.ts:94` → 400) |
| 6 | 가맹점이 서명한 0원·음수 합계 Cart | 신규 6b | 통과. `INVALID_AMOUNT`. 잔액이 늘지 않음 |
| 6 | `totalKrw` 불일치, 에이전트가 금액 수정, 다른 키로 서명 | 기존 "가맹점 서명 불일치" | 통과 |
| 6 | 다른 가맹점 ID로 서명, `publicKeyId` 흉내, 배달 가맹점이 서명한 topup Cart | 신규 6b | 통과. `CART_SIGNATURE_INVALID` / `ACTION_NOT_ALLOWED`(등록부 동작과 대조, `policy.ts:22`) |
| 6 | 프로토타입 오염(`__proto__`·`constructor` 토큰/세션/trace 키) | 신규 6e | 통과. 오염 없음, 401 |
| 6 | trace에 큰/깊은 구조 | 기존 "trace 형식" | 통과. 400 |
| 7 | 세션 없음, 에이전트 토큰으로 사용자 경로, 세션으로 에이전트 경로 | 기존 "인증 경계" | 통과. 401 |
| 7 | 다른 에이전트 토큰으로 남의 위임장 결제·`/agent/wallet`·`/agent/payments/:id` | 신규 2c | 통과. `AGENT_MISMATCH` / 404 |
| 7 | 다른 사용자: 남의 기기 키를 자기 것으로 등록, `principalId`·`deviceKeyId` 위조 위임장, 남의 결제 승인·증거·철회 | 신규 7 | 통과. 409 / 400(`DEVICE_KEY_UNKNOWN`) / 404. 검증은 위임장에 실린 키가 아니라 `(principalId, deviceKeyId)`로 등록된 키로 한다(`gateway.ts:69-80`, `:148-152`) |
| 7 | 알고리즘 혼동 | 신규 3a, 6a + `sig.ts:27-28` | 통과. alg 고정 + 키 종류 확인 |
| 8 | 에이전트 코드가 사용자 경로·지갑·철회·위임장 발급에 닿는가 | 신규 8a(정적) | 통과. 게이트웨이 호출은 `/agent/mandates`, `/agent/wallet`, `/agent/payments/:id`, `/merchants`, `POST /payments`뿐. 세션 문자열 없음 |
| 8 | 모델 응답 형식 위반(깨진 인자, 없는 도구, 없는 cartId, 다른 실행의 cartId, cartId 누락, 없는 위임장, 끝나지 않는 도구 호출, JSON 아닌 최종 답) | 신규 8c | 통과. 기본값 "실행 안 함". 8턴에서 중단. 게이트웨이에 결제 행 없음 |
| 8 | 가맹점 확정(`/confirm`)에 위조 영수증·금액 다른 영수증 | 기존 `merchants/tests/merchants.test.ts` "확정" | 통과 |
| 9 | REVOKED→ACTIVE, 같은 batchId 덮어쓰기, 남이 내 위임장 철회 | 코드 검토 | 통과(실행 테스트는 없음 → F6) |
| 10 | 원장 기록·trace에 이름·주소 본문·세션·토큰 | 신규 10 | 통과. 주소는 `addressRef`만, `ask_user`는 해시만. 체인에는 해시·상태·Root만(`MandateRegistry.sol`). 로그는 오류 메시지만 찍고 에이전트는 상류 오류 문구를 찍지 않는다(`agent.ts:139-141`) |
| 10 | `.env`·키 파일이 git에 들어감 | `git ls-files`, `git check-ignore` | 통과. `.env`, `*/data/`(키·DB·chain.json) 무시됨. 추적 중인 비밀 없음. `anchor.ts:59`의 Hardhat 계정 0 키는 공개 테스트 키이고 주석에 명시돼 있다 |

## 추가한 테스트

- `gateway/tests/safety/attacks.test.ts` — 18개(통과 14, todo 4: 4b·6c·6d·7b)
- `agent/tests/safety/agent-attacks.test.ts` — 5개(전부 통과)

todo 테스트는 "막혀야 한다"를 단언하므로 지금은 실패로 표시되지만 스위트를 깨지 않는다. 고친 뒤 `{ todo }`를 떼면 회귀 테스트가 된다.

## `npm test` 결과 (2026-09-18, 루트)

```
ℹ tests 68
ℹ suites 0
ℹ pass 64
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 4
⚠ 4b 철회와 결제의 경쟁: 체인에 철회가 반영된 뒤에 커밋되는 결제는 거절돼야 한다 # 현재 APPROVED. gateway/src/gateway.ts revokeMandate()에서 DB 철회를 체인 호출보다 먼저 해야 한다
⚠ 6c topup Cart의 creditKrw가 결제액과 터무니없이 다르면 거절돼야 한다 # 현재 APPROVED, 지갑 +900,000,000. policy.ts ⑤에 creditKrw 범위 검사가 없다
⚠ 6d __proto__ 키: 서명·해시에 덮이지 않는 내용이 Cart·기록에 실리면 안 된다 # 현재 통과돼 기록에 저장된다. ledger/src/canon.ts sortKeys
⚠ 7b 세션만 가진 공격자가 새 기기 키를 등록해 위임장 발급·단계 상승 승인까지 하면 안 된다 # 현재 가능. gateway.ts registerDevice()는 세션만 확인한다(문서화된 모의 한계)
```

종료 코드 0. 추가 전 기준선은 45개 전부 통과였다. `npx tsc -p .`도 오류 없음.

## 확인하지 못한 것

- 컨트랙트를 실제 EVM에서 실행하지 않았다(포트 8545의 Hardhat은 다른 세션 것이라 건드리지 않았다). F6과 9번 통과 항목은 코드 검토 결과다.
- 실제 OpenAI 모델로는 돌리지 않았다(가짜 모델로 "모델이 최악으로 행동하는 경우"를 재현했다). 안전이 프롬프트에 의존하지 않는다는 점은 8b·8c로 확인했다.
- `app/`과 `ledger/src/verify.ts`는 이번 범위 밖이다. F5를 고칠 때 브라우저 검증기의 정본 함수도 함께 봐야 한다.
