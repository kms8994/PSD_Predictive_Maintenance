// 화면 이동(해시 주소): 뒤로/앞으로 버튼이 각 화면 사이를 오가고, 주소를 저장해 두면 같은 화면이 다시 열린다.
// view = { name, ...화면마다의 값 }, nonce = 데이터를 다시 받을 때마다 하나씩 늘어난다(화면은 nonce가 바뀌면 다시 받는다).
// go()는 새 주소를 쌓고 다시 받는다. replaceView()·pushView()는 이미 받은 데이터로 보이는 것만 바꾼다(거르기·문 고르기 등).
import { useSyncExternalStore } from "react";
import { api, catalog, STATE } from "./shared.js";

export const AN_KEYS = ["group", "code", "months", "season"];  // 날씨·고장 거르기(요일·공휴일은 2026-11-30에 뺌)

export function encodeView(v) {
  const q = new URLSearchParams();
  let path;
  switch (v.name) {
    case "station":
      path = `/station/${v.st}`;
      if (v.side) q.set("side", v.side);
      if (v.door != null) q.set("door", v.door);
      if (v.plist) q.set("list", v.plist);  // 부품별 상태 표에서 펼쳐 둘 "문 목록"(부품 코드)
      break;
    case "part":
      path = `/part/${v.partId}`;
      break;
    case "plan":
      path = "/plan";
      if (v.tscope && v.tscope !== "전체") q.set("t", v.tscope);
      if (v.trow === "station") q.set("r", "station");
      if (v.bmode && v.bmode !== "year") q.set("m", v.bmode);
      if (v.byear) q.set("y", v.byear);
      break;
    case "route":
      path = "/route";
      if (v.grid) q.set("v", "grid");
      break;
    case "records":
      path = "/records";
      if (v.rst) q.set("st", v.rst);
      if (v.rpart) q.set("part", v.rpart);
      if (v.rfrom) q.set("from", v.rfrom);
      if (v.rto) q.set("to", v.rto);
      if (v.rreason) q.set("reason", v.rreason);
      if (v.raction) q.set("action", v.raction);
      if (v.rpage > 1) q.set("page", v.rpage);
      break;
    case "analysis":
      path = "/analysis";
      for (const k of AN_KEYS) if (v[k]) q.set(k, v[k]);
      if (v.ast) q.set("st", v.ast);
      if (v.wx) q.set("wx", v.wx);
      break;
    case "model":
      path = "/ai";
      if (v.ast) q.set("st", v.ast);
      if (v.apart) q.set("part", v.apart);
      break;
    case "work":
      path = "/work";
      if (v.h) q.set("h", v.h);
      if (v.fst) q.set("st", v.fst);
      if (v.fpart) q.set("part", v.fpart);
      break;
    default:
      path = "/home";
      if (v.hv) q.set("v", v.hv);
      if (v.hs) q.set("s", v.hs);
      if (v.hst) q.set("st", v.hst);
      if (v.hpart) q.set("part", v.hpart);
  }
  if (v.open) q.set("open", v.open);
  const qs = q.toString();
  return "#" + path + (qs ? "?" + qs : "");
}

function decodeBase() {
  const h = location.hash.slice(1) || "/home";
  const [path, qs] = h.split("?");
  const q = new URLSearchParams(qs || "");
  const parts = path.split("/").filter(Boolean);  // 없앤 화면(주기 근거 #/lab/…, #/sample)의 예전 주소는 첫 화면으로 간다
  switch (parts[0]) {
    case "home": {
      const v = { name: "home" };
      if (q.get("v") === "list") v.hv = "list";
      if (STATE[q.get("s")]) v.hs = q.get("s");
      if (q.get("st")) v.hst = Number(q.get("st"));
      if (q.get("part")) v.hpart = q.get("part");
      return v;
    }
    case "work": {
      const v = { name: "work" };
      if (q.get("h")) v.h = Number(q.get("h"));
      if (q.get("st")) v.fst = Number(q.get("st"));
      if (q.get("part")) v.fpart = q.get("part");
      return v;
    }
    case "route":
      return q.get("v") === "grid" ? { name: "route", grid: true } : { name: "route" };
    case "records": {
      const v = { name: "records" };
      if (q.get("st")) v.rst = Number(q.get("st"));
      if (q.get("part")) v.rpart = q.get("part");
      if (/^\d{4}-\d{2}-\d{2}$/.test(q.get("from") || "")) v.rfrom = q.get("from");
      if (/^\d{4}-\d{2}-\d{2}$/.test(q.get("to") || "")) v.rto = q.get("to");
      if (catalog.reasons[q.get("reason")]) v.rreason = q.get("reason");
      if (catalog.actions[q.get("action")]) v.raction = q.get("action");
      if (q.get("page")) v.rpage = Number(q.get("page"));
      return v;
    }
    case "analysis": {
      const v = { name: "analysis" };
      for (const k of AN_KEYS) if (q.get(k)) v[k] = q.get(k);
      if (q.get("st")) v.ast = Number(q.get("st"));
      if (q.get("wx")) v.wx = q.get("wx");
      return v;
    }
    case "ai":
    case "model": {  // 예전 주소(#/model)도 그대로 열리게
      const v = { name: "model" };
      if (q.get("st")) v.ast = Number(q.get("st"));
      if (q.get("part")) v.apart = q.get("part");
      return v;
    }
    case "station": {
      const st = Number(parts[1]);
      if (!st) break;
      const v = { name: "station", st };
      if (q.get("side")) v.side = q.get("side");
      if (q.get("door")) v.door = Number(q.get("door"));
      if (q.get("list")) v.plist = q.get("list");
      return v;
    }
    case "part": {
      const partId = Number(parts[1]);
      if (!partId) break;
      return { name: "part", partId };
    }
    case "plan":
    case "volume":  // 예전 주소(#/volume = 분기별 표, span=12m·3y·5y·budget)도 여기로
      return { name: "plan", tscope: q.get("t") || q.get("scope") || undefined, trow: q.get("r") || undefined, bmode: q.get("m") || undefined, byear: Number(q.get("y")) || undefined };
  }
  return { name: "home" };
}
function decodeHash() {
  const v = decodeBase();
  const open = Number(new URLSearchParams(location.hash.split("?")[1] || "").get("open"));
  if (open && v.name !== "part") v.open = open;
  return v;
}
const baseKey = v => encodeView({ ...v, open: undefined });

// ---------- 지금 화면(구독) ----------
let state = { view: { name: "home" }, nonce: 0, ready: false };
const subs = new Set();
function setState(view, refetch) {
  state = { view, nonce: state.nonce + (refetch ? 1 : 0), ready: true };
  subs.forEach(f => f());
}
export const useRoute = () => useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f); }, () => state);
export const currentView = () => state.view;

// 예전 주소(#/part/id)로 바로 들어오면 그 부품의 역 상세를 뒤에 깔고 패널로 연다
async function resolve(v) {
  if (v.name !== "part") return v;
  try {
    const pp = await api(`/api/parts/${v.partId}`);
    const nv = { name: "station", st: pp.part.station_id, ...(pp.part.door_id ? { door: pp.part.door_id } : {}), open: v.partId };
    history.replaceState(null, "", encodeView(nv));
    return nv;
  } catch (e) { return { name: "home" }; }
}

let drawerPushed = false;  // 부품 패널을 열며 주소를 하나 쌓았으면 닫을 때 뒤로 가기로 닫는다

export function go(v) {
  if (v.name === "part") { openPart(v.partId); return; }
  drawerPushed = false;
  setState(v, true);
  const h = encodeView(v);
  if (location.hash !== h) history.pushState(null, "", h);
  if (!v.keep) window.scrollTo(0, 0);
}
// 이미 받은 데이터로 보이는 것만 바꾸고 주소는 고쳐 쓴다(거르기 등 — 상세에 갔다가 뒤로 오면 그대로 보이게)
export function replaceView(v) {
  setState(v, false);
  history.replaceState(null, "", encodeView(v));
}
// 이미 받은 데이터로 보이는 것만 바꾸되 주소는 쌓는다(뒤로 가기로 돌아올 수 있게 — 승강장 문 고르기)
export function pushView(v) {
  setState(v, false);
  const h = encodeView(v);
  if (location.hash !== h) history.pushState(null, "", h);
}
export function openPart(id) {
  const v = { ...state.view, open: id };
  const h = encodeView(v);
  if (location.hash !== h) { drawerPushed = true; history.pushState(null, "", h); }
  setState(v, false);
}
export function closePart() {
  if (!state.view.open) return;  // Esc·닫기가 겹쳐 두 번 불려도 한 번만(두 번째가 주소를 덮어 앞으로 가기가 깨졌다)
  if (drawerPushed) { drawerPushed = false; setState({ ...state.view, open: undefined }, false); history.back(); return; }
  replaceView({ ...state.view, open: undefined });
}

async function onHistory() {
  const nv = decodeHash();
  if (encodeView(nv) === encodeView(state.view)) return;
  drawerPushed = false;
  // 부품 패널만 열고 닫은 것이면(뒤로 가기 등) 뒤 화면은 다시 받지 않는다
  if (nv.name !== "part" && baseKey(nv) === baseKey(state.view)) { setState(nv, false); return; }
  // 같은 역 안에서 뒤로/앞으로(문·방향을 바꿨던 것)는 스크롤을 그대로 둔다
  if (nv.name === "station" && state.view.name === "station" && nv.st === state.view.st) nv.keep = true;
  const v = await resolve(nv);
  setState(v, true);
  if (!nv.keep) window.scrollTo(0, 0);
}

let started = false;
export async function startRouter() {
  if (started) return;
  started = true;
  const v = decodeHash();
  if (!location.hash) history.replaceState(null, "", encodeView(v));
  setState(await resolve(v), true);
  window.addEventListener("popstate", onHistory);
  window.addEventListener("hashchange", onHistory);  // 주소창에 직접 고쳐 넣은 경우
}
