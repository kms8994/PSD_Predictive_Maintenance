// 정비기록 탭의 표시 조각: 기록 표, 비교 결과, 반영 결과(교체주기 변화 카드)
import { useState } from "react";
import { catalog, n0, dotDate, yr, pct, monthsText, cycleRefs, STATUS_KEYS, toast } from "../shared.js";
import { go } from "../router.js";
import { Pill, ActText, CmpBars } from "../ui.jsx";

export function RecTable({ records }) {
  return (
    <div className="scroll"><table><tbody>
      <tr><th>발생일</th><th>역</th><th>위치</th><th>부품</th><th>장애인지</th><th>조치사항</th><th>조치자</th></tr>
      {records.map((r, i) => (
        <tr key={r.id ?? i}>
          <td className="num">{dotDate(r.replaced_on)}</td>
          <td><button className="linkbtn" style={{ padding: 0 }} onClick={() => go({ name: "station", st: r.station_id })}>{r.station_name}</button></td>
          <td>{r.location}</td><td>{r.parts.join(", ")}</td>
          <td><span className="pill s-check">{catalog.reasons[r.reason] || r.reason}</span></td>
          <td className="wrap"><ActText r={r} /></td><td className="muted">{r.created_by || "-"}</td>
        </tr>
      ))}
    </tbody></table></div>
  );
}

export const MoreNote = ({ shown, total }) => total > shown ? <p className="small muted">처음 {n0(shown)}건만 보여 줍니다(전체 {n0(total)}건).</p> : null;

export function diffText(r) {
  const c = r.counts, del = r.deleted;
  return [c.new && `새 기록 ${n0(c.new)}건`, c.changed && `고친 기록 ${n0(c.changed)}건`, del && `지운 기록 ${n0(del)}건`].filter(Boolean).join(" · ") || "바뀐 기록 없음";
}

function ChangeCard({ c, kind }) {
  const b = c.before, a = c.after, d = a.years - b.years;
  const moved = STATUS_KEYS.reduce((m, s) => m + Math.max(0, a.counts[s] - b.counts[s]), 0);
  // 2026-11-02 관리자 검토: 숫자만 보면 계산이 틀린 것처럼 보이는 두 경우에 이유를 붙인다
  const notes = [
    a.prob < b.prob && a.years <= b.years
      && "평균 수명은 짧아졌지만, 가장 위험하던 부품을 이번에 교체해 새것이 됐기 때문에 가장 높은 가능성은 내려갔습니다.",
    a.parts > 1 && moved > Math.max(1, a.failures - b.failures)
      && `평균 수명은 이 역 ${c.part_name} ${a.parts}개 전체에 함께 적용돼, 기록 몇 건에도 여러 문의 상태가 같이 바뀝니다.`,
  ].filter(Boolean);
  return (
    <div className="chg">
      <div className="chg-title"><h3>{c.station_name} · {c.part_name}</h3>
        {Math.abs(d) < 0.05 ? <span className="pill s-check">수명 변화 거의 없음</span> : <span className="pill s-info">평균 수명 {monthsText(d)} {d < 0 ? "짧아짐" : "길어짐"}</span>}</div>
      <div className="chg-big" aria-label={`평균 수명 ${yr(b.years)}에서 ${yr(a.years)}로`}><span className="old">{yr(b.years)}</span><span className="arr" aria-hidden="true">→</span><span className="new">{yr(a.years)}</span></div>
      <CmpBars rows={[["올리기 전", b.years, "b0"], ["올린 뒤", a.years, "b1"]]} refs={cycleRefs(a.formula_years)} aria={`${c.station_name} ${c.part_name} 평균 수명 비교`} />
      <dl className="facts">
        <dt>고장 기록</dt><dd>{b.failures}건 → <b>{a.failures}건</b> <span className="muted small">(부품 {a.parts}개)</span></dd>
        <dt>6개월 고장 가능성(가장 높은 것)</dt><dd>{pct(b.prob)} → <b>{pct(a.prob)}</b> <span className="muted small">(예상 고장 {b.expected.toFixed(1)} → {a.expected.toFixed(1)}건)</span></dd>
      </dl>
      <div className="stchg">{STATUS_KEYS.filter(s => b.counts[s] || a.counts[s]).map(s => <span key={s}><Pill s={s} /> {b.counts[s]} → <b>{a.counts[s]}</b></span>)}</div>
      {notes.map(t => <p key={t} className="small muted" style={{ margin: 0 }}>{t}</p>)}
      {/* 비교(반영 전)는 저장하지 않아 역 화면으로 가면 올리기 전 상태가 보인다 — 그래서 역 링크를 두지 않는다 */}
      {kind !== "compare" && <button className="linkbtn" onClick={() => go({ name: "station", st: c.station_id })}>{c.station_name}역 문별 상태 보기 ›</button>}
    </div>
  );
}

const statusMoved = c => STATUS_KEYS.some(s => c.before.counts[s] !== c.after.counts[s]);

// 반영 결과(kind = upload) 또는 반영하면 바뀔 교체주기(kind = compare)
export function ResultPanel({ r, onUndo, onClose }) {
  // 비교는 높음·보통이 실제로 바뀐 곳을 먼저(주기만 몇 달 바뀐 곳은 그 뒤)
  const ahead = r.kind === "compare";
  const changes = ahead ? [...r.changes.filter(statusMoved), ...r.changes.filter(c => !statusMoved(c))] : r.changes;
  const shown = changes.slice(0, 6), rest = changes.slice(6);
  let summary = null;
  if (ahead) {
    const sum = side => Object.fromEntries(STATUS_KEYS.map(s => [s, r.changes.reduce((n, c) => n + c[side].counts[s], 0)]));
    const b = sum("before"), a = sum("after");
    summary = <div className="stchg"><span><b>상태가 바뀐 곳 {r.changes.filter(statusMoved).length}곳</b></span>
      {STATUS_KEYS.filter(s => b[s] !== a[s]).map(s => <span key={s}><Pill s={s} /> {b[s].toLocaleString()} → <b>{a[s].toLocaleString()}</b></span>)}</div>;
  }
  return (
    <div className="panel result" id="result">
      <div className="resulthead">
        <div>{r.kind === "upload"
          ? <><h2>반영했습니다: {diffText(r)}</h2><p className="small muted">{r.file} · 교체주기와 예정일을 다시 계산했습니다</p></>
          : <><h2>반영하면 {r.changes.length}곳의 교체주기가 이렇게 바뀝니다</h2>{summary}</>}</div>
        {!ahead && <div className="filters">
          {r.kind === "upload" && r.batch_id && <UndoButton id={r.batch_id} onUndo={onUndo} label="이 업로드 되돌리기" />}
          <button className="linkbtn" type="button" onClick={onClose}>닫기</button></div>}
      </div>
      <div className="chgs">{shown.map(c => <ChangeCard key={c.station_id + "-" + c.part_name} c={c} kind={r.kind} />)}</div>
      {rest.length > 0 && <details className="more"><summary>나머지 {rest.length}곳 보기</summary><div className="scroll"><table><tbody>
        <tr><th>역</th><th>부품</th><th>교체주기</th><th>가장 빠른 교체</th></tr>
        {rest.map(c => <tr key={c.station_id + "-" + c.part_name}><td>{c.station_name}</td><td>{c.part_name}</td><td className="num">{yr(c.before.years)} → <b>{yr(c.after.years)}</b></td><td className="num">{dotDate(c.before.next_due)} → {dotDate(c.after.next_due)}</td></tr>)}
      </tbody></table></div></details>}
    </div>
  );
}

export function UndoButton({ id, onUndo, label = "되돌리기", style }) {
  const [busy, setBusy] = useState(false);
  const click = async () => {
    if (!confirm("이 업로드를 되돌릴까요?\n그때 넣은 기록은 지우고, 그때 지우거나 고친 기록은 원래대로 돌려놓습니다.")) return;
    setBusy(true);
    try { await onUndo(id); } catch (ex) { toast(ex.message); setBusy(false); }
  };
  return <button className="btn ghost" type="button" style={style} disabled={busy} onClick={click}>{busy ? "되돌리는 중..." : label}</button>;
}

function ChangedRows({ list }) {
  const What = ({ r }) => <>{r.parts.join(", ")} · {catalog.reasons[r.reason] || r.reason}{r.action && <> · <ActText r={r} /></>}</>;
  return list.map(({ before: b, after: a }, i) => <tr key={i}><td className="num">{dotDate(a.replaced_on)}</td><td>{a.station_name}</td><td>{a.location}</td><td className="muted"><What r={b} /></td><td><b><What r={a} /></b></td></tr>);
}

// 비교 결과(아직 저장 안 함): 새 기록·고친 기록·엑셀에 없는 기록 + 반영하면 바뀌는 교체주기.
// o: title·head(위에 덧붙일 줄)·applyLabel·busyLabel·alwaysApply(바뀐 게 없어도 버튼)·noDelete(지우기 체크 숨김)
//    onApply(지우기)·onDismiss(반영 안 함)·onRecompare(지우기 체크를 바꿈)·onClose
export function ComparePanel({ r, o }) {
  const c = r.counts;
  const [applying, setApplying] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const nothing = !c.new && !c.changed && !c.db_duplicates && !(c.missing && r.delete_missing);
  const notes = [
    c.file_duplicates && `엑셀 안에 똑같은 줄이 ${n0(c.file_duplicates)}개 더 있어 한 번만 넣습니다.`,
    c.db_duplicates && `지금 기록에 두 번 들어간 기록 ${n0(c.db_duplicates)}건은 하나만 남깁니다.`,
    r.skipped_other_line && `동해선이 아닌 줄 ${n0(r.skipped_other_line)}개는 건너뛰었습니다.`,
    r.skipped_not_target && `예측 대상이 아닌 소분류 ${n0(r.skipped_not_target)}줄은 건너뛰었습니다(${r.skipped_not_target_by.map(x => `${x.name} ${n0(x.rows)}`).join(", ")}). 가동문은 가이드레일 장애내용인 줄만 가이드레일로 받습니다.`,
    r.added_tracks && r.added_tracks.length && `기록에 처음 나온 선로의 문을 만듭니다: ${r.added_tracks.join(", ")}`,
    r.station_info_changed && r.station_info_changed.length && `역 정보(본부·PSD설치·업체 등)를 고칩니다: ${r.station_info_changed.join(", ")}`,
  ].filter(Boolean);
  const apply = async () => {
    setApplying(true);
    try { await o.onApply(r.delete_missing); } catch (ex) { toast(ex.message); setApplying(false); }
  };
  const dismiss = async () => {
    setDismissing(true);
    try { await o.onDismiss(); } catch (ex) { toast(ex.message); setDismissing(false); }
  };
  // 지우기를 켜고 끄면 교체주기 영향도 달라져 다시 비교한다
  const toggleDel = async e => {
    setDelBusy(true);
    try { await o.onRecompare(e.target.checked); } catch (ex) { toast(ex.message); setDelBusy(false); }
  };
  const closeOnly = nothing && !o.alwaysApply;
  return (
    <>
      <div className="panel result" id="cmp-panel">
        <div className="resulthead">
          <div><h2>{o.title || "비교 결과"}: {nothing ? "바뀌는 기록이 없습니다" : "아직 저장하지 않았습니다"}</h2>
            <p className="small muted">{r.file} · 비교 범위 {r.scope.stations}개 역, {dotDate(r.scope.from)}(엑셀 {r.scope.from_row}행) ~ {dotDate(r.scope.to)}(엑셀 {r.scope.to_row}행) · 이 범위 밖의 기록은 건드리지 않습니다</p></div>
          <div className="filters">
            {!closeOnly && <button className="btn" type="button" disabled={applying} onClick={apply}>{applying ? (o.busyLabel || "반영하는 중...") : (o.applyLabel || "반영하기")}</button>}
            {o.onDismiss && <button className="btn ghost" type="button" disabled={dismissing} onClick={dismiss}>이번 변경은 반영 안 함</button>}
            <button className="linkbtn" type="button" onClick={o.onClose}>{closeOnly ? "닫기" : "취소"}</button>
          </div>
        </div>
        {o.head}
        <div className="stchg"><span>새 기록 <b>{n0(c.new)}</b>건</span><span>고친 기록 <b>{n0(c.changed)}</b>건</span><span>지운 기록 <b>{n0(c.missing)}</b>건</span>{r.bad_count > 0 && <span className="err">틀린 줄 <b>{n0(r.bad_count)}</b>개</span>}<span className="muted">그대로 {n0(c.same)}건</span></div>
        {nothing && !c.missing && <p className="small muted">이미 반영된 파일입니다.</p>}
        {r.bad_count > 0 && <div className="panel" style={{ padding: 12, borderColor: "var(--red)" }}>
          <b>틀린 줄 {n0(r.bad_count)}개는 빼고 반영합니다</b> <span className="small muted">엑셀에서 고쳐 저장하면 다음에 들어갑니다</span>
          <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 20 }}>{r.bad_rows.slice(0, 10).map((x, i) => <li key={i}>{x}</li>)}</ul>
          {r.bad_rows.length > 10 && <details className="more"><summary className="small">나머지 {n0(r.bad_count - 10)}개 보기</summary>
            <ul className="small" style={{ margin: 0, paddingLeft: 20 }}>{r.bad_rows.slice(10).map((x, i) => <li key={i}>{x}</li>)}</ul><MoreNote shown={r.bad_rows.length} total={r.bad_count} /></details>}
        </div>}
        {notes.map(t => <p key={t} className="small">{t}</p>)}
        {r.warning_count > 0 && <details className="more"><summary className="small">확인할 것 {n0(r.warning_count)}건 — 받았지만 양식 규칙과 다른 줄</summary>
          <ul className="small muted" style={{ margin: 0, paddingLeft: 20 }}>{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul><MoreNote shown={r.warnings.length} total={r.warning_count} /></details>}
        {c.new > 0 && <details className="more" open={c.new <= 10}><summary>새 기록 {n0(c.new)}건</summary><RecTable records={r.new} /><MoreNote shown={r.new.length} total={c.new} /></details>}
        {c.changed > 0 && <details className="more" open><summary>고친 기록 {n0(c.changed)}건 (같은 역·문·날짜, 사유·조치·부품이 다름)</summary>
          <div className="scroll"><table><tbody><tr><th>작업일</th><th>역</th><th>위치</th><th>지금</th><th>엑셀</th></tr><ChangedRows list={r.changed} /></tbody></table></div><MoreNote shown={r.changed.length} total={c.changed} /></details>}
        {c.missing > 0 && <div className="panel" style={{ padding: 12, borderColor: r.missing_warn ? "var(--red)" : "var(--line)" }}>
          <b>엑셀에서 지운 기록 {n0(c.missing)}건 — {r.delete_missing ? "같이 지웁니다" : "이번엔 지우지 않습니다"}</b>
          <p className={"small " + (r.missing_warn ? "err" : "muted")} style={{ margin: 0 }}>{r.missing_warn
            ? `꽤 많습니다. 다른 파일을 고른 건 아닌지, 엑셀 ${r.scope.from_row}행(${dotDate(r.scope.from)})처럼 동떨어진 날짜 한 줄 때문에 범위가 넓어진 건 아닌지 확인하세요.`
            : r.delete_held ? "틀린 줄이 있어서 그 줄을 고치는 중일 수 있습니다. 틀린 줄을 고치면 지웁니다."
            : "비교 범위 안에 있는데 엑셀에는 없는 기록입니다."}</p>
          <details className="more"><summary>{n0(c.missing)}건 보기</summary><RecTable records={r.missing} /><MoreNote shown={r.missing.length} total={c.missing} /></details>
          {!o.noDelete && o.onRecompare && <label className="small"><input type="checkbox" checked={!!r.delete_missing} disabled={delBusy} onChange={toggleDel} /> 이 {n0(c.missing)}건을 지웁니다</label>}
        </div>}
      </div>
      {r.changes.length > 0 && <ResultPanel r={{ kind: "compare", ...r }} />}
    </>
  );
}

export function LinkErrorPanel({ r, head, extra, onClose }) {
  const e = r.error;
  return (
    <div className="panel result" style={{ borderColor: "var(--red)" }}>
      <div className="resulthead"><div><h2>파일을 읽지 못해 반영할 수 없습니다</h2>
        <p className="small muted" style={{ margin: 0 }}>읽을 수 있는 줄이 없거나 양식이 다릅니다. 엑셀에서 고쳐 저장하면 다시 비교합니다.</p></div>
        <div className="filters">{extra}<button className="linkbtn" type="button" onClick={onClose}>닫기</button></div></div>
      {head}
      <p className="err" style={{ margin: 0 }}>{e.message}</p>
      {e.errors.length > 0 && <><ul className="small" style={{ margin: 0, paddingLeft: 20 }}>{e.errors.map((x, i) => <li key={i}>{x}</li>)}</ul><MoreNote shown={e.errors.length} total={e.error_count} /></>}
    </div>
  );
}
