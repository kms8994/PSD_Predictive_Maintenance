import { useEffect, useState } from "react";

// 화면 밝기 스위치. 한 번도 안 눌렀으면 기기 설정(다크 모드 여부)을 따르고, 누르면 그 값을 이 브라우저에 기억한다
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => (document.documentElement.dataset.theme || (systemDark.matches ? "dark" : "light")) === "dark";

export default function ThemeSwitch() {
  const [dark, setDark] = useState(isDark);

  useEffect(() => {
    const sync = () => setDark(isDark());
    systemDark.addEventListener("change", sync);
    return () => systemDark.removeEventListener("change", sync);
  }, []);

  const toggle = () => {
    const next = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("psd-theme", next); } catch (e) { /* 저장 못 해도 이번 화면엔 적용 */ }
    setDark(next === "dark");
  };

  return (
    <button className="themebtn" id="theme-btn" type="button" role="switch" aria-checked={dark}
      title={dark ? "누르면 밝은 화면으로" : "누르면 어두운 화면으로"} onClick={toggle}>
      <span className="theme-label">{dark ? "어두운 화면" : "밝은 화면"}</span>
      <span className="sw" aria-hidden="true"><span className="knob" /></span>
    </button>
  );
}
