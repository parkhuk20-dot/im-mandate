# 심사위원 검토(judge-2026-09-18) 후속 조사

확인일: 2026-09-18

## 요약 (3줄 이내)
- 전자금융거래법 제2조 제10호(접근매체 정의)와 제6조 제3항(양도·대여 금지)의 축자 원문을 국가법령정보 공동활용 오픈API(law.go.kr, 현행 법률 제21205호·2025-12-16 공포·시행)에서 직접 확보했다. 제6조 제3항은 "대가를 수수·요구·약속하면서" 대여, "범죄에 이용할 목적" 대여를 각각 별개 호(제2호·제3호)로 규정한다.
- AP2 공식 사이트는 **ap2-protocol.org**다(공식 GitHub 저장소 `google-agentic-commerce/AP2`의 CNAME 파일이 `ap2-protocol.org`이고 `mkdocs.yml`의 `site_author`가 Google). `ap2-protocol.net`은 이 저장소 어디에도 언급되지 않고 호스팅 방식도 다르다(비공식 가능성이 높으나 자기소개 문구로 직접 확인되지는 않음). 더 중요한 발견: **2026-04-28 릴리스된 v0.2 공식 스펙은 "Intent Mandate/Cart Mandate/Payment Mandate" 3종이 아니라 "Checkout Mandate/Payment Mandate" 2종만 정의한다.** 기존 `precedents.md`가 인용한 "Cart Mandate = user's final explicit authorization" 문구는 이 최신 공식 스펙에는 존재하지 않는다.
- 코나아이 '코나 에이전트' 기사 원문(WebFetch 직접 확인)은 명확히 **사내 업무 자동화** 용도로 서술되어 있고, 이용자가 결제를 위임하는 구조라는 문장은 없다. 추가 검색 5개로도 지역화폐·행정납부에 이용자가 AI 에이전트에 결제를 위임한 국내외 선례는 찾지 못했다.

## 확인된 사실

### 1. 전자금융거래법 제2조 제10호·제6조 제3항 축자 원문
- **출처와 방법**: 국가법령정보 공동활용시스템 오픈API(`OC=test` 게스트 키)로 XML 원문을 직접 조회했다. 대상 법령: 전자금융거래법(법령ID 010199, 법령일련번호 280277, 공포번호 제21205호, 공포일자·시행일자 2025-12-16, 현행). 이는 WebFetch 요약이 아니라 정부 오픈API가 반환한 조문 원문 텍스트 그 자체다. — https://www.law.go.kr/DRF/lawService.do?OC=test&target=law&MST=280277&type=HTML&mobileYn=&efYd=20251216 (같은 법령의 사람이 읽는 페이지는 https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=280277 ) — 확인일 2026-09-18
- **제2조(정의) 제10호 축자 원문**: "10. "접근매체"라 함은 전자금융거래에 있어서 거래지시를 하거나 이용자 및 거래내용의 진실성과 정확성을 확보하기 위하여 사용되는 다음 각 목의 어느 하나에 해당하는 수단 또는 정보를 말한다." 이어서:
  - "가. 전자식 카드 및 이에 준하는 전자적 정보"
  - "나. 「전자서명법」 제2조제3호에 따른 전자서명생성정보 및 같은 조 제6호에 따른 인증서"
  - "다. 금융회사 또는 전자금융업자에 등록된 이용자번호"
  - "라. 이용자의 생체정보"
  - "마. 가목 또는 나목의 수단이나 정보를 사용하는데 필요한 비밀번호"
  — 동일 출처 — 확인일 2026-09-18
- **제6조(접근매체의 선정과 사용 및 관리) 제3항 축자 원문**: "③ 누구든지 접근매체를 사용 및 관리함에 있어서 다른 법률에 특별한 규정이 없는 한 다음 각 호의 행위를 하여서는 아니 된다. 다만, 제18조에 따른 선불전자지급수단이나 전자화폐의 양도 또는 담보제공을 위하여 필요한 경우(제3호의 행위 및 이를 알선ㆍ중개하는 행위는 제외한다)에는 그러하지 아니하다." 각 호:
  - "1. 접근매체를 양도하거나 양수하는 행위"
  - "2. 대가를 수수(授受)ㆍ요구 또는 약속하면서 접근매체를 대여받거나 대여하는 행위 또는 보관ㆍ전달ㆍ유통하는 행위"
  - "3. 범죄에 이용할 목적으로 또는 범죄에 이용될 것을 알면서 접근매체를 대여받거나 대여하는 행위 또는 보관ㆍ전달ㆍ유통하는 행위"
  - "4. 접근매체를 질권의 목적으로 하는 행위"
  - "5. 제1호부터 제4호까지의 행위를 알선ㆍ중개ㆍ광고하거나 대가를 수수(授受)ㆍ요구 또는 약속하면서 권유하는 행위"
  — 동일 출처 — 확인일 2026-09-18
  - 참고로 "양도·양수"(제1호)는 대가·범죄목적 요건이 붙지 않은 별개 금지행위이고, "대여"는 제2호(대가 수수·요구·약속)와 제3호(범죄이용 목적)로 나뉜다. 제안서가 "양도·대여를 금지한다"고만 쓰면 제1호(무조건 금지)와 제2·3호(조건부 금지)의 구별이 사라진다.
  - 에이전트가 접근매체를 "보유"하는지에 대한 판단(제2조 제10호 각 목 중 어디에 해당하는지)은 이번 조사로 법령 문언은 확보했으나, 이 프로젝트의 구체적 기술 구조(`x-agent-token`, 위임장 ID)가 "다목: 이용자번호" 또는 "마목: 비밀번호"에 해당하는지에 대한 금융위·금감원의 유권해석이나 판례는 이번 조사에서도 확인되지 않았다(검색어: "전자금융거래법 접근매체 위임토큰 유권해석", "API 토큰 접근매체 해당 여부 금융위").

### 2. AP2 공식 도메인과 Cart Mandate 재확인
- **공식 GitHub 저장소**: `github.com/google-agentic-commerce/AP2`. Google Cloud 공식 발표문은 이 저장소를 "public GitHub repository"로 안내하며 단축 URL `goo.gle/ap2`로 연결한다(precedents.md에 이미 인용된 발표문과 동일 문서, 재조사 아님). — https://cloud.google.com/blog/products/ai-machine-learning/announcing-agents-to-payments-ap2-protocol — 확인일 2026-09-18
- **ap2-protocol.org = 공식**: 위 저장소의 `docs/CNAME` 파일과 `gh-pages` 브랜치의 `CNAME` 파일 내용이 모두 `ap2-protocol.org`다. `mkdocs.yml`에 `site_url: https://ap2-protocol.org/`, `site_author: Google`로 명시돼 있다. 호스팅도 GitHub Pages(HTTP 응답 헤더 `server: GitHub.com`, IP가 GitHub Pages 대역 185.199.x.x)로, 저장소가 직접 배포하는 사이트임이 기술적으로 확인된다. — https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/docs/CNAME , https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/mkdocs.yml (curl로 원문 직접 확인, 요약 아님) — 확인일 2026-09-18
- **ap2-protocol.net = 공식 저장소에 언급 없음**: 공식 저장소 전체에 `ap2-protocol.net` 문자열이 나타나지 않는다(README 및 CNAME 확인). 호스팅도 Cloudflare(`server: cloudflare`)이고 정적 사이트 생성기도 VitePress로 추정되는 자원(`vp-icons.css`, `assets/chunks/theme.*.js`)을 쓴다 — GitHub Pages로 배포되는 `.org`와는 다른 별도 빌드다. 사이트 자체가 "이 사이트는 비공식"이라고 명시한 문구는 이번 조사에서 찾지 못했다(WebFetch로 확인 시도했으나 About/footer 문구가 노출되지 않음). 따라서 "비공식"이라고 단정하지는 않되, **공식 저장소가 지정한 도메인이 아니라는 사실**은 확인됐다. — https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/README.md (curl 직접 확인), curl 헤더 비교(ap2-protocol.org vs ap2-protocol.net) — 확인일 2026-09-18
- **현재 공식 스펙은 Intent/Cart Mandate가 아니라 Checkout/Payment Mandate 2종이다**: 공식 저장소 `docs/ap2/specification.md`(버전 v0.2, 2026-04-28 릴리스 커밋 "feat: Release Ap2 v0.2 (#233)")를 curl로 직접 확인한 결과, "AP2 defines two Mandate types: Checkout Mandate and Payment Mandate."라고 명시돼 있다. `docs/glossary.md`에도 "Cart Mandate"나 "Intent Mandate" 항목이 없고, "Checkout Mandate"와 "Payment Mandate"만 등재돼 있다. `docs/ap2/flows.md`에도 "Intent Mandate"·"Cart Mandate" 문자열이 전혀 없다(grep 결과 0건). — https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/docs/ap2/specification.md , https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/docs/glossary.md , https://api.github.com/repos/google-agentic-commerce/AP2/commits?path=docs/ap2/specification.md (curl 직접 확인, 요약 아님) — 확인일 2026-09-18
- **Checkout Mandate에 가맹점 서명이 포함되는지**: `docs/ap2/checkout_mandate.md` 원문: "The Merchant MUST provide a merchant-signed JWT containing the Checkout to the Shopping Agent. The closed Checkout Mandate is bound to this Checkout JWT using a cryptographic hash." 및 `specification.md` 원문: "The Checkout Mandate is provided by the Shopping Agent and verified by the Merchant. The Merchant creates a signed Checkout object which is included in closed Checkout Mandate Content." — 즉 가맹점이 품목·금액이 담긴 `checkout_jwt`에 서명하고, 이 서명된 객체가 Checkout Mandate 안에 해시로 결합된다. 사용자 승인은 `docs/ap2/agent_authorization.md`의 "Mandate Delegation" 절차(Trusted Surface에서 사용자가 Mandate Content를 확인·동의해야 Mandate가 생성됨)로 별도 보장된다. 즉 **현재 공식 스펙은 "가맹점 서명 + 사용자 승인(Trusted Surface)"을 모두 요구**하며, 이는 본 프로젝트의 Cart Mandate(가맹점 서명) + 단계 상승 시 사용자 서명 구조와 개념적으로 더 가깝다(다만 명칭은 "Cart Mandate"가 아니라 "Checkout Mandate"). — https://raw.githubusercontent.com/google-agentic-commerce/AP2/main/docs/ap2/checkout_mandate.md , .../agent_authorization.md (curl 직접 확인) — 확인일 2026-09-18
- **버전 차이에 대한 해석**: 2025-09-16 최초 발표(precedents.md에 이미 기록) 당시의 Intent/Cart/Payment 3종 구조가 v0.1 스펙이었고, 2026-04-28 v0.2에서 Checkout/Payment 2종으로 개편된 것으로 보인다. 다만 v0.1 스펙 문서 자체를 이번 조사에서 직접 열람하지는 못했으므로 "명칭이 바뀌었다"는 서술은 현재 저장소의 git 이력(커밋 메시지 "Release Ap2 v0.2")에 근거한 추정이며, v0.1 원문 대조는 확인되지 않음.

### 3. 대구로페이 구매·충전 방식
- **선착순/소진 판매 패턴**: 2026-09-14 보도(m.news.nate.com, daeguro-pay.md에 이미 인용) 원문에는 "선착순"이라는 단어 자체는 없다(이번 조사에서 WebFetch로 재확인). 다만 다른 시점 보도들은 대구로페이가 발행 개시 후 짧은 시간 안에 소진되는 패턴을 일관되게 전한다: "대구로페이, 개시 7시간 만에 매진···올해도 예산 조기 소진될 듯"(뉴스민), "하루 만에 645억 팔렸다...대구로페이 22% 소진"(다음뉴스), "대구로페이 4천억원어치 '완판' 임박"(다음뉴스), "대구로페이, 5개월 연속 발행 당일 완판"(매일신문). 이는 사실상 선착순 구조를 시사하나, "선착순"이라는 공식 용어가 iM뱅크·대구시 공고문에 쓰였는지는 확인되지 않았다. — https://www.newsmin.co.kr/news/106855/ , https://v.daum.net/v/20260204110205811 , https://v.daum.net/v/20251110183436017 , https://www.imaeil.com/page/view/2024090217321912522 (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-18
- **iM샵 "자동충전" 기능**: 존재 여부를 이번 조사에서 확인하지 못했다(아래 "확인되지 않은 것" 참고).
- **매크로·자동화 구매 금지**: 대구로페이·iM샵 자체의 매크로 금지 약관은 확인하지 못했다. 다만 정부24(gov.kr) 공지 "매크로 및 유사 프로그램 사용자 이용 제한 안내"는 "매크로 또는 기타 유사 프로그램을 제작하여 정부24를 이용하는 사용자"를 1회 적발 시 1개월, 2회 3개월, 3회 영구 이용정지한다고 명시하며, "민원처리에 관한 법률 시행령"과 "정부24 이용약관 제14조"를 근거로 든다. 이는 **정부24 전체에 적용되는 공지이지 대구로페이·iM샵에 직접 적용된다는 근거는 아니다** — 유사 성격의 공공 서비스가 매크로 사용을 명시적으로 금지·제재하는 선례로만 인용 가능하다. — https://www.gov.kr/portal/ntcItm/108068?Mcode=11226 (WebFetch로 직접 확인) — 확인일 2026-09-18
- 참고로 경기도는 지역화폐 부정유통(불법환전, 결제거부 등)을 지역사랑상품권법 제8조·제10조 위반으로 단속하며 이상거래탐지시스템(FDS)을 활용한다는 보도가 있으나, 이는 "매크로 자동구매" 자체를 금지하는 조항이 아니라 부정유통(환전 등) 단속이다. — https://www.mt.co.kr/policy/2026/05/11/2026051111174576298 (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-18

### 4. 과태료(지방세외수입) 고지서를 은행 앱에서 조회·납부하는 경로
- **위택스**: 이미 daeguro-pay.md에서 확인됨(재조사 안 함) — 전자납부번호로 위택스에서 세외수입 조회·납부 가능.
- **금융결제원 인터넷지로(giro.or.kr)**: 사이트맵(`giro.kftc.or.kr/etc/siteMap.do` → `www.giro.or.kr/etc/siteMap.do`로 리다이렉트)에 "지방세·세외수입" 메뉴가 있고, 여기에 지방세·세외수입·환경개선부담금·상하수도요금이 포함된다고 안내된다. 인터넷지로 납부는 "금융결제원 지로사이트 및 각 은행 인터넷사이트에 접속하여" 가능하다고 설명된다(은행과의 연계를 명시). 사이트맵 페이지 자체는 이번 조사에서 HTTP 500 오류로 축자 재확인은 못 했고, 위 내용은 WebSearch 요약 수준이다. — https://www.giro.or.kr/ , http://giro.kftc.or.kr/etc/siteMap.do (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-18
- **타 은행 앱의 "지방세 조회/납부" 메뉴 존재**: 우리은행은 인터넷/모바일뱅킹에 "지방세 조회/납부"(`svc.wooribank.com/.../BZTAX0016`) 페이지를 운영하고, KB국민은행("공과금", `obank.kbstar.com`)과 NH농협("공과금", `banking.nonghyup.com/index_tax.html`)도 유사한 공과금 메뉴를 운영한다는 것이 검색으로 확인된다(각 은행 공식 도메인이나, 페이지 내용 자체는 WebSearch 요약). 이는 "은행 인터넷뱅킹에서 전자납부번호로 지방세·세외수입을 조회·납부하는 것이 업계 공통 패턴"이라는 근거로 쓸 수 있다. — https://svc.wooribank.com/svc/Dream?withyou=CMCOM0001&errCode=TEK00001&basePage=BZTAX0016 , https://obank.kbstar.com/quics?page=C023631 , https://banking.nonghyup.com/index_tax.html (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-18
- **iM뱅크 앱 자체의 공과금/지방세외수입 메뉴**: 명확한 1차 공식 문서(화면 캡처, 공식 안내 페이지)로는 확인하지 못했다. 검색 결과는 iM뱅크 앱이 "공과금(우편환)" 납부를 00:30~22:00 운영한다는 단편적 언급만 주었고, 이것이 위택스·지로가 다루는 "지방세외수입(과태료)"까지 포함하는지는 불명확하다. — (WebSearch 요약, 축자 확인 아님, 1차 출처 페이지 URL 미확보) — 확인일 2026-09-18

### 5. 코나아이 '코나 에이전트' 보도 원문 및 추가 선례 검색
- **원문 확인(WebFetch/curl 직접, 요약 아님)**: 기사(2026-07-30, 블로터 발 네이트뉴스)를 curl로 직접 받아 euc-kr→utf-8 변환 후 본문을 그대로 읽었다. 핵심 문장 원문 그대로:
  - "코나아이는 현재 사내 업무에 AI를 연결하는 '코나에이전트'를 구축하고 있다. 아직 전사 업무를 AI가 수행하는 단계는 아니다. 우선 회사의 문서와 업무 절차, 권한 체계를 에이전트에 연결하는 작업을 진행 중이다."
  - "최종적으로는 직원이 AI에 질문하고 답변을 받아 적는 수준을 넘어 에이전트가 정해진 절차에 따라 반복 업무와 분석을 직접 수행하도록 하는 것이 목표다."
  - "회사 관계자는 "회사의 데이터와 절차, 권한을 에이전트에 연결해 업무가 에이전트 위에서 실행되도록 준비하고 있다"며 "직원의 AI 숙련도에 의존하지 않고 에이전트가 독자적으로 업무를 수행하게 될 것"이라고 말했다."
  - "장기적으로는 축적한 AI 역량을 지역화폐와 스마트카드 등 기존 서비스에 적용한다는 구상이다."
  → **'코나에이전트'는 코나아이의 사내(내부) 업무 자동화 AI이며, 이용자가 결제를 위임하는 구조를 서술하는 문장은 기사 어디에도 없다.** 별도 문단에서 "개방형 API로 지자체·지역기업이 배달·택시호출·기부·지역소식·복지수당 등을 플랫폼에 연결"한다는 내용이 있으나, 이는 '코나에이전트'가 아니라 지역화폐 플랫폼의 API 개방성에 관한 서술이며 기사 구조상 별개 문단이다. — https://m.news.nate.com/view/20260730n30746 (curl로 원문 HTML 직접 확인, euc-kr 디코딩) — 확인일 2026-09-18
- **추가 검색어 5개** (요청된 3개 이상 충족, precedents.md가 이미 쓴 3개와 별개로 오늘 새로 수행): "지역화폐 AI 에이전트 결제 위임 지자체 선례", "지역화폐 AI 챗봇 자동결제 선불충전 위임 에이전트 실증", "municipal digital currency autonomous AI agent payment pilot government voucher 2026", 그리고 iM샵·giro 관련 검색 2건. 모두 지역화폐·행정납부에 이용자가 AI 에이전트에 결제를 위임한 선례를 찾지 못했다. 검색 결과는 신한카드·SKT 에이전트페이, 카카오페이 에이전틱 결제 실증(기존 precedents.md에 이미 확인된 사례)으로 수렴했고, "국내에서는 AI 에이전트에 결제 권한을 위임할 수 있는 법적 근거가 마련되지 않았"다는 취지의 2차 서술도 나왔다. — https://www.digitalasset.works/news/articleView.html?idxno=42957 (WebSearch 요약, 축자 확인 아님) — 확인일 2026-09-18

### 6. 금융위 「금융분야 AI 가이드라인」 보조수단성 원칙 원문
- **7대 원칙 표(보도자료 87142) 원문**: "③ 보조수단성: 현 단계에서 인공지능은 업무의 보조수단이므로 최종 의사결정과 그에 따른 책임은 임직원이 수행(최종책임 수행체계, 인적개입 원칙 등)" — WebFetch로 두 차례 독립적으로 페이지에서 추출했고 두 결과가 일치한다(완전한 축자 원문 대조를 위한 원본 PDF는 미열람). 첨부파일 링크: 요약본 `/comm/getFile?srvcId=BBSTY1&upperNo=87142&fileTy=ATTACH&fileNo=5`, 전문 `/comm/getFile?srvcId=BBSTY1&upperNo=87142&fileTy=ATTACH&fileNo=6`(PDF 원문은 이번 조사에서 직접 열람하지 못함). — https://www.fsc.go.kr/no010101/87142 (WebFetch, PDF 첨부 자체는 미확인 — 축자 확인 아님) — 확인일 2026-09-18
- **"최종 의사결정과 책임" 문구의 적용 범위**: 문언 자체("인공지능은 업무의 보조수단", "최종 의사결정과 그에 따른 책임은 임직원이 수행")는 **"업무"라는 포괄적 표현**을 쓸 뿐, 고객 대면 자동 실행(예: 자동결제)과 금융회사 내부 의사결정(예: 신용평가·상품개발)을 명시적으로 구분하지 않는다. 즉 문언만으로는 자동결제를 원칙 적용 범위에서 배제한다고도, 포함한다고도 단정할 수 없다. 다른 6개 원칙(거버넌스: "경영진은 …역할과 책임을 분담", 신의성실: "금융소비자의 이익을 최우선")도 마찬가지로 일반적 서술이며 자동 실행 시나리오에 대한 별도 조항은 이 7대 원칙 표 안에 없다. **"보조수단성 원칙이 고객 대면 자동 실행에도 적용되는지, 아니면 내부 의사결정에 한정되는지"는 가이드라인 원문 자체로는 확인되지 않는다** — 원문이 이를 구분해 서술하지 않기 때문이다. 이는 제안서가 "바뀌지 않는다"고 단정할 근거가 원문에 없다는 뜻이기도 하다. — 동일 출처 — 확인일 2026-09-18

## 확인되지 않은 것
- 전자금융거래법 제2조 제10호 각 목 중 이 프로젝트의 `x-agent-token`·위임장 ID가 어디에 해당하는지(또는 해당하지 않는지)에 대한 금융위·금감원 유권해석, 판례, 법제처 해석례는 확인되지 않음.
- `ap2-protocol.net`이 스스로를 비공식/미러로 명시한 문구는 찾지 못함(정황 증거만 있음). ap2-protocol.net의 소유자·운영 주체는 확인되지 않음.
- AP2 v0.1(2025-09-16 최초 발표 당시) 스펙 원문에 실제로 "Intent Mandate"·"Cart Mandate"라는 용어가 쓰였는지는 이번 조사에서 v0.1 문서를 직접 열람하지 못해 축자 확인하지 못함(현재 v0.2에는 해당 용어가 없다는 사실만 확인됨).
- iM샵 앱의 "자동충전" 기능 존재 여부·조건은 확인되지 않음. 검색어: "iM샵 자동충전", "대구로페이 정기충전 예약충전".
- 대구로페이·iM샵 자체 약관에 매크로·자동화 구매 금지 조항이 있는지는 확인되지 않음. 검색어: "대구로페이 이용약관 부정이용", "iM샵 이용약관 금지행위".
- "선착순"이라는 공식 용어가 대구시·iM뱅크 공고문에 쓰이는지는 확인되지 않음(보도는 결과적 소진 속도만 전함).
- iM뱅크 앱 자체에 "공과금 납부" 메뉴가 있고 그 메뉴에서 지방세외수입(과태료)을 위택스·지로와 동일하게 전자납부번호로 조회·납부할 수 있는지는 1차 공식 자료로 확인되지 않음. 검색어: "iM뱅크 앱 지방세외수입 조회", "아이엠뱅크 공과금납부 이용안내".
- 지역화폐·행정납부(과태료 등)에 이용자가 AI 에이전트에 결제를 위임한 국내외 선례는 이번 조사(추가 검색 5개 포함)로도 확인되지 않음.
- 「금융분야 AI 가이드라인」 보조수단성 원칙의 PDF 원문(첨부파일 전문)은 직접 열람하지 못함 — WebFetch로 웹페이지에서 추출한 표 내용만 확인됨.

## 제안서에 쓸 수 있는 문장 (출처 포함)
- "전자금융거래법 제2조제10호는 접근매체를 "전자식 카드 및 이에 준하는 전자적 정보"(가목), "전자서명생성정보 및 인증서"(나목), "금융회사에 등록된 이용자번호"(다목), "이용자의 생체정보"(라목), "가목 또는 나목의 수단이나 정보를 사용하는데 필요한 비밀번호"(마목)로 정의한다(law.go.kr, 법률 제21205호). 제6조제3항은 접근매체의 "양도·양수"(제1호)를 무조건 금지하고, "대가를 수수·요구·약속하면서" 대여하는 행위(제2호)와 "범죄에 이용할 목적으로" 대여하는 행위(제3호)를 각각 별도 요건으로 금지한다."
- "AP2 공식 문서(github.com/google-agentic-commerce/AP2, 배포 도메인 ap2-protocol.org)의 2026-04-28 v0.2 스펙은 'Intent Mandate/Cart Mandate' 대신 'Checkout Mandate'와 'Payment Mandate' 두 종류만 정의한다. Checkout Mandate는 "가맹점이 서명한 JWT(checkout_jwt)를 쇼핑 에이전트에 제공"하고 이를 암호학적 해시로 결합한 뒤, Trusted Surface에서 사용자 동의를 거쳐 확정된다(ap2-protocol.org). 본 프로젝트의 Cart Mandate(가맹점 서명)·단계 상승(사용자 서명) 구조는 명칭은 다르지만 '가맹점 서명 + 사용자 승인'이라는 AP2의 현재 공식 인가 모델과 개념적으로 대응한다."
- "코나아이의 '코나에이전트'(2026-07-30 보도)는 "사내 업무에 AI를 연결"하고 "회사의 데이터와 절차, 권한을 에이전트에 연결"하는 내부 업무 자동화 도구로 서술되며, 이용자가 결제를 위임하는 구조는 기사에 나타나지 않는다(m.news.nate.com, 원문 직접 확인). 지역화폐·행정납부 영역에서 이용자가 AI 에이전트에 결제를 위임하는 구조는 국내외에서 여전히 확인되지 않으며, 본 프로젝트가 다루는 공백이다."
- "정부24는 '매크로 및 유사 프로그램 사용자 이용 제한 안내'를 통해 매크로 이용 적발 시 1회 1개월, 2회 3개월, 3회 영구 이용정지 조치를 명시하고 있다(gov.kr). 이는 대구로페이에 직접 적용되는 규정은 아니지만, 유사한 공공 디지털 서비스가 매크로·자동화 구매를 통제 대상으로 다루고 있음을 보여준다."
