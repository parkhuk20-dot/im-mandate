// 결제 내역(분쟁 판정) 화면. 결과·기본 내역만 보이고, 검증 상세는 "세부내역 확인"을 눌러야 보인다. 은행(게이트웨이)이 준 증거 묶음을 이 브라우저가 직접 다시 계산한다: 해시·서명·포함 증명, 그리고 체인의 루트(JSON-RPC).
// 스타일은 IMbank_1365 디자인 시스템(badge·card·sheet)을 쓴다. 검증기는 ../../ledger/src/verify.ts 그대로다(node 스크립트와 같은 파일). 법적 책임이 아니라 "증거가 가리키는 것"만 보여 준다. 모의다.
import { useCallback, useEffect, useState } from "react";
import { api, type Payment } from "./api.ts";
import { DENY_KO, toSentence, won } from "./mandate.ts";
import { evmReader, verifyEvidence, type ChainReader, type Evidence, type Verdict } from "../../ledger/src/verify.ts";

// 로컬 시연: 체인 노드(/rpc)에서 Root를 읽는다. 배포본(VITE_CHAIN_MODE=file): 체인이 없어 서버가 내준 앵커 파일을 읽는다 — 그만큼 은행을 믿어야 한다.
const FILE_MODE = import.meta.env.VITE_CHAIN_MODE === "file";
// 배포본은 서버 인스턴스마다 기록이 따로 있을 수 있다. 다른 인스턴스에 물어 기록을 못 찾은 것을 "변조"로 판정하면 안 되므로, 못 찾으면 "읽지 못함"(확인 중)으로 둔다.
const fileReader = (): ChainReader => ({
  root: async (_ref, batchId) => { const r = (await api.anchors()).anchors.find((a) => a.batchId === batchId)?.root; if (!r) throw new Error("이 서버에서 확정 기록을 찾지 못함(배포본 한계). 잠시 뒤 다시 확인해 주세요"); return r; },
  mandateStatus: async (_ref, hash) => { const st = (await api.anchors()).mandates[hash]?.status; if (!st) throw new Error("이 서버에서 위임장 상태를 찾지 못함(배포본 한계)"); return { status: st }; },
});

const VERDICT_CLASS: Record<Verdict, string> = { OK: "ok", BLOCKED: "blocked", MISMATCH: "mismatch", TAMPERED: "tampered", SCOPE_VIOLATION: "tampered", PENDING: "pending" };
const STEP_NAME = ["에이전트 일치", "① 위임장 서명", "② 체인의 철회 상태", "③ 유효 기간", "④ 가맹점·동작 범위", "⑤ 가맹점 서명", "⑥ 1회 한도", "⑦ 월 누적 한도·잔액", "⑧ 단계 상승 필요 여부"];
type Result = Awaited<ReturnType<typeof verifyEvidence>>;

export function Dispute({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const [ev, setEv] = useState<Evidence | null>(null), [res, setRes] = useState<Result | null>(null), [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const e = await api.evidence(payment.paymentId); setEv(e); setRes(await verifyEvidence(e, FILE_MODE ? fileReader() : evmReader("/rpc", import.meta.env.VITE_REGISTRY_ADDRESS))); } catch (e) { setMsg((e as Error).message); }
  }, [payment.paymentId]);
  useEffect(() => { void load(); }, [load]);
  const anchorAndRetry = async () => { setMsg(null); try { await api.anchor(); } catch (e) { setMsg(`확정하지 못했어요 (${(e as Error).message})`); } await load(); };

  const [detail, setDetail] = useState(false);
  const req = ev?.records.find((r) => r.kind === "PAYMENT_REQUEST"), stepUp = ev?.records.find((r) => r.kind === "STEP_UP" && r.decision === "APPROVED");
  const items = (req?.cart.items as { name: string; qty: number }[] | undefined) ?? [];
  const result = payment.decision === "APPROVED" ? "결제됨" : payment.decision === "DENIED" ? `결제 안 됨 · ${payment.reason ? DENY_KO[payment.reason] ?? "은행이 막음" : "은행이 막음"}` : "확인 대기";
  const when = `${payment.createdAt.slice(0, 10).replace(/-/g, ".")} ${payment.createdAt.slice(11, 16)}`;
  return (
    <div className="sheet-back" role="dialog" aria-modal aria-label="결제 내역">
      <div className="sheet">
        <h2>결제 내역</h2>
        {res ? <div className={`verdict ${VERDICT_CLASS[res.verdict]}`}>{res.label}</div> : <div className="verdict pending">확인하는 중…</div>}
        {res?.verdict === "PENDING" && res.reason !== "사용자 확인 대기 중" && <button className="btn ghost sm" onClick={anchorAndRetry}>기록 확정하고 다시 확인하기</button>}
        {msg && <div className="alert err" style={{ marginBottom: 0 }}><h3>{msg}</h3></div>}

        <div className="receipt">
          <div className="kv"><span className="k">받는 곳</span><span className="v">{payment.merchantName ?? payment.merchantId}</span></div>
          {items.length > 0 && <div className="kv"><span className="k">내용</span><span className="v">{items.map((i) => `${i.name}${i.qty > 1 ? ` × ${i.qty}` : ""}`).join(", ")}</span></div>}
          <div className="kv"><span className="k">금액</span><span className="v amount">{won(payment.totalKrw)}</span></div>
          <div className="kv"><span className="k">일시</span><span className="v">{when}</span></div>
          <div className="kv"><span className="k">결과</span><span className="v">{result}</span></div>
          {stepUp && <div className="kv"><span className="k">내 확인</span><span className="v">기기 키로 직접 승인함</span></div>}
          {ev && <div className="kv"><span className="k">맡긴 범위</span><span className="v">{toSentence(ev.mandate, ev.merchantKey ? [{ merchantId: ev.merchantKey.merchantId, name: ev.merchantKey.name ?? ev.merchantKey.merchantId, category: ev.merchantKey.category ?? "", actions: ev.merchantKey.actions ?? [] }] : [])}</span></div>}
        </div>

        <button className="detail-toggle" aria-expanded={detail} onClick={() => setDetail((d) => !d)}>세부내역 확인 {detail ? "▴" : "▾"}</button>
        {detail && ev && req && <div className="evidence">
          <p className="small muted" style={{ lineHeight: 1.6, margin: 0 }}>은행이 준 자료를 이 브라우저가 다시 계산했어요. {FILE_MODE ? "이 배포본은 체인이 없어 기록 요약값도 은행 서버가 내준 파일에서 읽어요(로컬 시연은 체인 노드에서 읽습니다)." : "체인은 은행 서버가 아니라 체인 노드에서 읽었어요(시연에서는 앱 서버의 /rpc 중계를 거침)."}{res?.reason ? ` 사유 코드: ${res.reason}` : ""}</p>
          <div className="box"><h4>① 위임장 <span className="badge ok">사용자 기기 서명</span></h4>
            <p className="mono">해시 {ev.mandate.hash.slice(0, 32)}… · 체인 상태 {res?.chainMandateStatus ?? "—"}</p></div>
          <div className="box"><h4>② 은행 검증 결과 <span className={`badge ${req.decision === "DENIED" ? "warn" : req.decision === "APPROVED" ? "ok" : "pending"}`}>{req.decision}</span></h4>
            {(req.checks as { step: number; ok: boolean; code?: string }[]).map((c) => <div className="check" key={c.step}><span>{STEP_NAME[c.step] ?? c.step}</span><span className={`badge ${c.ok ? "ok" : c.code === "STEP_UP_REQUIRED" ? "pending" : "warn"}`}>{c.ok ? "통과" : c.code}</span></div>)}
            {stepUp && <div className="check"><span>사용자 직접 승인(기기 서명)</span><span className="badge ok">있음</span></div>}</div>
          <div className="box"><h4>③ 이 브라우저가 다시 계산한 것 <span className="badge neutral">포함 증명</span></h4>
            {res?.checks.map((c, k) => <div className="check" key={k}><span>{c.name}{c.detail ? <span className="muted"> — {c.detail}</span> : null}</span><span className={`badge ${c.ok === null ? "pending" : c.ok ? "ok" : "warn"}`}>{c.ok === null ? "보류" : c.ok ? "일치" : "불일치"}</span></div>)}</div>
        </div>}
        <button className="btn primary" onClick={onClose}>닫기</button>
        <p className="small muted" style={{ textAlign: "center", margin: 0 }}>법적 책임 판단이 아니라 기록이 가리키는 결과예요.</p>
      </div>
    </div>
  );
}
