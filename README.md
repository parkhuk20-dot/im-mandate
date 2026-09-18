# im-mandate

**공개 시연(배포본):** https://im-mandate.vercel.app — 로그인 없이 열립니다. 전부 모의이고, 배포본은 체인이 없어 앵커·철회 상태를 서버의 파일에서 읽으며(로컬 시연은 로컬 체인에서 읽습니다), 서버가 다시 뜨면 위임장·결제 기록이 초기화됩니다. 에이전트는 배포본에서 모의 계획으로 돕니다. 정본 시연은 아래 로컬 실행입니다.

대구 시민이 AI 에이전트에게 "모의 지역화폐로, 이 범위 안에서만" 결제를 맡기는 **위임 결제 게이트웨이**. 전부 모의다. 실제 은행·카드망·지역화폐·행정 시스템·체인과 연결되지 않는다.

- 명세(정본): [docs/spec.md](docs/spec.md) · 제안서: [docs/proposal.md](docs/proposal.md) · 시연 대본: [docs/demo.md](docs/demo.md) · 예상 질문: [docs/qa.md](docs/qa.md)
- 조사: [docs/research/](docs/research) · 검토: [docs/reviews/](docs/reviews)

## 실행

Node 24 이상(타입 제거 실행, `node:sqlite`).

```bash
npm install && npm --prefix ledger/chain install && npm --prefix app install
```

```bash
scripts/demo.sh
```

`http://127.0.0.1:5183`을 연다. 끝낼 때는 `scripts/demo.sh stop`. 띄울 때마다 로컬 체인과 게이트웨이 DB가 새로 시작된다(브라우저의 기기 키는 남는다). 다른 브라우저로 바꿔 열면 "기존 기기의 서명이 필요"하다고 나오니 `scripts/demo.sh`를 다시 실행한다.

에이전트를 Claude Sonnet으로 돌리려면 `.env`의 `ANTHROPIC_API_KEY`에 Anthropic 호환 키를 넣는다(주소 `ANTHROPIC_BASE_URL`, 모델 `ANTHROPIC_MODEL=claude-sonnet-4`는 채워져 있다). 키가 없으면 모의 계획으로 돈다. 바꾼 뒤에는 `scripts/demo.sh`를 다시 실행한다.

## 테스트

```bash
npm test
```

```bash
npm run typecheck && (cd app && npx tsc -b)
```

| 폴더 | 내용 |
|---|---|
| `gateway/` | 모의 은행. 검증 ①~⑧(`src/policy.ts`는 순수 함수), 멱등키, 단계 상승, 모의 지갑·연결계좌, 영수증 |
| `ledger/` | 추가 전용 기록·Merkle·앵커 어댑터(파일/로컬 EVM), `chain/contracts/MandateRegistry.sol`, 분쟁 검증기 `src/verify.ts`(브라우저·node 공용), 독립 스크립트 `scripts/verify-*.ts` |
| `merchants/` | 모의 가맹점 4곳(배달·충전소·행정 납부·악성) |
| `agent/` | 도구 4개짜리 에이전트(Anthropic Messages API로 Claude Sonnet, 또는 모의 계획) |
| `app/` | 사용자 앱(React·TS·Vite): 위임 발급·철회, 결제 확인, 이력, 분쟁 판정 |
| `scripts/` | `demo.sh`(시연 환경), `tamper-demo.ts`(은행 DB 변조 시연) |
