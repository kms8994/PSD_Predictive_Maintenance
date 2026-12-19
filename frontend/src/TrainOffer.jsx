// AI 모델 학습 알림(2026-12-19): 한 달에 한 번, 학습할 수 있을 때만 점검 탭 맨 위에 뜬다. 담당자가 이름을 적고 동의해야 학습한다.
// 첫 학습 때만 방식을 고른다 — 처음부터(담당 부서 기록만) / 이어서(더미로 미리 학습한 모델 + 담당 부서 기록). 그 뒤엔 같은 방식.
import { useEffect, useState } from "react";
import { api, apiPost, dotDate, toast, rememberWho } from "./shared.js";

const HIDE_KEY = "psd-train-later";  // "다음에"를 누르면 이 브라우저에서 이번 달엔 다시 띄우지 않는다
const thisMonth = () => new Date().toISOString().slice(0, 7);

export default function TrainOffer() {
  const [o, setO] = useState(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("");
  const [who, setWho] = useState(() => rememberWho("") || "");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);  // 이번에 동의한 학습의 결과
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY) === thisMonth(); } catch (e) { return false; } });

  const load = () => api("/api/risk-models/offer").then(setO).catch(() => setO(null));
  useEffect(() => { load(); }, []);
  useEffect(() => {  // 학습 중이면 5초마다 확인
    if (!o || !o.running) return;
    const t = setTimeout(() => api("/api/risk-models/offer").then(n => { setO(n); if (!n.running && busy) { setBusy(false); setDone(n); } }).catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, [o, busy]);

  if (!o) return null;
  if (o.running) return <div className="fresh"><span><b>AI 모델 학습 중…</b> <span className="muted">30초쯤 걸립니다. 그동안 다른 화면을 써도 됩니다.</span></span></div>;
  if (done) {
    const r = done.last_result;
    const msg = done.error ? `학습 실패 — 지금 모델을 그대로 씁니다 (${done.error})`
      : r && r.accepted ? "학습 끝 — 새 모델로 바꿨습니다." : "학습 끝 — 새 모델이 지금 모델보다 낫지 않아 그대로 씁니다.";
    return <div className="fresh"><span><b>{msg}</b>{r && r.reason ? <span className="muted"> {r.reason}</span> : null}</span>
      <button className="linkbtn" type="button" onClick={() => setDone(null) || setO({ ...o, can: false })}>닫기</button></div>;
  }
  if (!o.can || hidden) return null;

  const first = !o.mode;
  const later = () => { try { localStorage.setItem(HIDE_KEY, thisMonth()); } catch (e) { /* 그만 */ } setHidden(true); };
  const agree = async () => {
    const w = who.trim();
    if (!w) { toast("동의하는 사람 이름을 적으세요"); return; }
    if (first && !mode) { toast("학습 방식을 고르세요"); return; }
    setBusy(true);
    try {
      await apiPost("/api/risk-models/retrain", { agreed_by: rememberWho(w), mode: first ? mode : null });
      setOpen(false);
      setO({ ...o, running: true, can: false });
    } catch (ex) { toast(ex.message); setBusy(false); }
  };
  const pre = o.pretrained;

  return (
    <div className="fresh train-offer">
      <span><b>AI 모델을 다시 학습할 수 있습니다</b> <span className="muted">· 한 달에 한 번 · {o.last_trained_at ? `지난 학습 ${dotDate(String(o.last_trained_at).slice(0, 10))}` : "현장 기록으로는 처음"}</span></span>
      {!open && <span style={{ display: "flex", gap: 12 }}><button className="linkbtn" type="button" onClick={later}>다음에</button><button className="btn" type="button" onClick={() => setOpen(true)}>학습하기</button></span>}
      {open && <div className="train-form">
        {first ? <fieldset>
          <legend><b>학습 방식</b> <span className="small muted">처음 한 번만 고르고, 이후 매달 같은 방식으로 학습합니다</span></legend>
          <label><input type="radio" name="tmode" value="scratch" checked={mode === "scratch"} onChange={() => setMode("scratch")} />
            <b>처음부터</b> <span className="small muted">— 담당 부서 기록만으로 학습</span></label>
          <label className={pre ? undefined : "muted"}><input type="radio" name="tmode" value="continue" disabled={!pre} checked={mode === "continue"} onChange={() => setMode("continue")} />
            <b>이어서</b> <span className="small muted">— 더미로 미리 학습한 모델에 담당 부서 기록을 더해 학습{pre ? ` (가상 노선 ${pre.lines}벌)` : " (미리 학습한 모델 없음)"}</span></label>
        </fieldset>
          : <p className="small" style={{ margin: 0 }}>학습 방식: <b>{o.mode === "continue" ? "이어서" : "처음부터"}</b> <span className="muted">({o.chosen_by} · {dotDate(String(o.chosen_at).slice(0, 10))})</span></p>}
        <p className="small muted" style={{ margin: 0 }}>새 모델이 지금 모델보다 못하면 바꾸지 않습니다. 동의한 사람은 학습 이력에 남습니다.</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input type="text" placeholder="동의하는 사람" aria-label="동의하는 사람" value={who} onChange={e => setWho(e.target.value)} maxLength={50} />
          <button className="btn" type="button" disabled={busy} onClick={agree}>동의하고 학습</button>
          <button className="linkbtn" type="button" onClick={() => setOpen(false)}>취소</button>
        </div>
      </div>}
    </div>
  );
}
