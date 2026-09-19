// 모의 은행 앱: 위임장 발급·철회, 누적 사용액, 단계 상승 확인, 에이전트 대화, 이력·분쟁 판정. 전부 모의다.
// 화면 디자인은 같은 작성자의 앞선 프로젝트(imbank/IMbank_1365/web)의 디자인 시스템을 쓴다(사용자 결정 2026-09-18).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Comparison, onDeviceUnknown, type MandateView, type Payment, type RunResult, type StepUp } from "./api.ts";
import { hashCanonical, loadOrCreateDeviceKey, signHash, signMandate, type DeviceKey } from "./device.ts";
import { ACTION_NAME, CATEGORY_NAME, DENY_KO, TEMPLATES, buildMandate, mandateRisks, wonShort, stepUpSentence, toSentence, won, type Draft, type MerchantInfo } from "./mandate.ts";
import { Dispute } from "./Dispute.tsx";
import { ImAvatar, ImMark } from "./ImMark.tsx";

type Tab = "home" | "delegate" | "history" | "all";
const REASON_KO: Record<string, string> = { OVER_AMOUNT: "정해 둔 금액을 넘는 결제", FIRST_TIME_MERCHANT: "처음 보는 가게", OUTSIDE_ACTIVE_HOURS: "정해 둔 시간대 밖", AGENT_FLAGGED: "가게 설명에 AI를 향한 지시문이 있음" };
const DECISION_BADGE: Record<Payment["decision"], [string, string]> = { APPROVED: ["ok", "결제됨"], DENIED: ["warn", "차단됨"], STEP_UP_REQUIRED: ["pending", "확인 대기"] };
const time = (iso: string) => `${Number(iso.slice(5, 7))}.${Number(iso.slice(8, 10))} ${iso.slice(11, 16)}`;

// ---------- 공통 틀: 모의 배너 · 앱바 · 탭바 ----------
function ImLogo() {
  return <span className="im-logo" aria-label="iM Bank"><ImMark size={22} /><span className="wm"><span className="im">iM</span><span className="bank">Bank</span></span></span>;
}
function NavIcon({ name }: { name: Tab }) {
  if (name === "home") return <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.2 12 4l9 7.2v8.3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19.5Z" /><path d="M9 21v-6h6v6" /></svg>;
  if (name === "delegate") return <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 6v6c0 4.6 3.4 8.3 8 9 4.6-.7 8-4.4 8-9V6Z" /><path d="m8.5 12 2.5 2.5 4.5-5" /></svg>;
  if (name === "history") return <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z" /><path d="M9 8h6M9 12h6" /></svg>;
  return <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>;
}
const TABS: [Tab, string][] = [["home", "홈"], ["delegate", "맡기기"], ["history", "결제내역"], ["all", "전체"]];

export default function App() {
  const [tab, setTab] = useState<Tab>(() => (TABS.find(([k]) => `#${k}` === location.hash)?.[0] ?? "home"));
  const [device, setDevice] = useState<DeviceKey | null>(null);
  const [merchants, setMerchants] = useState<MerchantInfo[]>([]);
  const [mandates, setMandates] = useState<MandateView[]>([]);
  const [wallet, setWallet] = useState<{ walletKrw: number; accountKrw: number } | null>(null);
  const [stepUps, setStepUps] = useState<StepUp[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [deviceError, setDeviceError] = useState<string | null>(null); // 기기 등록 문제는 새로고침 주기에 지워지지 않게 따로 둔다
  const [openStepUp, setOpenStepUp] = useState<StepUp | null>(null);
  const [openPayment, setOpenPayment] = useState<Payment | null>(null);
  const [draftKey, setDraftKey] = useState<string | null>(null); // 맡기기 탭: null이면 맡긴 일 블록 목록, 값이 있으면 그 종류로 새로 맡기기 화면

  // 배포본(서버리스)에서는 동시 요청이 여러 인스턴스를 깨워 저장소가 갈린다. 하나씩 보낸다.
  const refresh = useCallback(async () => {
    try {
      setMandates(await api.mandates()); setWallet(await api.wallet()); setStepUps(await api.stepUps()); setPayments(await api.payments());
      setError(null);
    } catch (e) { setError(`모의 은행 서버에 연결하지 못했어요 (${(e as Error).message})`); }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const key = await loadOrCreateDeviceKey();
        await api.registerDevice(key.publicKeySpki);
        onDeviceUnknown(async () => { await api.registerDevice(key.publicKeySpki); }); // 인스턴스가 바뀌어 기기를 모르면 다시 등록
        setDevice(key); setMerchants(await api.merchants());
      }
      catch (e) { setDeviceError(/기기 키의 서명|NOT_AUTHORIZED/.test((e as Error).message) ? "이 브라우저는 등록된 기기가 아니라서 위임장에 서명할 수 없어요. 이 시연 사용자는 처음 연 다른 브라우저(기기)로 이미 등록돼 있어요. 그 브라우저에서 여시거나, 처음부터 하려면 scripts/demo.sh --fresh 로 다시 켜세요." : `기기 키를 등록하지 못했어요 (${(e as Error).message})`); }
      await refresh();
    })();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [refresh]);

  const active = mandates.filter((m) => m.status === "ACTIVE");
  const delegate = (k: string) => { setDraftKey(k); go("delegate"); };
  const go = (t: Tab) => { setTab(t); history.replaceState(null, "", `#${t}`); window.scrollTo(0, 0); };
  return (
    <div className="app-shell">
      <div className="mock-banner">⚠︎ 모의(Mock) 환경 · 실제 결제·지역화폐·가맹점과 연결되지 않습니다{import.meta.env.VITE_CHAIN_MODE === "file" && " · 배포본: 체인 없음, 기록은 이 브라우저 기준 7일 보관"}</div>
      <div className={`appbar ${tab === "home" ? "brand" : ""}`}>
        {tab === "home" ? <ImLogo /> : <h1>{TABS.find(([k]) => k === tab)![1]}</h1>}
        <span className="sub-right"><span className="who-pill">시연 사용자 · 기기 키 {device ? device.publicKeyId.slice(2, 8) : "…"}</span></span>
      </div>
      <main className="content">
        {deviceError && <div className="alert err" role="alert"><h3>이 기기로는 맡길 수 없어요</h3><p className="small muted">{deviceError}</p></div>}
        {error && <div className="alert err" role="alert"><h3>연결 문제</h3><p className="small muted">{error}</p></div>}
        {tab === "home" && <Home {...{ wallet, active, merchants, stepUps, payments, refresh, setOpenStepUp, go: (t: Tab) => { if (t === "delegate") setDraftKey(null); go(t); }, delegate }} />}
        {tab === "delegate" && (draftKey === null
          ? <DelegateList active={active} merchants={merchants} refresh={refresh} onAdd={() => { setDraftKey("order"); window.scrollTo(0, 0); }} />
          : <Delegate key={draftKey} initial={draftKey} device={device} merchants={merchants} active={active} onBack={() => setDraftKey(null)} onDone={async () => { await refresh(); setDraftKey(null); window.scrollTo(0, 0); }} />)}
        {tab === "history" && <History payments={payments} stepUps={stepUps} onOpen={setOpenPayment} onApprove={setOpenStepUp} />}
        {tab === "all" && <All device={device} mandates={mandates} merchants={merchants} />}
      </main>
      {openStepUp && device && <StepUpSheet s={openStepUp} device={device} onClose={async () => { setOpenStepUp(null); await refresh(); }} />}
      {openPayment && <Dispute payment={openPayment} onClose={() => setOpenPayment(null)} />}
      <nav className="tabbar" aria-label="주 메뉴">
        {TABS.map(([k, label]) => (
          <a key={k} href={`#${k}`} className={tab === k ? "active" : ""} aria-current={tab === k ? "page" : undefined} onClick={(e) => { e.preventDefault(); if (k === "delegate") setDraftKey(null); go(k); }}>
            <NavIcon name={k} />{label}
          </a>
        ))}
      </nav>
    </div>
  );
}

function Card({ children, className = "", onClick }: { children: ReactNode; className?: string; onClick?: () => void }) {
  return <div className={`card ${onClick ? "tap" : ""} ${className}`} onClick={onClick} role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined}>{children}</div>;
}

// ---------- 홈: 인사·안내 카드 → 바로가기 → 확인 필요 → 내 돈 → 맡긴 일(철회) → 에이전트 ----------
function Home(p: { wallet: { walletKrw: number; accountKrw: number } | null; active: MandateView[]; merchants: MerchantInfo[]; stepUps: StepUp[]; payments: Payment[]; refresh: () => Promise<void>; setOpenStepUp: (s: StepUp) => void; go: (t: Tab) => void; delegate: (k: string) => void }) {
  const chat = useRef<HTMLDivElement>(null);
  const blocked = p.payments.filter((x) => x.decision === "DENIED").length;
  return (
    <>
      <div className="section-title account-title"><span>내 돈</span><button onClick={() => p.go("history")}>결제내역</button></div>
      <Card className="cashback-card">
        <div className="row"><div style={{ display: "flex", alignItems: "center", gap: 12 }}><ImAvatar /><div className="stack"><span className="small muted">모의 지역화폐</span><span className="amount" style={{ fontSize: 21, fontWeight: 800, letterSpacing: "-.02em" }}>{p.wallet ? won(p.wallet.walletKrw) : "—"}</span></div></div><span className="badge neutral">주문</span></div>
        <div className="divider" />
        <div className="row"><div style={{ display: "flex", alignItems: "center", gap: 12 }}><ImAvatar /><div className="stack"><span className="small muted">모의 연결계좌</span><span className="amount" style={{ fontSize: 21, fontWeight: 800, letterSpacing: "-.02em" }}>{p.wallet ? won(p.wallet.accountKrw) : "—"}</span></div></div><span className="badge neutral">납부·충전</span></div>
      </Card>

      <div className="quick-menu">
        <button onClick={() => p.go("delegate")}><span className="quick-icon verify">＋</span><span>맡기기</span></button>
        <button onClick={() => chat.current?.scrollIntoView({ behavior: "smooth", block: "start" })}><span className="quick-icon purple">✦</span><span>AI 대화</span></button>
        <button onClick={() => p.go("history")}><span className="quick-icon store">≡</span><span>결제내역</span>{blocked > 0 && <span className="dot">{blocked}</span>}</button>
        <button onClick={() => p.go("all")}><span className="quick-icon pay">⌘</span><span>기기 키</span></button>
      </div>

      {p.stepUps.map((s) => (
        <div className="alert" key={s.challenge.paymentId}>
          <h3>직접 확인이 필요한 결제가 있어요</h3>
          <p style={{ fontSize: 17, fontWeight: 800 }}>{s.challenge.merchantName} · <span className="amount">{won(s.challenge.totalKrw)}</span></p>
          <p className="small muted" style={{ margin: "4px 0 12px" }}>다시 묻는 이유: {s.challenge.reasons.map((r) => REASON_KO[r] ?? r).join(", ")}</p>
          <button className="btn primary" onClick={() => p.setOpenStepUp(s)}>금액과 상대 확인하기</button>
        </div>
      ))}


      <div ref={chat} className="section-title">AI에게 말하기</div>
      <AgentChat refresh={p.refresh} delegate={p.delegate} stepUps={p.stepUps} payments={p.payments} openStepUp={p.setOpenStepUp} />
    </>
  );
}

// 같은 일 = 같은 가맹점·업종·동작을 맡긴 위임(한도만 다른 것도 같은 일로 본다)
const scopeKey = (m: Pick<MandateView["mandate"], "scope">) => JSON.stringify([[...m.scope.merchantIds].sort(), [...m.scope.categories].sort(), [...m.scope.actions].sort()]);
const KIND_ICON: Record<string, string> = { order: "🍽", pay_bill: "🧾", topup: "💳" };
// 맡긴 일 하나 = 블록 하나. 무엇을(종류·가맹점) · 얼마까지(1회·월) · 이번 달 사용 · 언제까지 · 거두기
function MandateTile({ m, merchants, refresh, dup }: { m: MandateView; merchants: MerchantInfo[]; refresh: () => Promise<void>; dup?: boolean }) {
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false);
  const md = m.mandate, action = md.scope.actions[0] ?? "order";
  const pct = Math.min(100, Math.round((m.usedThisMonthKrw / md.limits.monthlyKrw) * 100));
  const where = [...md.scope.merchantIds.map((id) => merchants.find((x) => x.merchantId === id)?.name ?? id), ...md.scope.categories.map((c) => CATEGORY_NAME[c] ?? c)].join(", ");
  const revoke = async () => { setBusy(true); try { await api.revoke(md.mandateId); } catch { /* DB에서는 철회됐다. 새로 고치면 보인다 */ } await refresh(); setBusy(false); };
  return (
    <div className={`tile ${dup ? "dup" : ""}`}>
      <div className="tile-top"><span className="tile-icon" aria-hidden>{KIND_ICON[action] ?? "✓"}</span>{dup ? <span className="badge warn" title="더 나중에 맡긴 같은 일이 있어요">중복</span> : <span className="badge ok">유효</span>}</div>
      <b className="tile-title">{TEMPLATES.find((t) => t.action === action)?.title ?? ACTION_NAME[action]}</b>
      <span className="tile-sub">{where}</span>
      <span className="tile-sub">1회 {wonShort(md.limits.perTransactionKrw)} · 월 {wonShort(md.limits.monthlyKrw)}</span>
      <div className="meter" role="img" aria-label={`이번 달 ${pct}% 사용`}><i style={{ width: `${pct}%` }} /></div>
      <span className="tile-sub">이번 달 {won(m.usedThisMonthKrw)} 사용 · {Number(md.validUntil.slice(5, 7))}월 {Number(md.validUntil.slice(8, 10))}일까지</span>
      {!confirming ? <button className="tile-revoke" onClick={() => setConfirming(true)}>거두기</button> : <div className="tile-confirm">
        <button className="btn danger solid sm" disabled={busy} onClick={revoke}>지금 거두기</button>
        <button className="btn ghost sm" onClick={() => setConfirming(false)}>아니요</button></div>}
    </div>
  );
}

// ---------- 맡기기 첫 화면: 맡긴 일 블록 + "＋" 블록(새로 맡기기) ----------
function DelegateList({ active, merchants, refresh, onAdd }: { active: MandateView[]; merchants: MerchantInfo[]; refresh: () => Promise<void>; onAdd: () => void }) {
  return (
    <>
      <div className="section-title">AI에게 맡긴 일 <span className="muted small">{active.length}건</span></div>
      {active.length === 0 && <p className="small muted" style={{ margin: "0 2px 12px" }}>아직 맡긴 일이 없어요. ＋를 눌러 맡길 범위를 정하세요. 맡긴 범위 안에서만 AI가 결제할 수 있어요.</p>}
      <div className="tile-grid">
        {active.map((m) => <MandateTile key={m.mandate.mandateId} m={m} merchants={merchants} refresh={refresh} dup={active.some((o) => o !== m && scopeKey(o.mandate) === scopeKey(m.mandate) && o.mandate.issuedAt > m.mandate.issuedAt)} />)}
        <button className="tile tile-add" onClick={onAdd} aria-label="새로 맡기기"><span className="tile-plus">＋</span><span className="tile-sub">새로 맡기기</span></button>
      </div>
    </>
  );
}

const CHAT_KEY = "im-mandate-chat";
// 세 가지 대표 사례. 각각 AI가 무엇을 비교해 고르는지 보여 준다(자동이체와 다른 점).
// 입력칸 위 세 가지 일. 누르면 AI가 무엇을 보고 판단하는지 알려 주고, 사용자가 조건을 적으면 그 일로 이어 붙여 보낸다.
const COMMAND_END = /(해\s*줘|내\s*줘|시켜\s*줘|주세요|부탁해요?)[\s.!~]*$/;
const TOPICS = [
  { key: "bill", title: "과태료·수수료 납부",
    examples: ["이번 달 과태료 기한 안에", "감면 기한 지나기 전에 과태료", "주정차 과태료", "증명서 수수료", "밀린 고지서 먼저", "기한 가까운 고지서", "과태료 감면받을 수 있게", "수수료 고지서",
      "이번 주 안에 낼 고지서", "가장 급한 고지서", "과태료 싸게 낼 수 있을 때", "발급 수수료", "감경 기한 안에 과태료", "고지서 중 급한 것", "주차 위반 과태료"],
    guide: "납부를 도와드릴게요. 납부기한·감면 여부·금액·잔액을 보고 무엇을 먼저 낼지 알려 드려요. 어떤 고지서를 낼지 적어 주세요.\n예: 이번 달 과태료 / 증명서 수수료",
    wrap: (t: string) => `${/과태료|수수료|고지서|납부|공과금/.test(t) ? t : `${t} 고지서`}${COMMAND_END.test(t) ? "" : " 내줘"}` },
  { key: "order", title: "배달 주문",
    examples: ["2만 원 안에서 빨리 오는 중식", "2만 원 안에서 점심", "빨리 오는 걸로 저녁", "파스타 먹고 싶어", "쌀국수 먹고 싶어", "짬뽕 먹고 싶어", "1만 원 안에서 싸게", "커리 먹고 싶어",
      "돈까스로 점심", "칼국수 한 그릇", "중식으로 빨리", "2만 원 안에서 일식", "양식으로 저녁", "우동 먹고 싶어", "한식으로 점심"],
    guide: "배달 주문을 도와드릴게요. 가격·배달비·도착시간·할인·원하는 음식을 적어 주시면 비교해서 추천해 드려요.\n예: 2만 원 안에서 / 빨리 오는 걸로 / 중식이나 파스타",
    wrap: (t: string) => (COMMAND_END.test(t) ? t : `${t} 시켜줘`) },
  { key: "topup", title: "지역화폐 충전",
    examples: ["이번 주 예정 결제에 맞춰서", "모자라지 않게 알아서", "3만 원", "혜택 받을 수 있게", "월 한도 안에서 필요한 만큼", "잔액 1만 원 밑이면 3만 원", "다음 주 결제까지 버틸 만큼", "2만 원",
      "4만 원", "정기결제 나가기 전에 미리", "부족한 만큼만", "1만 원어치", "잔액 2만 원 밑이면 5만 원", "헬스장 회비 나가기 전에", "5만 원"],
    guide: "지역화폐 충전을 도와드릴게요. 현재 잔액·예정 결제·충전 혜택·월 한도를 보고 얼마를 충전할지 알려 드려요. 원하는 금액이나 조건을 적어 주세요.\n예: 이번 주 예정 결제에 맞춰서 / 3만 원",
    wrap: (t: string) => (/충전/.test(t) ? t : `${t} 충전해줘`) },
];
// AI 판단 근거: 비교한 항목 전부 → 고른 것과 이유 → 적용된 위임과 한도. 점수는 규칙(코드)이 매긴다.
const JUDGE_ROWS = 5; // 판단 근거는 상위 5개까지만(고른 것이 5위 밖이면 그것도)
function ComparisonCard({ c }: { c: Comparison }) {
  return (
    <div className="judge">
      <div className="judge-head"><b>AI 판단 근거</b><span>{c.title}</span></div>
      <div className="judge-criteria">{c.criteria.map((x) => <span key={x}>{x}</span>)}</div>
      <div className="judge-rows">
        {c.rows.map((r, i) => ({ r, i })).filter(({ i }) => i < JUDGE_ROWS || i === c.pick).map(({ r, i }) => (
          <div key={i} className={`judge-row ${i === c.pick ? "picked" : ""} ${r.note ? "dim" : ""}`}>
            {r.score !== undefined && <span className="judge-rank">{i + 1}위</span>}
            <div className="stack" style={{ flex: 1, minWidth: 0 }}><b>{i === c.pick ? "✓ " : ""}{r.label}</b><small>{c.columns.map((col, k) => `${col} ${r.cells[k]}`).join(" · ")}</small></div>
            {r.note && <span className="judge-score">{r.note}</span>}
          </div>
        ))}
        {c.rows.length > JUDGE_ROWS && <p className="judge-meta" style={{ margin: "2px 0 0" }}>외 {c.rows.length - JUDGE_ROWS}개는 순위가 낮아 생략</p>}
      </div>
      {c.explanation && <p className="judge-explain">{c.explanation.text}<small> · {c.explanation.by === "model" ? "AI 설명(계산 결과만 보고 씀)" : "규칙 설명"}</small></p>}
      <p className="judge-reason">{c.reason}</p>
      {c.weights && <p className="judge-meta">순위 기준: {c.weights} (규칙으로 계산)</p>}
      {c.inputs && <p className="judge-meta">{c.inputs}</p>}
      {c.basis && <p className="judge-basis">{c.basis}</p>}
    </div>
  );
}
// 요청 문장으로 어떤 위임장이 필요한지 고른다(에이전트의 모의 모드 분기와 같은 기준)
const templateFor = (ask: string) => (/충전/.test(ask) ? "topup" : /과태료|납부|고지서|수수료/.test(ask) ? "bill" : "order");
// 에이전트 답이 "위임장이 없다"는 뜻인지(모의 모드 문구와 Claude의 자유 문장 둘 다)
const noMandate = (msg: string) => /위임장.{0,15}(없|비어)|권한이 없|위임장 범위 밖|포함되어 있지 않/.test(msg);
// "1. 인화반점 짜장면 (7,500원 · 20분)" → { label: "인화반점 짜장면", meta: "7,500원 · 20분" }
const optionItems = (msg: string) => [...msg.matchAll(/^\s*\d+[.)]\s+(.+)$/gm)].map((m) => {
  const t = m[1]!.split(" - ")[0]!.trim(), p = t.match(/^(.*?)\s*\(([^()]*\d[^()]*)\)\s*$/);
  return { label: (p ? p[1]! : t).slice(0, 40), meta: p ? p[2]! : "" };
}).filter((o) => o.label).slice(0, 6);
function AgentChat({ refresh, delegate, stepUps, payments, openStepUp }: { refresh: () => Promise<void>; delegate: (k: string) => void; stepUps: StepUp[]; payments: Payment[]; openStepUp: (s: StepUp) => void }) {
  // 대화 내용은 이 브라우저에만 둔다(탭을 옮기거나 새로고침해도 남게). 저장이 막힌 브라우저에서는 그냥 빈 대화로 시작한다.
  // me: 화면에 보이는 내 말(누른 칸 이름), req: 에이전트에 실제로 보낸 문장(원래 요청 + 선택들). 에이전트는 이전 대화를 기억하지 않아 req로 단계를 잇는다.
  const [log, setLog] = useState<{ me: string; req?: string; res?: RunResult }[]>(() => { try { return JSON.parse(localStorage.getItem(CHAT_KEY) ?? "[]"); } catch { return []; } }), [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // 대화는 카드 안에서만 스크롤한다. 새 말이 붙으면 대화창 맨 아래로(페이지는 움직이지 않는다).
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" }); }, [log]);
  // 고른 일(배달·납부·충전). 다시 누르면 해제. 고르면 AI가 무엇을 보고 판단하는지 대화에 먼저 알려 준다(서버를 부르지 않는다).
  const [topic, setTopic] = useState<string | null>(null), [hint, setHint] = useState("");
  // 고른 일의 예시 15개 중 하나를 무작위로(바로 전과 다른 것). 입력칸이 비어 있으면 보내기가 이 예시를 보낸다.
  const nextHint = (k: string | null) => { const ex = TOPICS.find((x) => x.key === k)?.examples ?? []; setHint((h) => { const pool = ex.filter((e) => e !== h); return pool.length ? pool[Math.floor(Math.random() * pool.length)]! : ""; }); };
  const pickTopic = (k: string) => {
    if (topic === k) { setTopic(null); setHint(""); return; }
    const t = TOPICS.find((x) => x.key === k)!;
    setTopic(k); nextHint(k);
    setLog((l) => [...l, { me: t.title, res: { mode: "guide", model: "-", message: t.guide, question: null, steps: [], pendingPaymentId: null, comparison: null } }]);
  };
  const decline = async (paymentId: string) => { try { await api.resolveStepUp(paymentId, false); } catch {} await refresh(); };
  useEffect(() => { try { localStorage.setItem(CHAT_KEY, JSON.stringify(log.filter((x) => x.res).slice(-20))); } catch {} }, [log]);
  const send = async (request: string, mode?: "mock", shown?: string) => {
    if (!request.trim() || busy) return;
    setBusy(true); setText(""); setLog((l) => [...l, { me: shown ?? request, req: request }]);
    let res: RunResult;
    try { res = await api.run(request, mode); } catch (e) { res = { mode: "-", model: "-", message: `에이전트에 연결하지 못했어요 (${(e as Error).message})`, question: null, steps: [], pendingPaymentId: null, comparison: null }; }
    setLog((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, res } : x)));
    await refresh(); setBusy(false);
    // 결제하기 뒤 은행이 직접 확인을 요구하면 확인 창을 바로 연다(대화의 버튼을 한 번 더 누르지 않게)
    if (res.pendingPaymentId) { const s = (await api.stepUps().catch(() => [])).find((v) => v.challenge.paymentId === res.pendingPaymentId); if (s) openStepUp(s); }
  };
  return (
    <Card>
      {log.length === 0 && <p className="small muted" style={{ marginBottom: 12 }}>AI는 가맹점을 비교하고 견적을 받아 은행에 결제를 요청해요. 은행이 맡긴 범위를 확인한 뒤에만 돈이 나가요.</p>}
      <div className="chat" ref={box}>
        {log.map((x, i) => (
          <div key={i} style={{ display: "contents" }}>
            <div className="bubble me">{x.me}</div>
            <div className="bubble agent">{(() => { // 번호 목록(추천 메뉴·결제하기)은 글이 아니라 누를 수 있는 칸으로 보여 준다
                if (!x.res) return "조건을 비교하고 있어요…";
                let opts = x.res.question ? optionItems(x.res.message) : [];
                if (x.res.question && opts.length === 0 && x.res.comparison) opts = x.res.comparison.rows.filter((r) => !r.note).slice(0, 3).map((r) => ({ label: r.label, meta: r.cells[0] ?? "" }));
                const text = opts.length ? x.res.message.split("\n").filter((l) => !/^\s*\d+[.)]\s+/.test(l)).join("\n").trim() : x.res.message;
                const live = i === log.length - 1;
                return <>{text}{opts.length > 0 && <div className="pick-list">{opts.map((o, oi) => (
                  <button key={o.label} className={`pick ${oi === 0 && /결제하기$/.test(o.label) ? "primary" : ""}`} disabled={busy || !live} onClick={() => send(`${x.req ?? x.me}. 선택: ${o.label}`, undefined, o.label)}>
                    <b>{o.label}</b>{o.meta && <small>{o.meta}</small>}</button>))}</div>}</>;
              })()}
              {x.res?.comparison && <details className="judge-fold"><summary>판단 근거 보기</summary><ComparisonCard c={x.res.comparison} /></details>}
              {x.res && noMandate(x.res.message) && <div className="bubble-actions"><button className="btn primary sm" onClick={() => delegate(templateFor(x.req ?? x.me))}>{TEMPLATES.find((t) => t.key === templateFor(x.req ?? x.me))!.title} 위임장 만들러 가기</button></div>}
              {x.res && !noMandate(x.res.message) && /잔액.{0,25}(부족|모자라)/.test(x.res.message) && <div className="bubble-actions"><button className="btn primary sm" disabled={busy} onClick={() => send(TEMPLATES.find((t) => t.key === "topup")!.ask)}>충전 요청하기</button></div>}
              {x.res?.pendingPaymentId && (() => { // 사용자 확인이 필요한 결제: 대화 안에서 바로 승인·거절
                const id = x.res.pendingPaymentId, s = stepUps.find((v) => v.challenge.paymentId === id), p = payments.find((v) => v.paymentId === id);
                if (s) return <div className="bubble-actions"><button className="btn dark sm" onClick={() => openStepUp(s)}>금액 확인하고 승인</button><button className="btn ghost sm" onClick={() => decline(id)}>거절</button></div>;
                const [tone, label] = !p ? ["neutral", "확인하는 중…"] : p.decision !== "STEP_UP_REQUIRED" ? DECISION_BADGE[p.decision] : ["neutral", "확인 시간이 지났어요"];
                return <div className="bubble-actions"><span className={`badge ${tone}`}>{label}</span></div>;
              })()}

            </div>
          </div>
        ))}
      </div>
      <div className="ask-chips">
        {TOPICS.map((t) => <button key={t.key} className={`chip ${topic === t.key ? "active" : ""}`} disabled={busy} aria-pressed={topic === t.key} onClick={() => pickTopic(t.key)}>{t.title}</button>)}
      </div>
      <form className="ask" onSubmit={(e) => {
        e.preventDefault();
        const t = TOPICS.find((x) => x.key === topic), said = text.trim() || (t ? hint : "");
        if (!said) return;
        void send(t ? t.wrap(said) : said, undefined, said); nextHint(topic);
      }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={topic && hint ? `예: ${hint}` : "위에서 할 일을 고르거나 바로 적어 주세요"} aria-label="에이전트에게 할 말" maxLength={300} />
        <button className="btn primary sm" disabled={busy || (!text.trim() && !(topic && hint))}>보내기</button>
      </form>
    </Card>
  );
}

// ---------- 단계 상승: 금액·상대를 크게 보여 주고 기기 키로 서명 ----------
function StepUpSheet({ s, device, onClose }: { s: StepUp; device: DeviceKey; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const answer = async (approve: boolean) => {
    setBusy(true);
    try {
      // 은행이 준 해시를 믿지 않는다. 화면에 보이는 챌린지(금액·상대)를 직접 해시해 그 값에 서명한다.
      const r = await api.resolveStepUp(s.challenge.paymentId, approve, approve ? await signHash(device, await hashCanonical(s.challenge)) : undefined);
      if (r.decision === "APPROVED") { await api.resume(s.challenge.paymentId).catch(() => null); onClose(); }
      else if (!approve) onClose();
      else setMsg(`결제하지 않았어요 (${r.reason ?? r.decision})`);
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  };
  return (
    <div className="sheet-back" role="dialog" aria-modal aria-label="결제 확인">
      <div className="sheet">
        <h2>이 결제를 허락할까요?</h2>
        <div className="row"><div className="stack"><span className="small muted">받는 곳</span><span className="payee">{s.challenge.merchantName}</span></div><ImAvatar size={48} /></div>
        <div className="stack"><span className="small muted">금액</span><span className="big-amount amount">{won(s.challenge.totalKrw)}</span>{s.challenge.creditKrw !== null && <span className="small muted">모의 지역화폐 {won(s.challenge.creditKrw)} 충전</span>}<span className="small muted">결제 수단: {s.cart.action === "order" && s.cart.payWith !== "account" ? "모의 지역화폐" : "모의 연결계좌"}</span></div>
        <Card className="cashback-card">
          {s.cart.items.map((i, k) => <div className="kv" key={k}><span className="k">{i.name} × {i.qty}</span><span className="v amount">{won(i.unitPriceKrw * i.qty)}</span></div>)}
          {s.cart.fees.map((f, k) => <div className="kv" key={k}><span className="k">{f.name}</span><span className="v amount">{won(f.amountKrw)}</span></div>)}
          {s.cart.discountKrw > 0 && <div className="kv"><span className="k">할인</span><span className="v amount">−{won(s.cart.discountKrw)}</span></div>}
        </Card>
        <p className="small muted">다시 묻는 이유: {s.challenge.reasons.map((r) => REASON_KO[r] ?? r).join(", ")}. 이름과 금액은 가게가 보낸 글이 아니라 은행 등록부와 가맹점이 서명한 견적에서 가져왔어요.</p>
        {msg && <div className="alert err" style={{ marginBottom: 0 }}><h3>{msg}</h3></div>}
        <div className="btn-row"><button className="btn ghost" disabled={busy} onClick={() => answer(false)}>거절</button><button className="btn dark" disabled={busy} onClick={() => answer(true)}>내 기기 키로 승인</button></div>
        <button className="btn ghost sm" style={{ alignSelf: "center", border: 0 }} onClick={onClose}>나중에</button>
      </div>
    </div>
  );
}

// ---------- 맡기기: 고르고 → 숫자 확인 → 문장으로 다시 읽기 → 기기 키 서명 ----------
function Delegate({ initial, device, merchants, active, onBack, onDone }: { initial: string; device: DeviceKey | null; merchants: MerchantInfo[]; active: MandateView[]; onBack: () => void; onDone: () => void }) {
  const [d, setD] = useState<Draft>(TEMPLATES.find((t) => t.key === initial) ?? TEMPLATES[1]!), [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const num = (k: "perTransactionKrw" | "monthlyKrw" | "stepUpOverKrw") => (e: React.ChangeEvent<HTMLInputElement>) => setD({ ...d, [k]: Math.max(0, Math.floor(Number(e.target.value.replace(/[^\d]/g, "")) || 0)) });
  const preview = device ? buildMandate(d, device.publicKeyId) : null;
  const valid = /^\d\d:\d\d$/.test(d.hoursFrom ?? "07:00") && /^\d\d:\d\d$/.test(d.hoursTo ?? "23:00") && d.perTransactionKrw > 0 && d.monthlyKrw >= d.perTransactionKrw && /^\d{4}-\d{2}-\d{2}$/.test(d.validUntilDate);
  const same = preview ? active.filter((m) => scopeKey(m.mandate) === scopeKey(preview)) : [];
  const [replace, setReplace] = useState(false);
  // 같은 일이 이미 있으면 바로 발급하지 않고 바꿀지 묻는다. 바꾸면 새 위임을 먼저 발급한 뒤 기존 것을 거둔다(맡긴 일이 비는 틈이 없게).
  const issue = async () => {
    if (!device || !valid) return;
    if (same.length > 0 && !replace) { setReplace(true); return; }
    setBusy(true); setMsg(null);
    try {
      await api.issue(await signMandate(device, buildMandate(d, device.publicKeyId)));
      for (const m of same) await api.revoke(m.mandate.mandateId).catch(() => null);
      onDone();
    } catch (e) { setMsg(`맡기지 못했어요 (${(e as Error).message})`); }
    setBusy(false);
  };
  return (
    <>
      <button className="back-link" onClick={onBack}>‹ 맡긴 일</button>
      <div className="category-chips">{TEMPLATES.map((t) => <button key={t.key} className={d.key === t.key ? "active" : ""} onClick={() => setD(t)}>{t.title}</button>)}</div>
      <div className="section-title">얼마까지 맡길까요?</div>
      <Card>
        <div className="field"><label htmlFor="per">한 번에 최대 (원)</label><input id="per" inputMode="numeric" value={d.perTransactionKrw.toLocaleString("ko-KR")} onChange={num("perTransactionKrw")} /></div>
        <div className="field"><label htmlFor="mon">한 달에 최대 (원)</label><input id="mon" inputMode="numeric" value={d.monthlyKrw.toLocaleString("ko-KR")} onChange={num("monthlyKrw")} /></div>
        <div className="field"><label htmlFor="over">이 금액을 넘으면 나에게 다시 묻기 (원)</label><input id="over" inputMode="numeric" value={d.stepUpOverKrw.toLocaleString("ko-KR")} onChange={num("stepUpOverKrw")} /></div>
        <div className="field"><label htmlFor="hf">이 시간대 밖이면 나에게 다시 묻기</label><div className="btn-row"><input id="hf" type="time" aria-label="시작" value={d.hoursFrom ?? "07:00"} onChange={(e) => setD({ ...d, hoursFrom: e.target.value })} /><input type="time" aria-label="끝" value={d.hoursTo ?? "23:00"} onChange={(e) => setD({ ...d, hoursTo: e.target.value })} /></div></div>
        <div className="field" style={{ marginBottom: 0 }}><label htmlFor="until">언제까지</label><input id="until" type="date" value={d.validUntilDate} onChange={(e) => setD({ ...d, validUntilDate: e.target.value })} /></div>
      </Card>
      {!device && <div className="alert err"><h3>기기 키가 준비되지 않았어요</h3><p className="small muted">이 브라우저의 기기 키가 은행에 등록돼야 위임장에 서명할 수 있어요. 홈 화면 위쪽의 안내를 확인해 주세요.</p></div>}
      {preview && <>
        <div className="section-title">이렇게 맡깁니다</div>
        <Card>
          <p className="sentence">AI 에이전트는 <em>{toSentence(preview, merchants)}</em> 결제할 수 있어요.</p>
          <p className="small muted" style={{ margin: "12px 2px 16px", lineHeight: 1.6 }}>{stepUpSentence(preview)}. 카드번호·비밀번호는 넘기지 않아요. 언제든 홈에서 거둘 수 있어요.</p>
          {mandateRisks(preview).length > 0 && <div className="alert" style={{ marginBottom: 10 }}><h3>서명 전에 확인해 보세요</h3><ul className="small muted" style={{ margin: "4px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>{mandateRisks(preview).map((r) => <li key={r}>{r}</li>)}</ul></div>}
          {msg && <div className="alert err"><h3>{msg}</h3></div>}
          {replace && same.length > 0 && <div className="alert" style={{ marginBottom: 10 }}><h3>이미 같은 일을 맡겼어요</h3><p className="small muted" style={{ margin: "4px 0 0" }}>{toSentence(same[0]!.mandate, merchants)}. 새 조건으로 바꾸면 기존 위임은 거둬요.</p></div>}
          <button className="btn dark" disabled={busy || !valid} onClick={issue}>{replace && same.length > 0 ? "기존 것 거두고 새 조건으로 맡기기" : "내 기기 키로 서명하고 맡기기"}</button>
          {replace && same.length > 0 && <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setReplace(false)}>취소</button>}
          {!valid && <p className="small muted" style={{ marginTop: 8 }}>한 달 한도는 한 번 한도보다 크거나 같아야 해요.</p>}
        </Card>
      </>}
    </>
  );
}

// ---------- 이력 ----------
function History({ payments, stepUps, onOpen, onApprove }: { payments: Payment[]; stepUps: StepUp[]; onOpen: (p: Payment) => void; onApprove: (s: StepUp) => void }) {
  return (
    <>
      <div className="merchant-intro"><strong>AI가 요청한 결제</strong><span>AI는 맡긴 범위 안에서 알아서 결제해요. 처음 보는 가게, 정해 둔 금액을 넘는 결제, 정해 둔 시간대 밖일 때만 멈추고 여기서 승인을 받아요. 은행이 막은 결제도 모두 남아요. 끝난 결제를 누르면 제대로 처리됐는지 확인할 수 있어요.</span></div>
      {payments.length === 0 ? <Card><p className="small muted">아직 없어요.</p></Card> : (
        <div className="merchant-list">
          {payments.map((p) => { const [tone, label] = DECISION_BADGE[p.decision]; return (
            <button className="merchant-row" key={p.paymentId} onClick={() => { const s = p.decision === "STEP_UP_REQUIRED" ? stepUps.find((x) => x.challenge.paymentId === p.paymentId) : undefined; if (s) onApprove(s); else onOpen(p); }}>
              <ImAvatar size={48} />
              <span className="stack" style={{ flex: 1, minWidth: 0 }}><strong>{p.merchantName ?? p.merchantId}</strong><span>{time(p.createdAt)}{p.reason ? ` · ${DENY_KO[p.reason] ?? "은행이 막음"}` : ""}</span><em className="amount">{won(p.totalKrw)}</em></span>
              <span className={`badge ${tone}`}>{p.decision === "STEP_UP_REQUIRED" ? (stepUps.some((x) => x.challenge.paymentId === p.paymentId) ? "승인·거절하기" : "확인 시간 지남") : label}</span><span className="row-chevron" aria-hidden>›</span>
            </button>); })}
        </div>
      )}
    </>
  );
}

// ---------- 전체: 기기 키, 철회된 위임 포함 목록, 시연 도구 ----------
function All({ device, mandates, merchants }: { device: DeviceKey | null; mandates: MandateView[]; merchants: MerchantInfo[] }) {
  return (
    <>
      <div className="more-profile"><strong>시연 사용자 <span>님</span></strong></div>
      <div className="section-title">내 기기 키</div>
      <Card>
        <div className="row" style={{ alignItems: "flex-start" }}><ImAvatar /><p className="small muted" style={{ flex: 1, lineHeight: 1.6 }}>이 브라우저에서 만든 P-256 키예요. 개인키는 내보낼 수 없게 만들어져 은행도 에이전트도 갖지 못해요. 위임장과 결제 확인에 서명할 때만 써요.</p></div>
        <div className="divider" /><p className="mono">{device?.publicKeyId ?? "준비 중"}</p>
      </Card>
      <div className="section-title">모든 위임 <span className="muted small">{mandates.length}건</span></div>
      <div className="merchant-list">
        {mandates.length === 0 && <p className="small muted" style={{ padding: "16px 0" }}>아직 없어요.</p>}
        {mandates.map((m) => (
          <div className="merchant-row" key={m.mandate.mandateId} style={{ cursor: "default" }}>
            <span className="stack" style={{ flex: 1, minWidth: 0 }}><strong style={{ fontSize: 14 }}>{toSentence(m.mandate, merchants)}</strong></span>
            <span className={`badge ${m.status === "ACTIVE" ? "ok" : "warn"}`}>{m.status === "ACTIVE" ? "유효" : "철회됨"}</span>
          </div>
        ))}
      </div>
    </>
  );
}
