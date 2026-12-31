import { isValidGzipBytes } from "./compression";

export const WORKER_COMPRESS_TIMEOUT_MS = 3_000;

interface WorkerResponseMessage {
  id: number;
  ok: boolean;
  buffer?: ArrayBuffer;
}

interface PendingWorkerRequest {
  resolve: (result: Uint8Array | null) => void;
  timer: number;
}

// Inline Blob Worker using native CompressionStream('gzip') so zero extra
// compression library bytes are duplicated inside the Worker source string.
const WORKER_SCRIPT = [
  "self.onmessage = async function (event) {",
  "  var data = event.data;",
  "  if (!data || typeof data.id !== 'number' || !(data.buffer instanceof ArrayBuffer)) return;",
  "  if (typeof CompressionStream !== 'function') {",
  "    self.postMessage({ id: data.id, ok: false });",
  "    return;",
  "  }",
  "  try {",
  "    var stream = new CompressionStream('gzip');",
  "    var reader = stream.readable.getReader();",
  "    var writer = stream.writable.getWriter();",
  "    var chunks = [];",
  "    var total = 0;",
  "    var reading = (async function () {",
  "      while (true) {",
  "        var part = await reader.read();",
  "        if (part.done) break;",
  "        if (part.value && part.value.byteLength > 0) {",
  "          chunks.push(part.value);",
  "          total += part.value.byteLength;",
  "        }",
  "      }",
  "    })();",
  "    await writer.write(new Uint8Array(data.buffer));",
  "    await writer.close();",
  "    await reading;",
  "    var out = new Uint8Array(total);",
  "    var offset = 0;",
  "    for (var i = 0; i < chunks.length; i += 1) {",
  "      out.set(chunks[i], offset);",
  "      offset += chunks[i].byteLength;",
  "    }",
  "    self.postMessage({ id: data.id, ok: true, buffer: out.buffer }, [out.buffer]);",
  "  } catch (_err) {",
  "    self.postMessage({ id: data.id, ok: false });",
  "  }",
  "};",
].join("\n");

export interface CompressionWorkerClient {
  compress(bytes: Uint8Array): Promise<Uint8Array | null>;
  isAvailable(): boolean;
  dispose(): void;
}

export function createCompressionWorkerClient(
  timeoutMs = WORKER_COMPRESS_TIMEOUT_MS,
): CompressionWorkerClient {
  let worker: Worker | null = null;
  let objectUrl: string | null = null;
  let disabled = false;
  let disposed = false;
  let nextId = 1;
  const pending = new Map<number, PendingWorkerRequest>();

  const settleAll = (value: Uint8Array | null): void => {
    pending.forEach((req) => {
      window.clearTimeout(req.timer);
      req.resolve(value);
    });
    pending.clear();
  };

  const teardownWorker = (): void => {
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // Ignore terminate errors.
      }
      worker = null;
    }
    if (objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors.
      }
      objectUrl = null;
    }
  };

  const canUseWorker = (): boolean => {
    return (
      !disposed &&
      !disabled &&
      typeof Worker === "function" &&
      typeof Blob === "function" &&
      typeof URL === "function" &&
      typeof URL.createObjectURL === "function" &&
      typeof URL.revokeObjectURL === "function"
    );
  };

  const ensureWorker = (): Worker | null => {
    if (worker) return worker;
    if (!canUseWorker()) return null;
    try {
      const blob = new Blob([WORKER_SCRIPT], { type: "application/javascript" });
      objectUrl = URL.createObjectURL(blob);
      const instance = new Worker(objectUrl);
      instance.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        const msg = event.data;
        if (!msg || typeof msg.id !== "number") return;
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        window.clearTimeout(entry.timer);
        if (msg.ok && msg.buffer instanceof ArrayBuffer) {
          const output = new Uint8Array(msg.buffer);
          entry.resolve(isValidGzipBytes(output) ? output : null);
          return;
        }
        entry.resolve(null);
      };
      instance.onerror = () => {
        disabled = true;
        teardownWorker();
        settleAll(null);
      };
      worker = instance;
      return instance;
    } catch {
      // Blocked by CSP (e.g. worker-src) or unsupported environment.
      disabled = true;
      teardownWorker();
      return null;
    }
  };

  return {
    isAvailable: canUseWorker,
    compress: (bytes: Uint8Array): Promise<Uint8Array | null> => {
      if (bytes.byteLength === 0) return Promise.resolve(null);
      const instance = ensureWorker();
      if (!instance) return Promise.resolve(null);

      const id = nextId++;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Promise<Uint8Array | null>((resolve) => {
        const timer = window.setTimeout(() => {
          pending.delete(id);
          resolve(null);
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        try {
          instance.postMessage({ id, buffer: copy.buffer }, [copy.buffer]);
        } catch {
          pending.delete(id);
          window.clearTimeout(timer);
          disabled = true;
          teardownWorker();
          resolve(null);
        }
      });
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      settleAll(null);
      teardownWorker();
    },
  };
}
