// 연동 파일 칸(psd/link.py, 2026-11-27). 정해 두었으면 상태를, 아직이면 처음 한 번 하는 설정(파일 고르기)을 보인다.
// 상태(lk)는 10초마다 새로 받는다(link.js). 연동 파일이 바뀌면 부모가 key로 이 칸을 새로 그린다.
import { useRef, useState } from "react";
import { apiJson, fmtTime, n0, toast } from "../shared.js";
import { setLink } from "../link.js";
import { linkCounts } from "../LinkBar.jsx";

const LINK_PILL = { pending: "s-amber", error: "s-red", same: "s-green", applied: "s-green", waiting: "s-check", dismissed: "s-check", undone: "s-check" };

// 2026-12-19 절차 줄이기: 늘 보이는 건 파일 이름·상태·할 일 버튼 하나. 시각·감지 기록·파일 바꾸기·끊기는 "연동 설정"에 접는다
function LinkStatus({ st, onOpen, onChange, onUnlinked }) {
  const [checking, setChecking] = useState(false);
  const s = st.summary, c = s && s.counts;
  const pre = { applied: "반영함: ", dismissed: "반영 안 함: ", undone: "되돌림: " }[st.state] || "";
  const what = st.state === "error" && s ? s.message : c ? (st.state === "same" ? `그대로 ${n0(c.same)}건` : `${pre}${linkCounts(c, s)}`) : "";
  const times = [
    st.applied_at && `마지막 반영 ${fmtTime(st.applied_at)}${st.applied_batch_id ? ` (업로드 이력 ${st.applied_batch_id}번)` : ""}`,
    st.checked_at && `마지막 확인 ${fmtTime(st.checked_at)}`,
    st.modified && `파일 수정 ${fmtTime(st.modified)}`,
  ].filter(Boolean).join(" · ");
  const issueBad = st.issue && st.issue !== "saving" && (st.issue !== "locked" || st.alert === "locked");
  const check = async () => {
    setChecking(true);
    try {
      const n = await apiJson("/api/link/check", "POST");
      setLink(n);
      toast(n.issue ? `${n.issue_label}: ${n.issue_message}` : `확인했습니다 — ${n.state_label}`);
    } catch (ex) { toast(ex.message); }
    setChecking(false);
  };
  const unset = async () => {
    if (!confirm("연동을 끊을까요?\n파일 감시를 멈춥니다. 이미 반영한 기록과 업로드 이력은 그대로입니다.")) return;
    try {
      const n = await apiJson("/api/link", "DELETE");
      onUnlinked();
      setLink(n);
      toast("연동을 끊었습니다");
    } catch (ex) { toast(ex.message); }
  };
  const main = st.state === "pending" ? "확인하고 반영" : st.state === "error" ? "이유 보기" : null;
  return (
    <div id="lkstat">
      <div className="filters">
        <b title={st.path} style={{ wordBreak: "break-all" }}>{st.file_name || st.path}</b>
        <span className={"pill " + (LINK_PILL[st.state] || "s-check")}>{st.state_label || st.state}</span><span className="small">{what}</span>
        {main && <button className="btn" type="button" onClick={onOpen}>{main}</button>}
      </div>
      {st.issue && <p className={"small " + (issueBad ? "err" : "muted")} style={{ margin: 0 }}>{st.issue_label}: {st.issue_message || ""}{st.issue_since ? ` (${fmtTime(st.issue_since)}부터)` : ""}</p>}
      {!st.watch.running ? <p className="small err" style={{ margin: 0 }}>서버의 파일 감시가 꺼져 있습니다{st.watch.error ? `(${st.watch.error})` : ""} — "연동 설정 › 지금 확인"을 눌러야 봅니다.</p>
        : st.watch.error ? <p className="small err" style={{ margin: 0 }}>감시 오류: {st.watch.error}</p> : null}
      <details className="more"><summary className="small">연동 설정 · 기록</summary>
        <p className="small" style={{ margin: 0, wordBreak: "break-all" }}>{st.path}</p>
        <p className="small muted" style={{ margin: 0 }}>{times || "아직 확인하지 않았습니다"}{st.set_at ? ` · 연동 지정 ${fmtTime(st.set_at)}${st.set_by ? ` (${st.set_by})` : ""}` : ""}{st.excel_open ? " · Excel에서 열려 있음(닫지 않아도 저장할 때마다 봅니다)" : ""}</p>
        <div className="filters">
          {!main && <button className="btn ghost" type="button" onClick={onOpen}>비교 결과 보기</button>}
          <button className="btn ghost" type="button" disabled={checking} onClick={check}>{checking ? "확인하는 중..." : "지금 확인"}</button>
          <button className="btn ghost" type="button" onClick={onChange}>다른 파일로 바꾸기</button>
          <button className="linkbtn" type="button" onClick={unset}>연동 끊기</button>
        </div>
        {st.events.length > 0 && <div className="scroll"><table><tbody><tr><th>때</th><th>무엇</th><th>내용</th></tr>
          {st.events.map((e, i) => <tr key={i}><td className="num">{fmtTime(e.at)}</td><td>{e.label}</td><td className="small" style={{ wordBreak: "break-all" }}>{e.message}</td></tr>)}
        </tbody></table></div>}
      </details>
    </div>
  );
}

export default function LinkPanel({ lk: st, onPreview, onOpen, onUnlinked, onCancelEdit }) {
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState("");
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const pathRef = useRef(null);
  const showForm = !st.path || editing;

  const preview = async p => {
    if (!p) { setErr("엑셀 파일 경로를 적으세요."); return; }
    setErr(null); setBusy(true);
    try { await onPreview(p); } catch (ex) { setErr(ex.message); }
    setBusy(false);
  };
  const browse = async () => {
    setErr(null); setBrowsing(true);
    try {
      const r = await apiJson("/api/link/browse", "POST");
      if (r.path) { setPath(r.path); setBrowsing(false); await preview(r.path); return; }
    } catch (ex) { setErr(ex.message); }
    setBrowsing(false);
  };
  const startEdit = () => { setEditing(true); requestAnimationFrame(() => pathRef.current && pathRef.current.focus()); };
  const cancel = () => { setEditing(false); setErr(null); onCancelEdit(); };

  const body = <>
    {st.path ? !editing && <LinkStatus st={st} onOpen={onOpen} onChange={startEdit} onUnlinked={onUnlinked} />
      : <p className="small muted" style={{ margin: 0 }}>현장 장애 이력 엑셀을 고르면 바로 연동·반영합니다. 그다음부터는 엑셀을 저장할 때마다 바뀐 내용을 알려 줍니다.</p>}
    <form className="filters" hidden={!showForm} noValidate onSubmit={e => { e.preventDefault(); preview(path.trim()); }}>
      <button className="btn" type="button" title="이 PC에서 파일 고르기 창을 엽니다" disabled={browsing} onClick={browse}>{browsing ? "창에서 고르는 중..." : "파일 고르기"}</button>
      <span className="small muted">또는 경로 적기</span>
      <input type="text" ref={pathRef} value={path} onChange={e => setPath(e.target.value)} maxLength={400} placeholder="예: \\서버\공유폴더\장애이력.xlsx 또는 D:\정비\장애이력.xlsx"
        style={{ flex: 1, minWidth: 260 }} aria-label="연동할 엑셀 파일 경로" autoComplete="off" />
      <button className="btn ghost" type="submit" disabled={busy || !path.trim()}>{busy ? "비교하는 중..." : "이 경로로 연동"}</button>
      {st.path && <button className="linkbtn" type="button" onClick={cancel}>취소</button>}
    </form>
    {err && <p className="err">{err}</p>}
    {st.roots.length > 0 && <p className="small muted" style={{ margin: 0 }}>연동할 수 있는 폴더: {st.roots.join(", ")}</p>}
  </>;
  return st.path
    ? <div className="panel form" id="lkpanel"><div className="headrow"><h2>연동 엑셀</h2><span className="small muted">저장하면 {Math.round(st.watch.interval)}초 안에 알려 줍니다</span></div>{body}</div>
    : <div className="panel form" id="lkpanel"><div className="headrow"><h2>정비기록 엑셀 연동</h2><span className="small muted">처음 한 번만</span></div>{body}</div>;
}
