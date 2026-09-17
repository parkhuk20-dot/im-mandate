# 에이전트 결제 선례

확인일: 2026-09-17

## 요약 (3줄 이내)
- Visa "Intelligent Commerce Connect"는 2026-04-08 발표(1차 출처 확인)이며, GA는 2026년 6월로 보도되나 1차 출처로 정확한 GA 일자는 확인 못함. Visa·OpenAI(ChatGPT) 결제 연동은 Intelligent Commerce Connect 보도자료에 언급이 없는 **별개 발표**(2026-06-10~16)로, 기존에 "Connect 발표=6월 GA=OpenAI 통합"처럼 하나로 묶였던 것은 부정확하다.
- Mastercard "Agent Pay"의 최초 발표는 **2026년이 아니라 2025-04-29**다. "2026년 3월 유럽 첫 AI 에이전트 결제" 주장은 Santander·Mastercard 1차 보도자료로 사실 확인되며, 정확히는 2026-03-02 스페인 Santander와의 거래다(유럽 전역이 아니라 Santander 단일 사례). 싱가포르·말레이시아는 2026년 중 운영 개시가 다수 언론에 보도되나 1차 출처(mastercard.com)는 접근 차단(403)으로 축자 확인은 못했다.
- Google AP2(Intent/Cart/Payment Mandate, 2025-09-16 발표), OpenAI·Stripe ACP(2025-09-29 발표), Coinbase x402(2025년 5월 출시)는 모두 **2026년이 아니라 2025년** 발표다. 국내는 신한·하나카드가 SKT '모두의 AI' 컨소시엄에서 에이전트페이를 개발 중(2026-09-10 보도)이고 카카오페이가 x402 기반 양방향 에이전틱 결제를 실증(2026-09-15 보도)했으나, 지역화폐·행정납부에 AI 에이전트 위임 결제를 붙인 사례는 확인되지 않았다.

## 확인된 사실

### Visa
- Visa는 2026-04-08 "Intelligent Commerce Connect"를 발표. AI 에이전트 상거래를 위한 통합 결제 솔루션으로, 단일 통합으로 보안 결제 시작·토큰화·지출관리를 제공하고 Trusted Agent Protocol·MPP·ACP·UCP 등 주요 에이전트 프로토콜을 지원하며 AWS·Aldar·Highnote 등과 파일럿 중. 이름은 "Intelligent Commerce Connect"로 정확함. — https://usa.visa.com/about-visa/newsroom/press-releases.releaseId.22276.html (WebFetch로 원문 확인, 요약 아님) — 확인일 2026-09-17
- 위 보도자료 본문에는 **OpenAI 언급이 없음**(WebFetch로 직접 확인). — 동일 URL — 확인일 2026-09-17
- 복수의 2차 보도(thepaypers.com, techafricanews.com 등)는 Intelligent Commerce Connect의 GA(정식 서비스)가 2026년 6월로 예정되어 있다고 전하나, 이는 WebSearch 요약 결과이며 축자 확인 아님. Visa 1차 출처(investor.visa.com, usa.visa.com)에서 별도 GA 보도자료는 이번 조사에서 찾지 못함. — https://thepaypers.com/payments/news/visa-launches-intelligent-commerce-connect-for-agentic-payments (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17
- Visa와 OpenAI는 ChatGPT에 Visa 결제를 직접 연동하는 별도 파트너십을 발표. Axios는 2026-06-10, NPR은 2026-06-16 보도. 사용자가 Visa 카드를 ChatGPT에 연결하면 AI 에이전트가 Visa 가맹점(1.75억+ 곳)에서 실구매를 완료할 수 있고, 지출 한도·가맹점 화이트리스트·고액 승인 요구 등 사용자 통제 기능을 제공한다는 내용. 이 발표는 Intelligent Commerce Connect 보도자료와는 별개 문서/별개 타임라인이다(위 확인 사실 참고). — https://www.axios.com/2026/06/10/visa-chatgpt-agents-commerce , https://www.npr.org/2026/06/16/nx-s1-5853914/visa-and-openai-integrate-visas-secure-global-payment-directly-into-chatgpt (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17

### Mastercard
- Mastercard는 **2025-04-29**(2026년 아님) "Agent Pay"를 최초 발표. Microsoft·IBM·Salesforce·Checkout.com이 런칭 파트너. — https://www.mastercard.com/news/press/2025/april/mastercard-unveils-agent-pay-pioneering-agentic-payments-technology-to-power-commerce-in-the-age-of-ai/ (WebSearch 요약, 축자 확인 아님 — 1차 출처 URL이나 WebFetch로 직접 재확인은 못함) — 확인일 2026-09-17
- Santander와 Mastercard는 2026-03-02(보도자료 URL 경로에 "2026/santander-and-mastercard..." 표기) "유럽 최초의 AI 에이전트에 의한 종단간(end-to-end) 실거래 결제"를 완료했다고 발표. 통제된 환경에서 Santander의 실제 결제 인프라를 통해 처리되었으며, Microsoft Azure OpenAI Service·Copilot Studio·PayOS와 연동. 이 사례 이전에 미국(Citi·US Bank), 호주(1월, Commonwealth Bank), 뉴질랜드(2월, Westpac) 순으로 인증된 에이전틱 거래가 있었다고 함께 보도됨. — https://www.mastercard.com/news/europe/en/newsroom/press-releases/en/2026/santander-and-mastercard-complete-europe-s-first-live-end-to-end-payment-executed-by-an-ai-agent/ , https://www.santander.com/en/press-room/press-releases/2026/03/santander-and-mastercard-complete-europes-first-live-end-to-end-payment-executed-by-an-ai-agent (양사 1차 보도자료, WebSearch 요약 기준 — 축자 확인 아님) — 확인일 2026-09-17
- 즉 "2026년 3월 유럽 첫 AI 에이전트 결제" 주장은 **Santander 단일 은행과의 거래**를 가리키는 것으로, "유럽 전역 상용화"를 뜻하지 않는다. 기존에 "싱가포르·말레이시아 운영"과 나란히 적으면 세 지역이 동일 시점·동일 단계처럼 보일 수 있어 구분이 필요하다.
- 싱가포르·말레이시아는 UOB 등 현지 은행과 함께 2026년 중 에이전틱 거래를 운영(라이브)한다고 다수 2차 매체가 보도(electronicpaymentsinternational.com "goes live", theasianbanker.com). Mastercard 1차 보도자료(mastercard.com/news/ap/...)는 이번 조사에서 HTTP 403으로 접근하지 못해 정확한 개시일·"파일럿 vs 상용" 여부는 축자 확인하지 못함. Mastercard는 싱가포르에 지역 AI Centre of Excellence를 2026년 하반기 개소 예정이라고 함께 보도됨. — https://www.electronicpaymentsinternational.com/news/mastercard-agentic-payments-singapore-malaysia/ , https://www.theasianbanker.com/press-releases/mastercard-rolls-out-agentic-transactions-in-asean-and-plans-singapore-ai-centre-of-excellence (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17
- Mastercard는 2026-06-10 "Agent Pay for Machines"(기계 간 초고속 상시 결제)를 별도로 발표. 이는 2025년 Agent Pay의 확장이며 사람-에이전트 결제가 아니라 에이전트-에이전트/기계 간 결제에 초점. — https://www.mastercard.com/global/en/news-and-trends/press/2026/june/mastercard-launches-agent-pay-for-machines.html (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17

### Google AP2 (Agent Payments Protocol)
- Google은 **2025-09-16**(2026년 아님) AP2를 발표. PayPal·Mastercard·American Express·Adyen·Coinbase·Salesforce·ServiceNow·Worldpay·JCB·UnionPay International·Etsy 등 60여 개 결제·기술 파트너와 공동. — https://cloud.google.com/blog/products/ai-machine-learning/announcing-agents-to-payments-ap2-protocol (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17
- 공식 스펙 사이트(ap2-protocol.net)에서 세 Mandate의 정의를 WebFetch로 직접 확인(원문 인용):
  - Intent Mandate: "This VC captures the conditions under which an AI Agent can make a purchase on behalf of the user, particularly in 'human-not-present' scenarios."
  - Cart Mandate: "This VC captures the user's final, explicit authorization for a specific cart, including the exact items and price, in 'human-present' scenarios."
  - Payment Mandate: "A separate VC shared with the payment network and issuer, designed to signal AI agent involvement and user presence (human-present or not)."
  - 검증 가능한 자격증명(VC) 사용은 동일 페이지에서 명시적으로 확인됨: "The Agent Payments Protocol engineers trust in the system using Verifiable Credentials (VCs). VCs are tamper-evident, cryptographically signed digital objects." — https://ap2-protocol.net/en/ (WebFetch로 스펙 페이지 직접 확인) — 확인일 2026-09-17

### OpenAI·Stripe ACP(Agentic Commerce Protocol)
- Stripe는 **2025-09-29**(2026년 아님) ACP를 발표(WebFetch로 원문 확인). ACP는 가맹점과 AI 에이전트 간 "공유 언어"를 만드는 개방형 표준으로, 상품·가격·결제정보를 에이전트가 이용 가능한 형태로 노출하고 결제 자격증명 보호·사기방지를 제공하며 Stripe 이외 결제 제공자도 채택 가능하다고 명시. 초기 구현은 ChatGPT 사용자가 Etsy 및 Shopify 입점몰(Glossier·Vuori·Spanx·SKIMS 등)에서 채팅 내 구매. — https://stripe.com/newsroom/news/stripe-openai-instant-checkout (WebFetch로 원문 확인) — 확인일 2026-09-17

### Coinbase x402
- x402는 Coinbase가 2025년 5월 공개한 프로토콜로, HTTP 402 상태코드를 활용해 스테이블코인으로 API·앱·AI 에이전트 간 즉시 결제를 가능하게 함. Coinbase와 Cloudflare가 2025년 9월 x402 재단 설립 의사를 발표했고, Google·Microsoft·AWS가 지원, Amex·Mastercard·Visa도 초기 지지 의사를 밝혔다고 보도됨. — https://www.coinbase.com/developer-platform/discover/launches/x402 , https://www.coinbase.com/blog/coinbase-and-cloudflare-will-launch-x402-foundation (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17

### 국내 사례
- 신한카드·하나카드가 SK텔레콤 '모두의 AI' 컨소시엄의 금융 파트너로 참여해 AI 에이전트가 이용자를 대신 결제하는 '에이전트 페이' 표준 규격을 공동 구축한다고 2026-09-10 보도(뉴시스 등 다수 매체 동시 보도). 과학기술정보통신부가 8월 말 SKT를 최종 사업자 컨소시엄 중 하나로 선정했고, 목표는 12월 일반 서비스 출시. 대화창 이탈 없는 결제, 실시간 이상거래탐지(FDS), 보상·분쟁해결 체계를 특징으로 언급. — https://www.newsis.com/view/NISX20260910_0003784797 (WebFetch로 원문 확인) — 확인일 2026-09-17
- 카카오페이는 리눅스재단 산하 x402 재단의 창립 멤버로 참여(국내 결제사 중 최초·유일이라고 보도)했고, 2026-09-15 보도로 AI 에이전트를 통한 '에이전틱 결제'를 구매·판매 양방향에서 실증 완료했다고 발표. 구매 측면은 사용자가 구매권한·결제한도를 설정하면 AI가 범위 내에서 결제를 실행하는 방식, 판매 측면은 기업이 API·데이터를 외부 AI 에이전트에 판매하고 스테이블코인으로 정산하는 방식. 현재는 기술 실증 단계이며 국내 규제 정비에 맞춰 상용화를 추진할 계획이라고 명시. — https://www.e-science.co.kr/news/articleView.html?idxno=135483 (WebFetch로 원문 확인) — 확인일 2026-09-17
- 코나아이(지역사랑상품권 대행사 중 하나)가 '코나 에이전트'라는 AI 에이전트를 구축 중이며, 오픈 API로 지자체·지역 기업이 배달·택시호출·기부·지역소식·복지급여를 결제 기능과 결합할 수 있도록 지원한다고 2026-07-30 보도. 다만 이는 코나아이 플랫폼 내부·B2G 연동 성격의 AI 에이전트이며, "이용자가 AI 에이전트에 지역화폐 결제를 위임"하는 소비자向 사례로 명확히 서술되지는 않음. — https://m.news.nate.com/view/20260730n30746 (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-17

## 확인되지 않은 것
- Mastercard Agent Pay의 싱가포르·말레이시아 "운영"이 정식 상용 서비스인지 제한적 파일럿인지, 정확한 개시일이 언제인지는 1차 출처(mastercard.com) 접근 차단으로 확인되지 않음.
- Visa Intelligent Commerce Connect의 정확한 GA(정식 출시) 일자는 1차 출처로 확인되지 않음(2차 보도는 "2026년 6월"이라고 전함).
- 국내(대한민국)에서 은행·카드사가 Visa Intelligent Commerce, Mastercard Agent Pay, Google AP2, OpenAI·Stripe ACP를 실제 도입·연동했다는 사례는 확인되지 않음. 검색어: "Visa Intelligent Commerce 한국", "Mastercard Agent Pay 국내 은행", "AP2 국내 은행 도입".
- **지역화폐(지역사랑상품권) 또는 행정 납부(과태료·수수료)에 AI 에이전트 위임 결제를 붙인 사례**는 국내외 모두 확인되지 않음. 검색어: "지역화폐 AI 에이전트 결제 위임 지역사랑상품권", "local currency government voucher AI agent delegated payment pilot", "과태료 AI 에이전트 자동납부 행정 결제 사례". 코나아이의 '코나 에이전트'(위 확인된 사실)가 방향성상 가장 근접하나 소비자 위임 결제 사례로 명시되지는 않음.

## 제안서에 쓸 수 있는 문장 (출처 포함)
- "글로벌 카드·빅테크는 2025년 하반기부터 에이전트 결제 표준을 잇달아 내놓았다. Google AP2(2025-09-16, cloud.google.com), OpenAI·Stripe ACP(2025-09-29, stripe.com), Mastercard Agent Pay(2025-04-29 최초 발표)가 그 예다. 2026년 들어서는 Visa가 Intelligent Commerce Connect(2026-04-08, usa.visa.com)를 내놓았고, Mastercard·Santander가 2026-03-02 유럽 최초의 AI 에이전트 종단간 실거래를 완료했다(mastercard.com, santander.com)."
- "AP2는 Intent Mandate·Cart Mandate·Payment Mandate라는 세 종류의 검증 가능한 자격증명(Verifiable Credential)으로 에이전트의 권한 범위·사용자 승인·결제 실행을 각각 증명한다(ap2-protocol.net). 본 프로젝트의 '위임 원장'은 이 구조에서 착안해, 대구로페이 범위 안에서의 위임 범위(Intent)와 실행 기록(Payment)을 국내 규제 맥락에 맞게 재구성한 것이다."
- "국내에서는 신한카드·하나카드가 SK텔레콤 '모두의 AI' 컨소시엄에서 에이전트 페이 표준을 구축 중이고(2026-09-10, newsis.com), 카카오페이는 x402 기반 양방향 에이전틱 결제를 기술 실증했다(2026-09-15, e-science.co.kr). 그러나 두 사례 모두 전국 단위 신용카드·스테이블코인 결제에 초점이 있고, 지역화폐나 행정 납부에 AI 에이전트 위임 결제를 적용한 사례는 국내외에서 확인되지 않았다. 본 프로젝트(im-mandate)는 이 공백을 대구로페이·행정 수수료라는 구체적이고 규제가 명확한 영역에서 검증하려는 시도다."
