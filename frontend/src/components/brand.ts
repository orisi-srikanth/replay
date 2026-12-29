import logoDarkText from "../assets/brightcone-logo.png";
import logoLightText from "../assets/brightcone-logo-light.png";
import { currentTheme } from "../theme";
import { icon } from "./icons";

export function brand(light = false): string {
  return `<a class="brand${light ? " brand-light" : ""}" href="#/" aria-label="Brightcone.ai Replay home"><img class="brand-logo brand-logo-dark" src="${logoDarkText}" alt="brightcone.ai — Clarity. Focus. Impact" /><img class="brand-logo brand-logo-light" src="${logoLightText}" alt="" aria-hidden="true" /><span class="brand-divider">  <span class="brand-divider-line">|</span>  </span><span class="brand-product">Replay</span></a>`;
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
