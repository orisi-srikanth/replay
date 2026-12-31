"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "./icons";

export function Brand({ light = false }: { light?: boolean }) {
  return (
    <Link className={`brand${light ? " brand-light" : ""}`} href="/" aria-label="Brightcone.ai Replay home">
      <img className="brand-logo brand-logo-dark" src="/brightcone-logo.png" alt="brightcone.ai — Clarity. Focus. Impact" />
      <img className="brand-logo brand-logo-light" src="/brightcone-logo-light.png" alt="" aria-hidden="true" />
      <span className="brand-divider">{"  "}<span className="brand-divider-line">|</span>{"  "}</span>
      <span className="brand-product">Replay</span>
    </Link>
  );
}

export function ThemeToggle() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem("replay.theme");
    const isDark = saved === "dark";
    setDark(isDark);
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  }, []);

  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.setAttribute("data-theme", next ? "dark" : "light");
    window.localStorage.setItem("replay.theme", next ? "dark" : "light");
  };

  return (
    <button
      className="icon-button theme-toggle"
      type="button"
      onClick={toggle}
      aria-label={`Switch to ${dark ? "light" : "dark"} mode`}
      title={`Switch to ${dark ? "light" : "dark"} mode`}
      aria-pressed={dark}
    >
      <Icon name={dark ? "sun" : "moon"} />
    </button>
  );
}
