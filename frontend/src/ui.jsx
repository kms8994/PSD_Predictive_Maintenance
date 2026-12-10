// 여러 탭이 같이 쓰는 작은 조각: 상태 표시, 범례, 불러오기, 누르면 화면 이동, 마우스 올림 상자(data-tip), 보고서 내려받기
import { Fragment, useEffect, useState } from "react";
import { catalog, pct, yr, STATE } from "./shared.js";
import { go } from "./router.js";

// 상태는 색만으로 구분하지 않게 모양도 붙인다(CSS .pill.stp): 높음 ●, 기록 부족 점선 ○, 보통 ▲, 낮음 ○
export const Pill = ({ s, className = "" }) => <span className={`pill stp ${STATE[s][1]}${className ? " " + className : ""}`}>{STATE[s][0]}</span>;

// 판정은 주기 계산 결과라 상태색(빨강·노랑·초록)을 쓰지 않는다. "안전" 옆에 빨간 "짧음 확실"이 붙어 위험처럼 보였다
export const JUDGE = {
  같음: ["10년과 같음", "s-check", "비중을 어떻게 잡아도 10년과 0.5년 이내로 차이 납니다."],
  짧음_확실: ["10년보다 짧음", "s-info", "원인 비중을 어떻게 잡아도 10년보다 짧습니다."],
  김_확실: ["10년보다 김", "s-check", "원인 비중을 어떻게 잡아도 10년보다 깁니다. 10년보다 늦은 교체는 권고하지 않고 참고로만 보여 줍니다."],
  불확실: ["10년 안팎", "s-check", "원인 비중에 따라 10년보다 짧게도, 길게도 나옵니다."],
  날씨무관: ["날씨 보정 없음", "s-check", "날씨가 수명을 줄인다는 정량 근거를 찾지 못해 제조사 권장 10년을 씁니다."],
  공식없음: ["기록으로 배움", "s-info", "이 부품은 수명을 계산할 공식이 없어 기준 10년을 약하게만 믿고, 고장 기록이 쌓일수록 기록 쪽으로 옮겨 갑니다(공식이 있는 부위보다 빨리 움직입니다)."],
};
export const JPill = ({ j }) => <span className={"pill " + JUDGE[j][1]}>{JUDGE[j][0]}</span>;

// 범례: 앞으로 6개월 안 고장 가능성 기준(AI 관리에서 바꿀 수 있다). extra = 끝에 덧붙일 것
export function Legend({ checkN = 0, extra = null }) {
  const d = catalog.statusDefault;
  return (
    <div className="legend"><span className="small muted">앞으로 6개월 안 고장 가능성</span>
      <Pill s="빨강" /><span className="muted">{pct(d.high_prob)} 이상</span>
      <Pill s="노랑" /><span className="muted">{pct(d.mid_prob)} 이상</span>
      <Pill s="초록" /><span className="muted">그 아래</span>
      {checkN > 0 && <><Pill s="확인_필요" /> <span className="muted">고장 기록이 적어 아직 모름</span></>}
      {extra}
    </div>
  );
}

// 서버를 막 켠 뒤에는 수명 보정·내년 예측을 미리 계산하느라 20초쯤 걸린다 — 빈 화면으로 기다리게 하지 않고 이유를 적는다(2026-11-30)
export function Loading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 1500); return () => clearTimeout(t); }, []);
  return <p className="muted loading" style={{ paddingTop: 18 }}>불러오는 중…{slow && <> <span className="small">서버를 켠 직후에는 수명과 내년 예측을 처음 계산하느라 <b>20초쯤</b> 걸릴 수 있습니다. 한 번 계산하면 다음부터는 바로 열립니다.</span></>}</p>;
}
export const ErrorPanel = ({ msg, retry }) => (
  <section className="view"><div className="panel"><h2>불러오지 못했습니다</h2><p className="small muted">{msg}</p><button className="btn" onClick={retry}>다시 시도</button></div></section>
);

// 데이터 받기: deps(보통 router의 nonce)가 바뀌면 다시 받는다. 다시 받는 동안엔 앞 데이터를 그대로 보인다(화면이 튀지 않게)
export function useLoad(fn, deps) {
  const [s, setS] = useState({ data: undefined, err: null });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(fn).then(
      data => { if (alive) setS({ data, err: null }); },
      e => { if (alive) setS(x => ({ data: x.data, err: e.message || String(e) })); });
    return () => { alive = false; };
  }, [...deps, again]);  // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, retry: () => setAgain(x => x + 1) };
}
// 받는 중·실패를 한 번에: 화면 함수는 data가 있을 때만 그린다
export function Loaded({ load, children }) {
  if (load.err) return <ErrorPanel msg={load.err} retry={load.retry} />;
  if (load.data === undefined) return <Loading />;
  return children(load.data);
}

// 누르면 화면 이동: 버튼엔 goBtn, 표의 줄 등 버튼이 아닌 것엔 goRow(키보드 Enter·Space도)
export const goBtn = v => ({ onClick: () => go(v) });
// data-go: 누를 수 있는 줄의 모양(CSS .wtable tr[data-go] 등)
export const goRow = v => ({
  "data-go": "1", tabIndex: 0, onClick: () => go(v),
  onKeyDown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(v); } },
});
export const keyClick = f => ({ onClick: f, onKeyDown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); f(); } } });

// 마우스를 올리면(또는 키보드 포커스) 뜨는 작은 상자(Tip.jsx): 제목 t, 줄 r = [[이름, 값]]
export const tip = (t, r) => ({ "data-tip": JSON.stringify({ t, r }) });

// 역마다 높음·보통 부품이 차지하는 몫(나머지 회색 = 낮음)
export function MiniBar({ c }) {
  const all = c.빨강 + c.확인_필요 + c.노랑 + c.초록;
  if (!all) return null;
  const seg = (n, cls) => n ? <i className={cls} style={{ width: Math.max(n / all * 100, 1.5).toFixed(1) + "%" }}></i> : null;
  return <span className="mbar" aria-hidden="true">{seg(c.빨강, "r")}{seg(c.노랑, "y")}</span>;
}

// 보고서 내려받기: 범위(전체 역·역 하나)와 형식(엑셀·PDF). fixedSt가 있으면 그 역 보고서만
const reportUrl = (st, fmt) => fmt === "pdf" ? (st ? `/api/stations/${st}/report.pdf` : "/api/report.pdf") : "/api/report" + (st ? "?station_id=" + st : "");
export function ReportBox({ stations = [], fixedSt }) {
  const [st, setSt] = useState(fixedSt || "");
  const [fmt, setFmt] = useState("xlsx");
  return (
    <div className="repbox filters">
      {!fixedSt && <select className="rep-st" aria-label="보고서 범위" value={st} onChange={e => setSt(e.target.value)}><option value="">전체 역</option>{stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
      <div className="seg" role="group" aria-label="파일 형식">{[["xlsx", "엑셀"], ["pdf", "PDF"]].map(([f, l]) => <button key={f} type="button" className="segbtn rep-fmt" aria-pressed={fmt === f} onClick={() => setFmt(f)}>{l}</button>)}</div>
      <a className="btn ghost rep-link" href={reportUrl(st, fmt)} download style={{ textDecoration: "none" }}>내려받기</a>
    </div>
  );
}

// 가로 막대 비교(항상 0년부터 — 막대 길이로 크기를 비교하므로). rows = [[이름, 년, "b0"|"b1"]], refs = [[년, 이름]].
// SVG로 그리면 좁은 카드에서 글자까지 같이 줄어 읽기 힘들어서 HTML로 그린다(글자 크기 고정)
export function CmpBars({ rows, refs, aria }) {
  const max = Math.max(10.5, ...rows.map(r => r[1]), ...refs.map(r => r[0]));
  const at = v => `calc((100% - 52px) * ${(v / max).toFixed(4)})`;
  const n = rows.length;
  return (
    <div className="cmp" role="img" aria-label={aria + ": " + rows.map(r => r[0] + " " + yr(r[1])).join(", ")}>
      {refs.length > 0 && <>
        <span className="cmp-ov" style={{ gridRow: `1 / ${n + 2}` }}>{refs.map(([v, t]) => <i key={t} style={{ left: at(v) }}><em>{t}</em></i>)}</span>
        <span className="cmp-hd" style={{ gridRow: 1 }}></span>
      </>}
      {rows.map(([t, v, cls], i) => <Fragment key={t}>
        <span className="cmp-l" style={{ gridRow: i + 2 }}>{t}</span>
        <span className="cmp-t" style={{ gridRow: i + 2 }}><span className={"cmp-b " + cls} style={{ width: at(v) }}></span><b>{yr(v)}</b></span>
      </Fragment>)}
      <span className="cmp-t cmp-ax" style={{ gridRow: n + 2 }}>{[0, 5, 10].map(v => <i key={v} style={{ left: at(v) }}>{v}년</i>)}</span>
    </div>
  );
}

// 조치사항(양식) + 장애내용·고장원인·조치 상세 한 줄. 설치일·주기 보정은 "교체"만 새 수명 시작으로 본다
export function ActText({ r }) {
  if (!r.action) return null;
  const extra = [r.symptom, r.symptom_detail, r.cause_text, r.action_detail].filter(Boolean).join(" · ");
  return <>{catalog.actions[r.action] || r.action}{extra && <div className="small muted">{extra}</div>}</>;
}
