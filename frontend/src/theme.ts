export type Theme = "light" | "dark";

const THEME_STORAGE_KEY = "brightcone.theme";

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document
    .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "dark" ? "#0d1220" : "#f8f9fc");
}

export function initializeTheme(): Theme {
  const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
  const theme: Theme = savedTheme === "dark" ? "dark" : "light";
  applyTheme(theme);
  return theme;
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function toggleTheme(): Theme {
  const nextTheme: Theme = currentTheme() === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
  applyTheme(nextTheme);
  return nextTheme;
}
