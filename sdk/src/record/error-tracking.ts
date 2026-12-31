import { MAX_ERROR_TEXT_LENGTH, redactErrorText, safePageUrl } from "../masking/privacy";

const MAX_MESSAGE_LENGTH = 1_000;
const MAX_CONSOLE_ARGS = 5;
const DEDUPE_WINDOW_MS = 2_000;
const MAX_DEDUPE_ENTRIES = 50;
const SAFE_TYPE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

function currentSafePageUrl(): string {
  try {
    return typeof window !== "undefined" ? safePageUrl(window.location.href) : "[blocked-url]";
  } catch {
    return "[blocked-url]";
  }
}

function sanitizeFilename(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const sanitized = safePageUrl(value);
  return sanitized === "[blocked-url]" ? null : sanitized;
}

function safeConstructorName(value: unknown): string {
  if (value instanceof Error && typeof value.name === "string" && SAFE_TYPE_NAME.test(value.name)) {
    return value.name;
  }
  if (typeof value === "object" && value !== null) {
    const ctorName = (value as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof ctorName === "string" && SAFE_TYPE_NAME.test(ctorName) && ctorName !== "Object") {
      return ctorName;
    }
    return "Object";
  }
  return typeof value;
}

function summarizeRejectionReason(reason: unknown): {
  name: string;
  message: string;
  stack: string | null;
} {
  if (reason instanceof Error) {
    return {
      name: redactErrorText(reason.name || "Error", 120),
      message: redactErrorText(reason.message || "Unhandled promise rejection", MAX_MESSAGE_LENGTH),
      stack: typeof reason.stack === "string" && reason.stack.trim()
        ? redactErrorText(reason.stack, MAX_ERROR_TEXT_LENGTH)
        : null,
    };
  }
  if (typeof reason === "string") {
    return {
      name: "UnhandledRejection",
      message: redactErrorText(reason || "Unhandled promise rejection", MAX_MESSAGE_LENGTH),
      stack: null,
    };
  }
  if (typeof reason === "number" || typeof reason === "boolean") {
    return {
      name: typeof reason,
      message: redactErrorText(String(reason), MAX_MESSAGE_LENGTH),
      stack: null,
    };
  }
  if (reason === null || reason === undefined) {
    return {
      name: reason === null ? "null" : "undefined",
      message: "Unhandled promise rejection",
      stack: null,
    };
  }
  // Never serialize arbitrary object contents to prevent PII/credential leaks.
  return {
    name: safeConstructorName(reason),
    message: "Unhandled promise rejection (non-error object)",
    stack: null,
  };
}

function summarizeConsoleArgs(args: unknown[]): {
  name: string;
  message: string;
  stack: string | null;
} {
  let name = "ConsoleError";
  let stack: string | null = null;
  const parts: string[] = [];
  const limit = Math.min(args.length, MAX_CONSOLE_ARGS);

  for (let index = 0; index < limit; index += 1) {
    const arg = args[index];
    if (arg instanceof Error) {
      if (name === "ConsoleError") {
        name = redactErrorText(arg.name || "Error", 120);
      }
      if (!stack && typeof arg.stack === "string" && arg.stack.trim()) {
        stack = redactErrorText(arg.stack, MAX_ERROR_TEXT_LENGTH);
      }
      parts.push(redactErrorText(arg.message || arg.name || "Error", 500));
    } else if (typeof arg === "string") {
      parts.push(redactErrorText(arg, 500));
    } else if (typeof arg === "number" || typeof arg === "boolean" || arg === null || arg === undefined) {
      parts.push(String(arg));
    } else if (Array.isArray(arg)) {
      parts.push(`[Array(${arg.length})]`);
    } else if (typeof arg === "function") {
      parts.push("[Function]");
    } else {
      parts.push(`[${safeConstructorName(arg)}]`);
    }
  }

  if (args.length > MAX_CONSOLE_ARGS) {
    parts.push(`[+${args.length - MAX_CONSOLE_ARGS} more args]`);
  }

  return {
    name,
    message: redactErrorText(parts.join(" ") || "console.error", MAX_MESSAGE_LENGTH),
    stack,
  };
}

export function startErrorTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
): () => void {
  let stopped = false;
  let inCapture = false;
  const recentFingerprints = new Map<string, number>();

  const shouldEmit = (fingerprint: string, now: number): boolean => {
    recentFingerprints.forEach((seenAt, key) => {
      if (now - seenAt > DEDUPE_WINDOW_MS) {
        recentFingerprints.delete(key);
      }
    });
    const prev = recentFingerprints.get(fingerprint);
    if (prev !== undefined && now - prev <= DEDUPE_WINDOW_MS) {
      return false;
    }
    if (recentFingerprints.size >= MAX_DEDUPE_ENTRIES) {
      const oldestKey = recentFingerprints.keys().next().value;
      if (typeof oldestKey === "string") recentFingerprints.delete(oldestKey);
    }
    recentFingerprints.set(fingerprint, now);
    return true;
  };

  const emitErrorEvent = (
    eventType: "javascript_error" | "unhandled_rejection" | "console_error",
    details: {
      name: string;
      message: string;
      stack: string | null;
      filename?: string | null;
      line?: number | null;
      column?: number | null;
    },
  ): void => {
    if (stopped || inCapture) return;
    inCapture = true;
    try {
      const now = Date.now();
      const fingerprint = [
        details.name,
        details.message,
        details.filename ?? "",
        details.line ?? "",
        details.column ?? "",
      ].join("|");
      const crossChannelKey = details.stack
        ? `stack|${details.name}|${details.message}`
        : `msg|${details.name}|${details.message}`;
      if (!shouldEmit(fingerprint, now)) return;
      if (
        (details.stack || eventType !== "javascript_error") &&
        !shouldEmit(crossChannelKey, now)
      ) {
        return;
      }

      const payload: Record<string, unknown> = {
        category: eventType,
        name: details.name,
        message: details.message,
        page_url: currentSafePageUrl(),
      };
      if (details.stack) payload.stack = details.stack;
      if (details.filename) payload.filename = details.filename;
      if (details.line !== undefined) payload.line = details.line;
      if (details.column !== undefined) payload.column = details.column;
      emit(eventType, payload, now);
    } catch {
      // Never allow error instrumentation to crash the host application.
    } finally {
      inCapture = false;
    }
  };

  const onErrorEvent = (event: ErrorEvent): void => {
    const err = event.error instanceof Error ? event.error : undefined;
    const rawName = err?.name ?? safeConstructorName(event.error ?? "Error");
    const rawMessage = event.message || err?.message || "Unknown JavaScript error";
    emitErrorEvent("javascript_error", {
      name: redactErrorText(rawName === "string" ? "Error" : rawName, 120),
      message: redactErrorText(rawMessage, MAX_MESSAGE_LENGTH),
      stack: err?.stack ? redactErrorText(err.stack, MAX_ERROR_TEXT_LENGTH) : null,
      filename: sanitizeFilename(event.filename),
      line: typeof event.lineno === "number" && event.lineno > 0 ? event.lineno : null,
      column: typeof event.colno === "number" && event.colno > 0 ? event.colno : null,
    });
  };

  const previousOnError = window.onerror;
  const wrappedOnError: OnErrorEventHandler = function (
    this: WindowEventHandlers,
    message,
    source,
    lineno,
    colno,
    error,
  ) {
    const err = error instanceof Error ? error : undefined;
    const rawName = err?.name ?? "Error";
    const rawMessage =
      typeof message === "string"
        ? message
        : err?.message || "Unknown JavaScript error";
    emitErrorEvent("javascript_error", {
      name: redactErrorText(rawName, 120),
      message: redactErrorText(rawMessage, MAX_MESSAGE_LENGTH),
      stack: err?.stack ? redactErrorText(err.stack, MAX_ERROR_TEXT_LENGTH) : null,
      filename: sanitizeFilename(source),
      line: typeof lineno === "number" && lineno > 0 ? lineno : null,
      column: typeof colno === "number" && colno > 0 ? colno : null,
    });
    if (typeof previousOnError === "function") {
      return previousOnError.call(this, message, source, lineno, colno, error);
    }
    return false;
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const details = summarizeRejectionReason(event.reason);
    emitErrorEvent("unhandled_rejection", {
      ...details,
      filename: null,
      line: null,
      column: null,
    });
  };

  const originalConsoleError = console.error;
  const wrappedConsoleError = function (this: Console, ...args: unknown[]): unknown {
    if (!stopped && !inCapture) {
      try {
        const details = summarizeConsoleArgs(args);
        emitErrorEvent("console_error", {
          ...details,
          filename: null,
          line: null,
          column: null,
        });
      } catch {
        // Never interfere with console.error execution.
      }
    }
    return originalConsoleError.apply(this, args);
  };

  window.onerror = wrappedOnError;
  window.addEventListener("error", onErrorEvent);
  window.addEventListener("unhandledrejection", onUnhandledRejection);
  console.error = wrappedConsoleError as typeof console.error;

  return () => {
    if (stopped) return;
    stopped = true;
    recentFingerprints.clear();
    if (window.onerror === wrappedOnError) {
      window.onerror = previousOnError;
    }
    window.removeEventListener("error", onErrorEvent);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
    if (console.error === wrappedConsoleError) {
      console.error = originalConsoleError;
    }
  };
}
