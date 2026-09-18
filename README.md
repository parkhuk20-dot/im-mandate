# im-mandate

**공개 시연(배포본):** https://im-mandate.vercel.app — 로그인 없이 열립니다. 전부 모의이고, 배포본은 체인이 없어 앵커·철회 상태를 서버의 파일에서 읽으며(로컬 시연은 로컬 체인에서 읽습니다), 서버가 다시 뜨면 위임장·결제 기록이 초기화됩니다. 에이전트는 배포본에서 모의 계획으로 돕니다. 정본 시연은 아래 로컬 실행입니다.

대구 시민이 AI 에이전트에게 "모의 지역화폐로, 이 범위 안에서만" 결제를 맡기는 **위임 결제 게이트웨이**. 전부 모의다. 실제 은행·카드망·지역화폐·행정 시스템·체인과 연결되지 않는다.

- 명세(정본): [docs/spec.md](docs/spec.md) · 제안서: [docs/제안서.md](docs/제안서.md) · 시연 대본: [docs/시연대본.md](docs/시연대본.md) · 예상 질문: [docs/예상질문과답.md](docs/예상질문과답.md)
- 조사: [docs/research/](docs/research) · 검토: [docs/reviews/](docs/reviews)

## 실행

Node 24 이상(타입 제거 실행, `node:sqlite`).

```bash
npm install && npm --prefix ledger/chain install && npm --prefix app install
```

```bash
scripts/demo.sh
```

`http://127.0.0.1:5183`을 연다. 다시 켜도 위임장·결제 기록이 이어진다(블록체인 서버를 켜 둔다). 처음부터 하려면 `scripts/demo.sh --fresh`. 끄기는 `scripts/demo.sh stop`(블록체인은 켜 둠), 모두 끄려면 `scripts/demo.sh stop --all`(다음에 켜면 기록 초기화). 처음 연 브라우저가 기기로 등록되므로, 다른 브라우저에서는 위임장에 서명할 수 없다.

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
