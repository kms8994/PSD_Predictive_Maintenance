// 마우스를 올리면 뜨는 작은 상자: data-tip = {t: 제목, r: [[이름, 값]]}(ui.jsx tip()). 화면(#app) 어디서든 한 개를 같이 쓴다.
// 마우스로 누르면 그 점에 포커스가 남아 상자가 다시 뜨고, 스크롤해도 상자는 화면에 고정돼 엉뚱한 줄 위에 남았다 —
// 키보드 포커스일 때만 띄우고, 스크롤·화면 이동·Esc엔 닫는다.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export default function Tip() {
  const [tip, setTip] = useState(null);  // { d, x, y }
  const el = useRef(null);
  useEffect(() => {
    const app = document.getElementById("app");
    if (!app) return;
    const find = t => t && t.closest && t.closest("[data-tip]");
    const show = (target, x, y) => { try { setTip({ d: JSON.parse(target.dataset.tip), x, y }); } catch (e) { setTip(null); } };
    const hide = () => setTip(null);
    const move = e => { const t = find(e.target); if (!t) return hide(); show(t, e.clientX, e.clientY); };
    const out = e => { if (!find(e.relatedTarget)) hide(); };
    const focus = e => { const t = find(e.target); if (!t || !t.matches(":focus-visible")) return; const r = t.getBoundingClientRect(); show(t, r.left + r.width / 2, r.top); };
    const esc = e => { if (e.key === "Escape") hide(); };
    app.addEventListener("pointermove", move);
    app.addEventListener("pointerleave", hide);
    app.addEventListener("pointerout", out);
    app.addEventListener("focusin", focus);
    app.addEventListener("focusout", hide);
    window.addEventListener("scroll", hide, { capture: true, passive: true });
    window.addEventListener("keydown", esc);
    return () => {
      app.removeEventListener("pointermove", move);
      app.removeEventListener("pointerleave", hide);
      app.removeEventListener("pointerout", out);
      app.removeEventListener("focusin", focus);
      app.removeEventListener("focusout", hide);
      window.removeEventListener("scroll", hide, { capture: true });
      window.removeEventListener("keydown", esc);
    };
  }, []);
  // 상자 크기를 안 다음 자리 잡기: 마우스 오른쪽 위, 화면 밖으로 나가지 않게
  useLayoutEffect(() => {
    if (!tip || !el.current) return;
    const w = el.current.offsetWidth, h = el.current.offsetHeight;
    el.current.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, tip.x + 14)) + "px";
    el.current.style.top = Math.max(8, tip.y - h - 12) + "px";
  }, [tip]);
  return (
    <div className="tip" ref={el} hidden={!tip}>
      {tip && <><b>{tip.d.t}</b>{tip.d.r.map(([k, v], i) => <div key={i}><strong>{v}</strong><span> {k}</span></div>)}</>}
    </div>
  );
}
