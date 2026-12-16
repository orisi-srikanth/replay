import { currentTheme } from "../theme";
import { icon } from "./icons";

export function brand(light = false): string {
  return `<a class="brand${light ? " brand-light" : ""}" href="#/" aria-label="Brightcone.ai Replay home"><span class="brand-mark"><span></span><span></span><span></span></span><span><span class="brand-name">brightcone<span class="brand-dot">.</span>ai</span><span class="brand-divider">  <span class="brand-divider-line">|</span>  </span><span class="brand-product">Replay</span></span></a>`;
}

export function themeToggle(): string {
  const isDark = currentTheme() === "dark";
  const targetTheme = isDark ? "light" : "dark";
  return `<button class="icon-button theme-toggle" type="button" data-theme-toggle aria-label="Switch to ${targetTheme} mode" title="Switch to ${targetTheme} mode" aria-pressed="${isDark}">${icon(isDark ? "sun" : "moon")}</button>`;
}

export function updateThemeButton(button: HTMLButtonElement, theme: "light" | "dark"): void {
  const isDark = theme === "dark";
  const targetTheme = isDark ? "light" : "dark";
  button.innerHTML = icon(isDark ? "sun" : "moon");
  button.setAttribute("aria-label", `Switch to ${targetTheme} mode`);
  button.setAttribute("title", `Switch to ${targetTheme} mode`);
  button.setAttribute("aria-pressed", String(isDark));
}
