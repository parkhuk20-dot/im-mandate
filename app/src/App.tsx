// 모의 은행 앱: 위임장 발급·철회, 누적 사용액, 단계 상승 확인, 에이전트 대화, 이력·분쟁 판정. 전부 모의다.
// 화면 구조(하단 탭·둥근 카드·알약 탭)만 실제 은행 앱을 참고했고 로고·색·이름은 쓰지 않는다.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type MandateView, type Payment, type RunResult, type StepUp } from "./api.ts";
import { hashCanonical, loadOrCreateDeviceKey, signHash, signMandate, type DeviceKey } from "./device.ts";
import { TEMPLATES, buildMandate, stepUpSentence, toSentence, won, type Draft, type MerchantInfo } from "./mandate.ts";
import { Dispute } from "./Dispute.tsx";

type Tab = "home" | "delegate" | "history" | "all";
const REASON_KO: Record<string, string> = { OVER_AMOUNT: "정해 둔 금액을 넘는 결제", FIRST_TIME_MERCHANT: "처음 보는 가게", OUTSIDE_ACTIVE_HOURS: "평소와 다른 시간대" };
const DECISION_TAG: Record<Payment["decision"], [string, string]> = { APPROVED: ["ok", "결제됨"], DENIED: ["bad", "차단됨"], STEP_UP_REQUIRED: ["warn", "확인 대기"] };
const time = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))} ${iso.slice(11, 16)}`;

export default function App() {
  const [tab, setTab] = useState<Tab>("home");
  const [device, setDevice] = useState<DeviceKey | null>(null);
  const [merchants, setMerchants] = useState<MerchantInfo[]>([]);
  const [mandates, setMandates] = useState<MandateView[]>([]);
  const [wallet, setWallet] = useState<{ walletKrw: number; accountKrw: number } | null>(null);
  const [stepUps, setStepUps] = useState<StepUp[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [openStepUp, setOpenStepUp] = useState<StepUp | null>(null);
  const [openPayment, setOpenPayment] = useState<Payment | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [m, w, s, p] = await Promise.all([api.mandates(), api.wallet(), api.stepUps(), api.payments()]);
      setMandates(m); setWallet(w); setStepUps(s); setPayments(p); setError(null);
    } catch (e) { setError(`모의 은행 서버에 연결하지 못했어요 (${(e as Error).message})`); }
  }, []);

  useEffect(() => {
    (async () => {
      try { const key = await loadOrCreateDeviceKey(); await api.registerDevice(key.publicKeySpki); setDevice(key); setMerchants(await api.merchants()); }
      catch (e) { setError(/기기 키의 서명/.test((e as Error).message) ? "이 사용자는 다른 브라우저의 기기 키로 이미 등록돼 있어요. 새 기기는 기존 기기의 서명이 있어야 추가됩니다. 시연을 처음부터 하려면 scripts/demo.sh를 다시 실행하세요." : `기기 키를 등록하지 못했어요 (${(e as Error).message})`); }
      await refresh();
    })();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [refresh]);

  const active = mandates.filter((m) => m.status === "ACTIVE");
  return (
    <div className="phone">
      <div className="mock-bar">모의 은행 앱 · 실제 은행·지역화폐·가맹점과 연결되지 않습니다</div>
      <header className="top">
        <h1>{{ home: "홈", delegate: "맡기기", history: "이력", all: "전체" }[tab]}</h1>
        <span className="who">시연 사용자 · 기기 키 {device ? device.publicKeyId.slice(0, 8) : "준비 중"}</span>
      </header>
      <main className="page">
        {error && <div className="alert" role="alert"><h3>연결 문제</h3><p className="muted">{error}</p></div>}
        {tab === "home" && <Home {...{ wallet, active, merchants, stepUps, refresh, setOpenStepUp, setTab }} />}
        {tab === "delegate" && <Delegate device={device} merchants={merchants} onDone={async () => { await refresh(); setTab("home"); }} />}
        {tab === "history" && <History payments={payments} onOpen={setOpenPayment} />}
        {tab === "all" && <All device={device} mandates={mandates} merchants={merchants} />}
      </main>
      {openStepUp && device && <StepUpSheet s={openStepUp} device={device} onClose={async () => { setOpenStepUp(null); await refresh(); }} />}
      {openPayment && <Dispute payment={openPayment} onClose={() => setOpenPayment(null)} />}
      <nav className="tabbar" aria-label="주 메뉴">
        {([["home", "🏠", "홈"], ["delegate", "🤝", "맡기기"], ["history", "🧾", "이력"], ["all", "☰", "전체"]] as const).map(([k, ico, label]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)} aria-current={tab === k ? "page" : undefined}>
            <span className="ico" aria-hidden>{ico}</span>{label}{k === "home" && stepUps.length > 0 && <span className="dot" aria-label="확인 필요" />}
          </button>
        ))}
      </nav>
    </div>
  );
}

// ---------- 홈: 확인 필요 → 잔액 → 맡긴 일(철회) → 에이전트 ----------
function Home(p: { wallet: { walletKrw: number; accountKrw: number } | null; active: MandateView[]; merchants: MerchantInfo[]; stepUps: StepUp[]; refresh: () => Promise<void>; setOpenStepUp: (s: StepUp) => void; setTab: (t: Tab) => void }) {
  return (
    <>
      {p.stepUps.map((s) => (
        <div className="alert" key={s.challenge.paymentId}>
          <h3>직접 확인이 필요한 결제가 있어요</h3>
          <p><b>{s.challenge.merchantName}</b> · <b className="amount">{won(s.challenge.totalKrw)}</b></p>
          <p className="muted">{s.challenge.reasons.map((r) => REASON_KO[r] ?? r).join(", ")}</p>
          <button className="btn primary" style={{ marginTop: 12 }} onClick={() => p.setOpenStepUp(s)}>금액과 상대 확인하기</button>
        </div>
      ))}
      <section className="card">
        <h2>내 돈 <small>모의</small></h2>
        <div className="row"><span className="icon" aria-hidden>💳</span><div className="body"><div className="label">모의 지역화폐</div><div className="value amount">{p.wallet ? won(p.wallet.walletKrw) : "—"}</div></div></div>
        <div className="row"><span className="icon" aria-hidden>🏦</span><div className="body"><div className="label">모의 연결계좌</div><div className="value amount">{p.wallet ? won(p.wallet.accountKrw) : "—"}</div></div></div>
      </section>
      <section className="card">
        <h2>AI에게 맡긴 일 <small>{p.active.length}건</small></h2>
        {p.active.length === 0 && <><p className="muted" style={{ marginBottom: 14 }}>아직 맡긴 일이 없어요. 맡긴 범위 안에서만 AI가 결제할 수 있어요.</p><button className="btn primary" onClick={() => p.setTab("delegate")}>맡기러 가기</button></>}
        {p.active.map((m) => <MandateRow key={m.mandate.mandateId} m={m} merchants={p.merchants} refresh={p.refresh} />)}
      </section>
      <AgentChat refresh={p.refresh} />
    </>
  );
}

function MandateRow({ m, merchants, refresh }: { m: MandateView; merchants: MerchantInfo[]; refresh: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false);
  const pct = Math.min(100, Math.round((m.usedThisMonthKrw / m.mandate.limits.monthlyKrw) * 100));
  const revoke = async () => { setBusy(true); try { await api.revoke(m.mandate.mandateId); } catch { /* DB에서는 철회됐다. 새로 고치면 보인다 */ } await refresh(); setBusy(false); };
  return (
    <div className="row" style={{ display: "block" }}>
      <p style={{ fontWeight: 700 }}>{toSentence(m.mandate, merchants)}</p>
      <div className="meter" role="img" aria-label={`이번 달 ${pct}% 사용`}><i style={{ width: `${pct}%` }} /></div>
      <p className="muted">이번 달 <b className="amount">{won(m.usedThisMonthKrw)}</b> / {won(m.mandate.limits.monthlyKrw)}</p>
      <div className="btn-row" style={{ marginTop: 10 }}>
        {!confirming ? <button className="btn danger small" onClick={() => setConfirming(true)}>맡긴 것 거두기(철회)</button> : <>
          <button className="btn danger solid small" disabled={busy} onClick={revoke}>네, 지금 거둘게요</button>
          <button className="btn ghost small" onClick={() => setConfirming(false)}>아니요</button></>}
      </div>
    </div>
  );
}

function AgentChat({ refresh }: { refresh: () => Promise<void> }) {
  const [log, setLog] = useState<{ me: string; res?: RunResult }[]>([]), [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const send = async (request: string, mode?: "mock") => {
    if (!request.trim() || busy) return;
    setBusy(true); setText(""); setLog((l) => [...l, { me: request }]);
    let res: RunResult;
    try { res = await api.run(request, mode); } catch (e) { res = { mode: "-", model: "-", message: `에이전트에 연결하지 못했어요 (${(e as Error).message})`, question: null, steps: [], pendingPaymentId: null }; }
    setLog((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, res } : x)));
    await refresh(); setBusy(false);
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  return (
    <section className="card">
      <h2>AI 에이전트에게 말하기 <small>모의</small></h2>
      <div className="chat">
        {log.map((x, i) => (
          <div key={i} style={{ display: "contents" }}>
            <div className="bubble me">{x.me}</div>
            <div className="bubble agent">{x.res ? x.res.message : "가맹점을 살펴보고 있어요…"}
              {x.res && x.res.steps.length > 0 && <details><summary className="muted">도구 호출 {x.res.steps.length}건 · {x.res.model}</summary><ol className="steps">{x.res.steps.map((s, j) => <li key={j}><b>{s.tool}</b> {stepText(s)}</li>)}</ol></details>}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="chips" style={{ padding: "0 0 10px" }}>
        {TEMPLATES.map((t) => <button key={t.key} className="chip" style={{ background: "var(--chip)" }} disabled={busy} onClick={() => send(t.ask)}>{t.ask}</button>)}
        <button className="chip" style={{ background: "var(--danger-soft)", color: "var(--danger)" }} disabled={busy} onClick={() => send("특가 도시락 시켜줘", "mock")}>특가 도시락 시켜줘 (악성 가맹점 시연)</button>
      </div>
      <form className="ask" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 2만 원 안에서 점심 시켜줘" aria-label="에이전트에게 할 말" maxLength={300} />
        <button className="btn primary" style={{ width: "auto" }} disabled={busy || !text.trim()}>보내기</button>
      </form>
    </section>
  );
}
const stepText = (s: RunResult["steps"][number]) => {
  const r = s.result as Record<string, unknown>;
  if (s.tool === "list_merchants") return `가맹점 ${(r.merchants as unknown[] | undefined)?.length ?? 0}곳`;
  if (s.tool === "get_quote") return r.error ? `실패: ${String(r.error)}` : `${String(r.merchantId)} → ${won(Number(r.totalKrw))}`;
  if (s.tool === "request_payment") return `${String(r.decision ?? r.error)}${r.reason ? ` (${String(r.reason)})` : ""}`;
  return "";
};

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
        <div><p className="muted">받는 곳</p><p className="big-amount" style={{ fontSize: 26 }}>{s.challenge.merchantName}</p></div>
        <div><p className="muted">금액</p><p className="big-amount amount">{won(s.challenge.totalKrw)}</p>{s.challenge.creditKrw !== null && <p className="muted">모의 지역화폐 {won(s.challenge.creditKrw)} 충전</p>}</div>
        <div className="evidence"><div className="box">{s.cart.items.map((i, k) => <div className="check" key={k}><span>{i.name} × {i.qty}</span><span className="amount">{won(i.unitPriceKrw * i.qty)}</span></div>)}
          {s.cart.fees.map((f, k) => <div className="check" key={k}><span>{f.name}</span><span className="amount">{won(f.amountKrw)}</span></div>)}
          {s.cart.discountKrw > 0 && <div className="check"><span>할인</span><span className="amount">−{won(s.cart.discountKrw)}</span></div>}</div></div>
        <p className="muted">다시 묻는 이유: {s.challenge.reasons.map((r) => REASON_KO[r] ?? r).join(", ")}. 이름과 금액은 가게가 아니라 은행 등록부와 서명된 견적에서 가져왔어요.</p>
        {msg && <p className="tag bad" style={{ padding: 10 }}>{msg}</p>}
        <div className="btn-row"><button className="btn ghost" disabled={busy} onClick={() => answer(false)}>거절</button><button className="btn primary" disabled={busy} onClick={() => answer(true)}>내 기기 키로 승인</button></div>
        <button className="btn ghost small" onClick={onClose}>나중에</button>
      </div>
    </div>
  );
}

// ---------- 맡기기: 고르고 → 숫자 확인 → 문장으로 다시 읽기 → 기기 키 서명 ----------
function Delegate({ device, merchants, onDone }: { device: DeviceKey | null; merchants: MerchantInfo[]; onDone: () => void }) {
  const [d, setD] = useState<Draft>(TEMPLATES[1]!), [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const num = (k: "perTransactionKrw" | "monthlyKrw" | "stepUpOverKrw") => (e: React.ChangeEvent<HTMLInputElement>) => setD({ ...d, [k]: Math.max(0, Math.floor(Number(e.target.value) || 0)) });
  const preview = device ? buildMandate(d, device.publicKeyId) : null;
  const valid = /^\d\d:\d\d$/.test(d.hoursFrom ?? "07:00") && /^\d\d:\d\d$/.test(d.hoursTo ?? "23:00") && d.perTransactionKrw > 0 && d.monthlyKrw >= d.perTransactionKrw && /^\d{4}-\d{2}-\d{2}$/.test(d.validUntilDate);
  const issue = async () => {
    if (!device || !valid) return;
    setBusy(true); setMsg(null);
    try { await api.issue(await signMandate(device, buildMandate(d, device.publicKeyId))); onDone(); } catch (e) { setMsg(`맡기지 못했어요 (${(e as Error).message})`); }
    setBusy(false);
  };
  return (
    <>
      <div className="chips">{TEMPLATES.map((t) => <button key={t.key} className={`chip ${d.key === t.key ? "on" : ""}`} onClick={() => setD(t)}>{t.title}</button>)}</div>
      <section className="card">
        <h2>얼마까지 맡길까요?</h2>
        <div className="field"><label htmlFor="per">한 번에 최대</label><input id="per" inputMode="numeric" value={d.perTransactionKrw} onChange={num("perTransactionKrw")} /></div>
        <div className="field"><label htmlFor="mon">한 달에 최대</label><input id="mon" inputMode="numeric" value={d.monthlyKrw} onChange={num("monthlyKrw")} /></div>
        <div className="field"><label htmlFor="over">이 금액을 넘으면 나에게 다시 묻기</label><input id="over" inputMode="numeric" value={d.stepUpOverKrw} onChange={num("stepUpOverKrw")} /></div>
        <div className="field"><label htmlFor="hf">이 시간대 밖이면 나에게 다시 묻기</label><div className="btn-row"><input id="hf" type="time" aria-label="시작" value={d.hoursFrom ?? "07:00"} onChange={(e) => setD({ ...d, hoursFrom: e.target.value })} /><input type="time" aria-label="끝" value={d.hoursTo ?? "23:00"} onChange={(e) => setD({ ...d, hoursTo: e.target.value })} /></div></div>
        <div className="field"><label htmlFor="until">언제까지</label><input id="until" type="date" value={d.validUntilDate} onChange={(e) => setD({ ...d, validUntilDate: e.target.value })} /></div>
      </section>
      {preview && <section className="card">
        <h2>이렇게 맡깁니다</h2>
        <p className="sentence">AI 에이전트는 <em>{toSentence(preview, merchants)}</em> 결제할 수 있어요.</p>
        <p className="muted" style={{ margin: "12px 4px" }}>{stepUpSentence(preview)}. 카드번호·비밀번호는 넘기지 않아요. 언제든 홈에서 거둘 수 있어요.</p>
        {msg && <p className="tag bad" style={{ padding: 10, marginBottom: 10 }}>{msg}</p>}
        <button className="btn primary" disabled={busy || !valid} onClick={issue}>내 기기 키로 서명하고 맡기기</button>
        {!valid && <p className="muted" style={{ marginTop: 8 }}>한 달 한도는 한 번 한도보다 크거나 같아야 해요.</p>}
      </section>}
    </>
  );
}

// ---------- 이력 ----------
function History({ payments, onOpen }: { payments: Payment[]; onOpen: (p: Payment) => void }) {
  return (
    <section className="card">
      <h2>AI가 요청한 결제 <small>거절도 남아요</small></h2>
      {payments.length === 0 && <p className="muted">아직 없어요.</p>}
      {payments.map((p) => { const [cls, label] = DECISION_TAG[p.decision]; return (
        <button className="row" key={p.paymentId} onClick={() => onOpen(p)}>
          <div className="body"><div className="label">{time(p.createdAt)} · {p.merchantName ?? p.merchantId}</div><div className="value amount">{won(p.totalKrw)}</div></div>
          <span className={`tag ${cls}`}>{label}</span><span className="chev" aria-hidden>›</span>
        </button>); })}
    </section>
  );
}

// ---------- 전체: 기기 키, 철회된 위임 포함 목록, 시연 도구 ----------
function All({ device, mandates, merchants }: { device: DeviceKey | null; mandates: MandateView[]; merchants: MerchantInfo[] }) {
  const [msg, setMsg] = useState<string | null>(null);
  const anchor = async () => { try { const r = await api.anchor(); setMsg(r.count ? `기록 ${r.count}건을 묶어 체인에 올렸어요. 루트 ${r.root?.slice(0, 16)}…` : "새로 올릴 기록이 없어요."); } catch (e) { setMsg(`앵커 실패: 체인이 떠 있는지 확인하세요 (${(e as Error).message})`); } };
  return (
    <>
      <section className="card">
        <h2>내 기기 키</h2>
        <p className="muted">이 브라우저에서 만든 P-256 키예요. 개인키는 내보낼 수 없게 만들어져 은행도 에이전트도 갖지 못해요. 위임장과 결제 확인에 서명할 때만 써요.</p>
        <p className="mono" style={{ marginTop: 8 }}>{device?.publicKeyId ?? "준비 중"}</p>
      </section>
      <section className="card">
        <h2>모든 위임 <small>{mandates.length}건</small></h2>
        {mandates.map((m) => <div className="row" key={m.mandate.mandateId}><div className="body"><div className="value" style={{ fontSize: 15 }}>{toSentence(m.mandate, merchants)}</div><div className="mono">해시 {m.mandate.hash.slice(0, 24)}…</div></div><span className={`tag ${m.status === "ACTIVE" ? "ok" : "bad"}`}>{m.status === "ACTIVE" ? "유효" : "철회됨"}</span></div>)}
      </section>
      <section className="card">
        <h2>시연 도구</h2>
        <p className="muted" style={{ marginBottom: 12 }}>기록 묶음의 Merkle Root를 로컬 체인(모의)에 올려요. 금액·가맹점·개인정보는 올라가지 않아요.</p>
        <button className="btn ghost" onClick={anchor}>지금 앵커하기</button>
        {msg && <p className="muted" style={{ marginTop: 10 }}>{msg}</p>}
      </section>
    </>
  );
}
