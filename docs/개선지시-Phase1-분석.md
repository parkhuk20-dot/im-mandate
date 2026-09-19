# iM 위임결제 개선 지시문 — Phase 1 분석 보고

- 작성 2026-09-19. 코드는 한 줄도 고치지 않았다(`git status`에 수정 파일 없음). 이 파일만 새로 만들었다.
- 분석 대상: https://im-mandate.vercel.app 에 배포된 코드 = `github.com/parkhuk20-dot/im-mandate` 커밋 `f10024d`.
  지시문에 적힌 저장소(`github.com/hissuuummin/IMbank_1365`)는 이 배포본의 저장소가 아니다. 그 저장소는 **확인 못 함**.
- 용어 대응: 지시문의 "MY" 탭은 이 앱에 없다. 하단 탭은 홈·맡기기·이력·**전체**다(`app/src/App.tsx:25`). 아래에서 "MY"는 "전체" 탭으로 읽었다.
- 실행 근거: 배포본에 새 방문자로 재현 스크립트를 돌렸다(아래 "재현 로그"). 배포본 에이전트는 모의 모드다(운영 환경변수에 `ANTHROPIC_API_KEY` 없음, `vercel env ls production`으로 확인. 분기는 `api/index.ts:178`).

## 1. STEP_UP_REQUIRED가 생성되는 위치와 조건

생성 지점은 한 곳이다. `gateway/src/policy.ts` `evaluate()`가 ①~⑦을 모두 통과한 뒤 `stepUpReasonsOf()`가 사유를 하나라도 내면 STEP_UP_REQUIRED다.

```ts
// gateway/src/policy.ts:58-60
const stepUpReasons = i.skipStepUp ? [] : stepUpReasonsOf(m, c.merchantId, total, i.now, i.paidMerchantBefore);
return { decision: stepUpReasons.length ? "STEP_UP_REQUIRED" : "APPROVED", ... };
```

사유 3가지(`gateway/src/policy.ts:29-37`):

| 사유 | 조건 | 라인 |
|---|---|---|
| `OVER_AMOUNT` | 결제액 > 위임장 `stepUp.overKrw` | :31 |
| `FIRST_TIME_MERCHANT` | `stepUp.firstTimeMerchant`가 true이고, 가맹점이 위임장 `scope.merchantIds`에 ID로 없고, **이 위임장으로** 그 가맹점에 승인된 결제가 없음 | :33 |
| `OUTSIDE_ACTIVE_HOURS` | KST 현재 시각이 `stepUp.activeHours` [from, to) 밖 | :34-35 |

"이 위임장으로 승인된 결제가 있는가"는 게이트웨이가 DB에서 읽어 넣는다(`gateway/src/gateway.ts:169`).
STEP_UP_REQUIRED는 결제 요청 기록과 `payments` 행으로 저장되고 챌린지(5분 유효, `gateway.ts:34`, `:203-206`)를 만든다. 사용자가 기기 키로 승인하면 `resolveStepUp()`이 ①~⑦을 다시 돌린 뒤 실행한다(`gateway.ts:237-266`, `skipStepUp: true`).
나머지 `STEP_UP` 문자열(`gateway.ts:232~262`, `agent.ts:19`, `tools.ts:92`, `verify.ts:84,126`)은 생성이 아니라 조회·전달·표시다.

## 2. 자연어 요청 → 기록까지의 실제 호출 체인

별도의 "intent 추출" 단계는 **없다**. 모의 모드는 요청 문장을 정규식으로 분기하고, Claude 모드는 모델이 도구를 직접 고른다. 구조화된 intent 객체는 만들지 않는다.

1. `App.tsx` `AgentChat.send()` → `api.run()` (`app/src/api.ts:58`) → `POST /api/agent/run`
2. 배포: `api/index.ts:173-179` / 로컬: `agent/src/server.ts:27` → `runAgent()` (`agent/src/agent.ts:139`)
3. 모드 분기 `agent.ts:142`: `runMock()` (`:24`) 또는 `runModel()` (`:107`)
4. `AgentRun.context()` (`agent/src/tools.ts:53`) → `GET /agent/mandates` → `Gateway.agentMandates()` (`gateway.ts:132`, ACTIVE만)
5. 모의 모드 분기(정규식): 충전 `agent.ts:36` → 납부 `:46` → 특가·도시락 `:53` → 점심·주문 `:62` → 그 외 `:69-70`
6. `AgentRun.listMerchants()` (`tools.ts:60`) → 각 가맹점 `/catalog`
7. `AgentRun.getQuote()` (`tools.ts:70`) → 가맹점 `/quote`(가맹점이 Ed25519로 서명한 Cart)
8. `AgentRun.requestPayment()` (`tools.ts:84`) → 멱등키 `sha256(runId:cartId)` (`:88`) → `POST /payments` (`gateway/src/server.ts:113`)
9. `Gateway.pay()` (`gateway.ts:180`): 멱등키 재전송 확인 `:183-189` → 체인 상태 조회 `:193` → 트랜잭션 안에서 `judge()` `:159` → `evaluate()` (`policy.ts:39`) → 승인이면 `settle()` `:173` / 확인 필요면 챌린지 `:203` → `ledger.append(PAYMENT_REQUEST)` `:207` → `INSERT payments` `:219`
10. 앵커링: 로컬은 게이트웨이가 60초마다 `ledger.anchor()` (`gateway/src/server.ts:166`). 배포본에는 주기 실행이 없고, 사용자가 "기록 지금 확정하기"를 누를 때만 `POST /anchor` (`app/src/api.ts:55`)

## 3. 위임장(mandate) 데이터 구조

`ledger/src/types.ts:9-17`:

```ts
type IntentMandateCore = {
  type; mandateId; principalId; agentId; deviceKeyId;
  scope: { merchantIds: string[]; categories: string[]; actions: Action[] };
  limits: { perTransactionKrw; monthlyKrw };
  stepUp: { overKrw; firstTimeMerchant: boolean; activeHours: { from; to } };
  validFrom; validUntil; issuedAt; nonce;
};
type IntentMandate = IntentMandateCore & { hash; userSignature };
```

| 필드 | 검증에 쓰이는 곳 |
|---|---|
| `agentId` | `policy.ts:43`(0단계) |
| `mandateId`, `principalId`, `deviceKeyId`, `hash`, `userSignature` | ① 서명 `gateway.ts:161,165` |
| `scope.merchantIds` / `categories` / `actions` | ④ 범위 `policy.ts:25-26`. `merchantIds`는 `FIRST_TIME_MERCHANT` 면제에도 쓰임(`:33`) |
| `limits.perTransactionKrw` | ⑥ `policy.ts:49` |
| `limits.monthlyKrw` | ⑦ `policy.ts:50` |
| `stepUp.*` | ⑧ `policy.ts:31-35` |
| `validFrom`, `validUntil` | ③ `policy.ts:46` |
| `type`, `issuedAt`, `nonce` | 판정에는 안 쓰인다. 해시에 포함돼 같은 위임장의 재등록을 막는 데만 쓰인다(`gateway.ts:88`) |

- 상태(ACTIVE/REVOKED)는 위임장 본문이 아니라 DB `mandates.status` 컬럼과 체인 상태에 있다. ②단계가 둘 다 본다(`policy.ts:45`).
- 지시문 2-2 스키마와 비교해 **없는 것**: `daily_limit`, `daily_count_limit`, `allowed_merchant_groups`, `allowed_recipients`, 상태 `PAUSED`·`EXPIRED`, 위임장 안의 `anchor` 필드. 체인 참조는 기록의 `extra.chainRef`에 있다(`gateway.ts:94`).
- 업종(`categories`)이 지시문의 "가맹점군"과 가장 가깝다. 배달 템플릿은 업종 `food_delivery` 전체를 허용한다(`app/src/mandate.ts:15`).

## 4. 실행 실패 시 사용자 문구는 누가 만드는가

| 경우 | 출처 | 위치 |
|---|---|---|
| 은행 거절(DENIED) 사유 → 문장 | 에이전트 서버 코드의 상수 표 | `agent/src/tools.ts:14-27` `explain()`. 표에 없는 코드는 "은행이 결제를 거절했어요(CODE)" |
| 승인·확인 필요 문장 | 에이전트 서버 코드(모의 모드) | `agent/src/agent.ts:17-21` `summarize()` |
| 위임장 없음, 요청 이해 못 함 등 | 모의 에이전트에 박힌 문자열 | `agent.ts:26, 31, 38, 47, 66, 69-70` |
| Claude 모드의 최종 문장 | **LLM 생성** (`plain`을 참고로 받음) | `agent.ts:113-115`, 프롬프트 규칙 5 `:86` |
| 확인 필요 사유 표시, 이력 배지 | 프론트엔드 상수 | `App.tsx:11` `REASON_KO`, `:12` `DECISION_BADGE` |
| 분쟁 판정 문구 | 검증기 코드 | `ledger/src/verify.ts:129` |

같은 사유의 문구가 에이전트 서버·프론트·검증기 세 곳에 흩어져 있고 단일 출처가 없다. 배포본은 모의 모드라 현재 LLM이 문구를 만드는 경로는 실행되지 않는다.

## 5. 블록체인 실구현 상태

| 환경 | 판정 | 근거 |
|---|---|---|
| 로컬 시연(`scripts/demo.sh`) | **실제 체인 트랜잭션 발생**. 단 공개 테스트넷이 아니라 로컬 개발 체인(Hardhat, chainId 31337, 포트 8546) | `EvmAnchorAdapter` `ledger/src/anchor.ts:72-117`(ethers로 `register`/`revoke`/`anchor` 트랜잭션 전송, 블록 대기). 컨트랙트 `ledger/chain/contracts/MandateRegistry.sol` |
| 배포본(im-mandate.vercel.app) | **로컬 해시 계산만**(체인 없음). Merkle 루트와 위임장 상태를 JSON 파일에 쓰고 Redis에 보관 | `api/index.ts:123` `FileAnchorAdapter`, `anchor.ts:21-48`. 화면 배너에 "배포본: 체인 없음"이라고 표기돼 있다 |

"문자열 목업"은 아니다. 해시(sha256), Merkle 루트, 서명(ES256·Ed25519)은 두 환경 모두 실제로 계산하고 검증한다.

- **체인에 올라가는 것(로컬)**:
  - 위임장 해시 등록(`MandateRegistered`)
  - 철회(`MandateRevoked`)
  - 기록 묶음의 Merkle 루트(`Anchored`, 60초마다)
  - 이벤트 정의는 `MandateRegistry.sol:19-21`에 있다.
- **원장 기록 종류**: `MANDATE_REGISTERED`(`gateway.ts:94`), `MANDATE_REVOKED`(`:119`), `MANDATE_REVOKE_ANCHORED`(`:125`), `PAYMENT_REQUEST`(`:208`), `STEP_UP`(`:258`). 각 기록은 이전 기록 해시로 이어지고(`ledger/src/ledger.ts:55-58`), 결제 기록은 Merkle 루트로만 체인에 간다.
- **컨트랙트 주소(로컬)**: `0x5FbDB2315678afecb367f032d93F642f64180aa3` (`ledger/data/chain.json`). Hardhat 새 노드에서 첫 배포 시 항상 나오는 주소다. 공개 익스플로러는 없다.
- **없는 것**:
  - 공개 테스트넷 연동과 익스플로러 링크
  - 위임 변경(한도 상향) 기능 자체
  - 배포본의 체인 기록
- 자동 테스트: 로컬 체인에 실제로 붙는 테스트 1건이 있다. 이번 분석에서는 체인을 띄워 **다시 실행하지 않았다**(나머지 77건은 파일 앵커로 실행했고 통과했다. 아래 참고).

## 6. 홈의 "기기 키"와 MY(전체)의 "기기 키"

**같은 데이터, 다른 표시 요소다.** 데이터는 `App.tsx:29` `device` 상태 하나이고, `loadOrCreateDeviceKey()`(`app/src/device.ts:34`, IndexedDB에 내보낼 수 없는 P-256 키)에서 온다.

- 상단 바의 "시연 사용자 · 기기 키 xxxxxx"(`App.tsx:72`): 홈만이 아니라 모든 탭 상단에 보인다. ID 6자리만 표시한다.
- 홈 바로가기 "기기 키" 버튼(`:125`): 전체 탭으로 이동만 한다.
- 전체 탭 "내 기기 키" 카드(`:326`): 전체 ID와 설명을 보여 준다.

## 7. 홈 "AI에게 맡긴 일"과 MY(전체) "모든 위임"

**같은 데이터 소스다.** 둘 다 `api.mandates()` → `GET /mandates` → `Gateway.listMandates()`(`gateway.ts:106`)의 결과(`App.tsx` `mandates` 상태)를 쓴다.

- 홈: `mandates.filter(ACTIVE)`(`App.tsx:64`)만 보여 주고, 행마다 철회 버튼이 있다(`:144-147`, `MandateRow`).
- 전체: 철회된 것까지 전부 보여 주고, 해시 앞부분과 상태 배지가 있다. 철회 버튼은 없다(`:328-336`).

## 8. 자동충전 기능의 위치

전용 라우트는 없다. 충전은 일반 결제 경로를 그대로 탄다.

- **판단**: 모의 에이전트 `agent/src/agent.ts:36-43`. 요청 문장에서 기준액(기본 10,000원)과 액면(기본 30,000원)을 뽑고, 잔액이 기준 미만일 때만 결제를 요청한다.
- **가맹점**: `merchants/src/merchants.ts:63-67` `topup-mock`. 모의 할인 7%로, 액면 30,000원이면 결제액 27,900원이다.
- **위임 템플릿**: `app/src/mandate.ts:16`
- **게이트웨이**:
  - 적립액 검사 `creditOk()`: `policy.ts:18-21`
  - 연결계좌 차감, 지갑 적립: `gateway.ts:174-175`
- **라우트 경로**: `/api/agent/run` → `/api/m/<sid>/topup-mock/quote` → `/api/gw/payments`

"자동"이라는 이름과 달리 백그라운드에서 돌지 않는다. 사용자가 그 문장을 보낼 때 한 번 조건을 확인하고 실행한다.

## 9. 시연·리셋 도구의 위치와 접근 경로

| 도구 | 위치 | 누가 접근 |
|---|---|---|
| "🎬 시연 도구: 기록 지금 확정하기" | `App.tsx:338-343`(전체 탭), `POST /anchor` | 모든 사용자(일반 UI에 노출) |
| 분쟁 화면 "지금 확정하고 다시 확인하기" | `app/src/Dispute.tsx:26,37` | 모든 사용자 |
| "특가 도시락 시켜줘 (악성 가맹점 시연)" 칩 | `App.tsx:208`. 에이전트를 모의 모드로 강제 | 홈 AI 대화, 모든 사용자 |
| 처음부터 다시(리셋) | `scripts/demo.sh --fresh` | 로컬 터미널만 |
| 기록 변조 시연 | `scripts/tamper-demo.ts` | 로컬 터미널만 |

- 배포본에는 리셋 도구가 없다. 새 브라우저나 시크릿 창에서 열면 새 방문자로 처음부터 시작한다(`app/src/api.ts:17` localStorage 방문자 ID).
- `/__demo` 라우트나 `?dev=1`은 없다.

## 10. 첫 결제에서 확인(승인)이 뜬 실제 원인

재현 결과 R5는 `STEP_UP_REQUIRED(FIRST_TIME_MERCHANT)`이고, 사유는 이것 하나다.

코드 근거:
1. 앱이 만드는 위임장은 템플릿과 무관하게 항상 `firstTimeMerchant: true`다(`app/src/mandate.ts:34`).
2. 배달 템플릿은 가맹점 ID 없이 업종만 허용한다: `target: { category: "food_delivery" }` → `merchantIds: []`(`mandate.ts:15, 32`).
3. 그래서 `policy.ts:33`의 조건 세 개가 모두 참이 된다:
   - 가맹점이 `merchantIds`에 없다.
   - 새 위임장이라 그 가맹점에 승인된 결제가 없다(`gateway.ts:169`, 위임장 단위로 센다).
   - 결과: `FIRST_TIME_MERCHANT`

금액 11,500원은 `overKrw` 15,000원 이하라 `OVER_AMOUNT`는 아니다. 재현 시각이 KST 13:49라 `OUTSIDE_ACTIVE_HOURS`도 아니다. 다만 07:00~23:00 밖이라면 이 사유도 붙는다(`mandate.ts:34` 기본값, `policy.ts:34-35`).

과태료·충전 템플릿은 가맹점 ID를 지정하므로 첫 결제에서도 `FIRST_TIME_MERCHANT`가 붙지 않는다. 금액도 각각 32,000 ≤ 40,000, 27,900 ≤ 30,000이라 `OVER_AMOUNT`가 아니다.

즉 "처음 보는 가게라 묻는다"는 현재 설계 그대로의 동작이다. 지시문 2-1이 바꾸려는 지점과 정확히 같다.

## 11. 위임 생성 진입점

| # | 위치 | 코드 | 결과 |
|---|---|---|---|
| 1 | 홈 상단 배너 "맡기러 가기" | `App.tsx:113` | 맡기기 화면(기본 배달 템플릿) |
| 2 | 홈 바로가기 "맡기기" | `:122` | 같음 |
| 3 | 홈 "AI에게 맡긴 일"이 비었을 때 "맡기러 가기" | `:146` | 같음 |
| 4 | 하단 탭 "맡기기" | `:25, :86` | 같음 |
| 5 | AI 대화의 "○○ 위임장 만들러 가기" | `:199` (2026-09-18 추가, `f10024d`) | 맡기기 화면, 요청에 맞는 템플릿이 미리 선택됨 |
| - | 전체(MY) 탭 | - | 진입점 없음 |

5개 모두 같은 `Delegate` 컴포넌트(`App.tsx:260`)로 간다. 서명까지 끝나는 경로도 하나뿐이다: "내 기기 키로 서명하고 맡기기" → `signMandate()` + `api.issue()`(`:268`) → `POST /mandates` → `Gateway.registerMandate()`(`gateway.ts:82`, 서명 검증 → 체인(배포본은 파일) 등록 → DB 저장).

서명 없이 위임을 만드는 경로는 없다.

## 12. 서명한 위임이 이후 요청에서 매칭되지 않는 경우

**맞는 종류의 ACTIVE 위임이 있는데 매칭되지 않는 경우는 재현하지 못했다.**
- 에이전트는 자기 ID의 ACTIVE 위임을 전부 받는다(`gateway.ts:133`). 앱이 넣는 `agentId`(`mandate.ts:31`)와 배포본의 에이전트 토큰 매핑(`api/index.ts:123`)은 모두 `im-mandate-agent`다.
- R5에서 배달 위임을 발급한 직후 요청이 바로 매칭됐다.

사용자에게 "위임장이 없다"처럼 보이는 경로는 다음과 같다.

| 원인 분류 | 내용 | 코드 | 재현 |
|---|---|---|---|
| 요청 분기가 위임 확인보다 먼저 | 모의 에이전트가 문장 키워드로 먼저 분기한다. 키워드가 없으면 위임 유무와 상관없이 "잘 모르겠어요" | `agent.ts:36,46,53,62,69-70` | R3 |
| 문구 불일치 | 주문 위임이 없을 때와 예산 안에 메뉴가 없을 때 같은 문구("메뉴를 찾지 못했어요")를 쓴다. "위임장이 없어요"가 아니라서 대화의 위임 만들기 버튼(`App.tsx:199`, 정규식)도 뜨지 않는다 | `agent.ts:64-66` | R2 |
| 세션 초기화 | 방문자 ID가 브라우저 localStorage에 있다. 다른 브라우저, 시크릿 창, 사이트 데이터 삭제 시 새 사용자가 되어 이전 위임이 안 보인다(설계상 동작) | `app/src/api.ts:17` | 재현 안 함(동작 원리상 확실) |
| 저장소 분리(과거) | ① 로컬 `demo.sh`가 시작할 때마다 DB를 지움 → 9/18 수정 ② 배포본 인스턴스마다 DB가 따로 → 9/18 Redis 연결로 수정(`6be67f6`) | - | 현재 재현 안 됨 |
| 기기 시계 | `validFrom`이 브라우저 시각이다(`mandate.ts:35`). 브라우저 시계가 서버보다 빠르면 매칭은 되지만 ③에서 `MANDATE_NOT_YET_VALID`로 거절된다(`policy.ts:46`) | - | **확인 못 함** |

카테고리 값 불일치와 서명 상태 미반영은 코드에서 찾지 못했다. 등록은 동기로 끝나고, 성공 응답 뒤 목록을 다시 읽는다.

## 재현 로그 (배포본, 새 방문자, 2026-09-19 13:49 KST)

`scratchpad/phase1-repro.ts`의 출력 원문:

```
기기 등록 201
R1 위임 0개, 점심: 맡기신 위임장이 없어요. 앱에서 먼저 위임장을 만들어 주세요. | steps=
충전 위임 발급(앱 템플릿 값) 201
R2 충전 위임만 있는데 점심: 맡기신 범위와 예산 안에서 주문할 수 있는 메뉴를 찾지 못했어요. | steps=list_merchants
R3 키워드 밖 요청: 어떤 일을 맡기시는지 잘 모르겠어요. | steps=list_merchants,ask_user
R4 충전 위임만 있는데 과태료: 납부를 맡기신 위임장이 없어요. | steps=list_merchants
배달 위임 발급(앱 템플릿 값) 201
R5 첫 점심: 5개 메뉴를 배달비·할인까지 비교했더니 모의 한식당 비빔밥이 가장 저렴해요. 비빔밥 주문 11,500원은 직접 확인이 필요해요. 앱에서 금액과 상대를 보고 승인해 주세요. | steps=list_merchants,get_quote,request_payment:STEP_UP_REQUIRED(FIRST_TIME_MERCHANT)
KST 지금 2026-09-19T13:49:56+09:00
```

## 빌드·타입체크·테스트 (코드 변경 없음)

```
app tsc OK
✓ built in 75ms
ℹ tests 77
ℹ pass 77
ℹ fail 0
ℹ skipped 0
```

## Phase 2~4 전에 결정이 필요한 것

1. **블록체인 목표치(지시문 4-3)**: 로컬에는 실제 체인 트랜잭션이 있지만 배포본은 체인이 없고, 공개 테스트넷과 익스플로러도 없다. 다음 셋 중 하나를 정해야 한다.
   - (a) 공개 테스트넷(예: Sepolia)에 위임 생성·철회를 올린다. 테스트넷 지갑과 RPC 키가 필요하다.
   - (b) 로컬 체인 시연만 유지하고, 배포본에는 "로컬 해시 체인(테스트넷 미연동)"이라고 표기한다.
   - (c) 철회 1건만 테스트넷에 올린다.
2. **스키마 변경 범위**: 지시문 2-2는 필드 이름을 snake_case로 쓰고(`per_tx_limit`) 업종 값을 대문자로 쓴다(`FOOD_DELIVERY`). 현재는 camelCase와 소문자다. 그런데 "기존 환경변수·라우트·데모 시드를 임의로 바꾸지 않는다"는 금지사항이 있다. 기존 이름을 유지하고 새 필드만 추가할지 정해야 한다. 기존 위임장 해시·서명·테스트 77건이 이 형식에 묶여 있다.
3. **판정 구조 변경(2-3, 2-4)**:
   - 현재 순서는 "서명 → 체인 철회 → 기간 → 범위 → 가맹점 서명 → 1회 한도 → 월 한도·잔액 → 확인 필요"이고, 한도 초과는 **DENY**다(`policy.ts:49-50`).
   - 지시문은 한도 초과를 **STEP_UP**으로, 멱등 중복을 **DENY/DUPLICATE_REQUEST**로 바꾼다. 현재 멱등 중복은 저장된 응답을 그대로 돌려준다(`gateway.ts:183-189`).
   - 분쟁 검증기(`ledger/src/verify.ts`)가 같은 `evaluate()`를 다시 돌리므로 함께 바뀐다.
