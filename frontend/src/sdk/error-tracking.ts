import { redactErrorText } from "./privacy";

export function startErrorTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
): () => void {
  const onError = (event: ErrorEvent): void => {
    emit("javascript_error", {
      name: redactErrorText(event.error?.name ?? "Error"),
      message: redactErrorText(event.message || "Unknown JavaScript error"),
      line: event.lineno || null,
      column: event.colno || null,
    });
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason;
    const name =
      reason instanceof Error ? reason.name : typeof reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : "Unhandled promise rejection";
    emit("unhandled_rejection", {
      name: redactErrorText(name),
      message: redactErrorText(message),
    });
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
  };
}
