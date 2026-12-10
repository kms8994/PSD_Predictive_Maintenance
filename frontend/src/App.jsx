import { useEffect, useState } from "react";
import ThemeSwitch from "./ThemeSwitch.jsx";
import LinkBar from "./LinkBar.jsx";
import Drawer from "./Drawer.jsx";
import Tip from "./Tip.jsx";
import { catalog, dotDate, loadCatalog } from "./shared.js";
import { useRoute, go, startRouter } from "./router.js";
import { startLinkPolling } from "./link.js";
import { ErrorPanel, Loading } from "./ui.jsx";
import HomeView, { WorkView } from "./views/HomeView.jsx";
import RouteView from "./views/RouteView.jsx";
import StationView from "./views/StationView.jsx";
import PlanView from "./views/PlanView.jsx";
import AnalysisView from "./views/AnalysisView.jsx";
import ModelView from "./views/ModelView.jsx";
import RecordsView from "./records/RecordsView.jsx";

// 머리 영역(탭·뒤로·밝기·연동 알림)과 화면 틀. 화면은 주소(router.js)를 따라 고른다
const TABS = [
  ["home", "이번 달 점검", { name: "home" }],
  ["route", "역별 현황", { name: "route" }],
  ["plan", "내년 부품 수량", { name: "plan" }],
  ["analysis", "날씨·고장", { name: "analysis" }],
  ["records", "정비기록", { name: "records" }],
];
const TAB_OF = { home: "home", work: "home", route: "route", station: "route", part: "route", plan: "plan", records: "records", analysis: "analysis", model: "ai" };
const VIEWS = { home: HomeView, work: WorkView, route: RouteView, station: StationView, plan: PlanView, analysis: AnalysisView, model: ModelView, records: RecordsView };

export default function App() {
  const { view, nonce, ready } = useRoute();
  const [err, setErr] = useState(null);
  const [tries, setTries] = useState(0);
  // 분류표(부품 이름·사유·조치)를 먼저 받아야 주소를 읽을 수 있다(정비기록 거르기 값 확인)
  useEffect(() => {
    setErr(null);
    loadCatalog().then(startRouter).catch(e => setErr(e.message || String(e)));
  }, [tries]);
  useEffect(() => { startLinkPolling(); }, []);  // 연동 파일 알림: 10초마다, 탭으로 돌아올 때도(link.js)
  const tab = TAB_OF[view.name];
  const View = VIEWS[view.name] || HomeView;
  // 역은 역마다 새로 그린다(다른 역의 펼친 목록·거르기가 남지 않게)
  const key = view.name === "station" ? "station-" + view.st : view.name;
  return (
    <>
      <header className="top">
        <div className="top-inner">
          {/* 날짜 옆의 ‹ ›가 날짜를 바꾸는 버튼처럼 보여(2026-11-30) 왼쪽 끝 "← 뒤로" 하나로. 앞으로 가기는 브라우저 버튼으로 */}
          <button className="navbtn backbtn" aria-label="이전 화면으로" title="이전 화면으로" onClick={() => history.back()}>← 뒤로</button>
          <span className="badge" aria-hidden="true">동해</span><h1>스크린도어 교체 관리</h1>
          <span className="asof">{catalog.today ? dotDate(catalog.today) + " 기준" + (catalog.taxonomy === "sample" ? " · 예시 분류표" : "") : ""}</span>
          <nav className="tabs" role="tablist">
            {TABS.map(([id, label, v]) => <button key={id} className="tab" role="tab" aria-selected={ready && tab === id} onClick={() => go(v)}>{label}</button>)}
            <button className="tab" role="tab" aria-selected={ready && tab === "ai"} title="상태 기준·날씨 학습·AI 모델" onClick={() => go({ name: "model" })}>⚙ AI 관리</button>
          </nav>
          <ThemeSwitch />
        </div>
        <LinkBar />
      </header>
      <main className="wrap" id="app">
        {err ? <ErrorPanel msg={err} retry={() => setTries(x => x + 1)} /> : !ready ? <Loading /> : <View key={key} view={view} nonce={nonce} />}
      </main>
      <div className="toast" id="toast" hidden></div>
      <Tip key={nonce} />
      {ready && <Drawer view={view} />}
    </>
  );
}
