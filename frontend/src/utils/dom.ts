export const SDK_BUNDLE_URL = import.meta.env.VITE_SDK_BUNDLE_URL?.trim() ?? "";

export const root: HTMLDivElement = (() => {
  const element = document.querySelector<HTMLDivElement>("#app");
  if (!element) throw new Error("Application root is missing.");
  return element;
})();

let pendingNotification: string | null = null;

export function setPendingNotification(message: string): void {
  pendingNotification = message;
}

export function showPendingNotification(): void {
  if (!pendingNotification) return;
  const notification = document.createElement("div");
  notification.className = "toast-notification";
  notification.setAttribute("role", "status");
  notification.setAttribute("aria-live", "polite");
  notification.textContent = pendingNotification;
  pendingNotification = null;
  root.appendChild(notification);
  window.setTimeout(() => notification.remove(), 4_000);
}

export function setMessage(
  element: HTMLElement | null,
  message: string,
  state: "error" | "success",
): void {
  if (!element) return;
  element.textContent = message;
  element.classList.add(state);
}

export function updateFormConstraints(container: ParentNode = root): void {
  const password = container.querySelector<HTMLInputElement>("#password");
  const confirmPassword = container.querySelector<HTMLInputElement>("#confirm-password");
  if (password?.form?.dataset.mode === "signup") {
    password.minLength = 12;
    password.placeholder = "At least 12 characters";
    if (confirmPassword) confirmPassword.minLength = 12;
  }
  const websiteName = container.querySelector<HTMLInputElement>("#website-name");
  if (websiteName) websiteName.maxLength = 160;
}
