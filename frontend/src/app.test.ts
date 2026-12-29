import { beforeAll, describe, expect, it } from "vitest";
import { initializeTheme } from "./theme";

const wait = (milliseconds = 10) =>
  new Promise((resolve) => window.setTimeout(resolve, milliseconds));

async function navigateTo(path: string): Promise<void> {
  window.location.hash = path;
  await wait();
}

function input(selector: string): HTMLInputElement {
  const element = document.querySelector<HTMLInputElement>(selector);
  if (!element) throw new Error(`Missing input: ${selector}`);
  return element;
}

async function submit(selector: string): Promise<void> {
  const form = document.querySelector<HTMLFormElement>(selector);
  if (!form) throw new Error(`Missing form: ${selector}`);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await wait();
}

describe("Brightcone frontend flow", () => {
  beforeAll(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    window.location.hash = "";
    await import("./app");
  });

  it("navigates through signup, signin, project creation, and project overview", async () => {
    expect(document.querySelector(".site-nav .brand img")?.getAttribute("alt")).toBe(
      "brightcone.ai — Clarity. Focus. Impact",
    );
    expect(document.querySelector(".site-nav .brand")?.textContent?.trim()).toBe("|  Replay");
    expect(document.querySelector(".hero h1")?.textContent).toContain(
      "Understand every interaction.",
    );
    expect(document.documentElement.dataset.theme).toBe("light");
    await navigateTo("#/signup");
    expect(document.documentElement.dataset.theme).toBe("light");
    await navigateTo("#/");

    const landingThemeToggle = document.querySelector<HTMLButtonElement>("[data-theme-toggle]");
    if (!landingThemeToggle) throw new Error("Missing landing theme toggle");
    landingThemeToggle.click();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("brightcone.theme")).toBe("dark");
    expect(landingThemeToggle.getAttribute("aria-label")).toBe("Switch to light mode");

    document.querySelector<HTMLAnchorElement>('a[href="#features"]')?.click();
    await wait();
    expect(document.querySelector("#features")).not.toBeNull();

    document.querySelector<HTMLButtonElement>("[data-menu]")?.click();
    expect(document.querySelector("#nav-links")?.classList.contains("nav-open")).toBe(true);

    await navigateTo("#/signup");
    expect(document.documentElement.dataset.theme).toBe("dark");
    input("#full-name").value = "Taylor Morgan";
    input("#email").value = "taylor@example.com";
    input("#password").value = "brightcone-demo";
    input("#confirm-password").value = "different-password";
    document.querySelector<HTMLInputElement>('input[name="terms"]')!.checked = true;
    await submit("#auth-form");
    expect(document.querySelector(".form-message")?.textContent).toContain(
      "passwords do not match",
    );

    input("#confirm-password").value = "brightcone-demo";
    document.querySelector<HTMLButtonElement>('[data-toggle="password"]')?.click();
    expect(input("#password").type).toBe("text");
    await submit("#auth-form");
    await wait();
    expect(window.location.hash).toContain("/signin?created=true");
    expect(document.documentElement.dataset.theme).toBe("dark");

    await navigateTo("#/");
    const lightThemeToggle = document.querySelector<HTMLButtonElement>("[data-theme-toggle]");
    if (!lightThemeToggle) throw new Error("Missing landing theme toggle");
    lightThemeToggle.click();
    await navigateTo("#/signin");
    expect(document.documentElement.dataset.theme).toBe("light");
    input("#email").value = "taylor@example.com";
    input("#password").value = "brightcone-demo";
    await submit("#auth-form");
    await wait();
    expect(document.querySelector(".dashboard-page h1")?.textContent).toContain("Taylor");
    expect(document.querySelector(".muted-metric strong")?.textContent).toBe("—");
    const dashboardText = document.querySelector(".app-shell")?.textContent ?? "";
    expect(dashboardText).not.toMatch(/workspace|api mode|mock data|development preview/i);
    expect(document.querySelector(".workspace-switch")).toBeNull();
    expect(document.querySelector(".environment-pill")).toBeNull();
    expect(document.querySelector(".preview-banner")).toBeNull();

    const dashboardThemeToggle = document.querySelector<HTMLButtonElement>("[data-theme-toggle]");
    if (!dashboardThemeToggle) throw new Error("Missing dashboard theme toggle");
    dashboardThemeToggle.click();
    expect(document.documentElement.dataset.theme).toBe("dark");

    document.querySelector<HTMLButtonElement>("[data-create]")?.click();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
    input("#website-name").value = "Example Store";
    input("#website-url").value = "not-a-url";
    const industry = document.querySelector<HTMLSelectElement>("#website-industry");
    if (!industry) throw new Error("Missing industry selector");
    industry.value = "E-commerce & Retail";
    await submit("#project-form");
    expect(document.querySelector(".project-modal .form-message")?.textContent).toContain(
      "valid website URL",
    );

    input("#website-url").value = "https://example.com";
    await submit("#project-form");
    await wait(500);
    expect(document.querySelector(".project-title h1")?.textContent).toBe("Example Store");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.querySelector(".detail-list")?.textContent).toContain("Not available");
    const projectText = document.querySelector(".app-shell")?.textContent ?? "";
    expect(projectText).not.toMatch(/workspace|api mode|mock data|development preview/i);
    expect(document.querySelector(".sdk-card")?.textContent).toContain("Install the SDK");
    const sdkText = document.querySelector(".sdk-card")?.textContent ?? "";
    expect(sdkText).toMatch(/VITE_SDK_BUNDLE_URL|project key/i);
    expect(document.querySelector("[data-copy-install]")).toBeNull();
    document.documentElement.dataset.theme = "light";
    expect(initializeTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    await navigateTo("#/settings");
    expect(document.querySelector(".coming-panel h2")?.textContent).toContain("Settings");
    await navigateTo("#/docs");
    expect(document.querySelector(".coming-panel h2")?.textContent).toContain("Documentation");

    document.querySelector<HTMLButtonElement>("[data-logout]")?.click();
    await wait();
    expect(document.querySelector("#auth-form")?.dataset.mode).toBe("signin");
  });
});
