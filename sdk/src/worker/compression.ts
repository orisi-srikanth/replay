import { gzipSync, strToU8 } from "fflate";

export const GZIP_MIN_BYTES = 512;
const GZIP_MAGIC_BYTE_0 = 0x1f;
const GZIP_MAGIC_BYTE_1 = 0x8b;
const GZIP_MIN_FRAME_BYTES = 18;
const GZIP_DEFAULT_LEVEL = 6;

export type CompressionAlgorithm = "gzip-stream" | "gzip-fflate" | "none";

export interface CompressionResult {
  body: string | Uint8Array;
  byteLength: number;
  compressed: boolean;
  algorithm: CompressionAlgorithm;
}

export interface CompressPayloadOptions {
  minBytes?: number;
  isAlreadyCompressed?: boolean;
  workerCompress?: (bytes: Uint8Array) => Promise<Uint8Array | null>;
  fallbackEncoder?: (bytes: Uint8Array) => Uint8Array | null;
}

export function isValidGzipBytes(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  return (
    bytes instanceof Uint8Array &&
    bytes.byteLength >= GZIP_MIN_FRAME_BYTES &&
    bytes[0] === GZIP_MAGIC_BYTE_0 &&
    bytes[1] === GZIP_MAGIC_BYTE_1
  );
}

function encodeUtf8(value: string): Uint8Array | null {
  try {
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(value);
    }
    return strToU8(value);
  } catch {
    return null;
  }
}

async function readCompressedChunks(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    combined.set(chunks[index], offset);
    offset += chunks[index].byteLength;
  }
  return combined;
}

async function compressWithStream(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function") return null;
  try {
    const compressor = new CompressionStream("gzip");
    const chunksPromise = readCompressedChunks(compressor.readable);
    const writer = compressor.writable.getWriter();
    await writer.write(bytes as unknown as BufferSource);
    await writer.close();
    const output = await chunksPromise;
    return isValidGzipBytes(output) ? output : null;
  } catch {
    return null;
  }
}

function compressWithFflate(bytes: Uint8Array): Uint8Array | null {
  try {
    const output = gzipSync(bytes, { level: GZIP_DEFAULT_LEVEL });
    return isValidGzipBytes(output) ? output : null;
  } catch {
    return null;
  }
}

export async function compressPayload(
  input: string | Uint8Array,
  options: CompressPayloadOptions = {},
): Promise<CompressionResult> {
  const minBytes = options.minBytes ?? GZIP_MIN_BYTES;

  // Prevent double compression of already-compressed binary payloads.
  if (input instanceof Uint8Array) {
    return {
      body: input,
      byteLength: input.byteLength,
      compressed: false,
      algorithm: "none",
    };
  }
  if (options.isAlreadyCompressed) {
    return {
      body: input,
      byteLength: encodeUtf8(input)?.byteLength ?? input.length,
      compressed: false,
      algorithm: "none",
    };
  }
  if (input.length === 0) {
    return {
      body: input,
      byteLength: 0,
      compressed: false,
      algorithm: "none",
    };
  }

  const rawBytes = encodeUtf8(input);
  const rawByteLength = rawBytes ? rawBytes.byteLength : input.length;
  if (!rawBytes || rawByteLength <= minBytes) {
    return {
      body: input,
      byteLength: rawByteLength,
      compressed: false,
      algorithm: "none",
    };
  }

  // Primary (off-main-thread when Worker is available & permitted by CSP)
  if (options.workerCompress) {
    try {
      const workerOutput = await options.workerCompress(rawBytes);
      if (isValidGzipBytes(workerOutput)) {
        if (workerOutput.byteLength < rawByteLength) {
          return {
            body: workerOutput,
            byteLength: workerOutput.byteLength,
            compressed: true,
            algorithm: "gzip-stream",
          };
        }
        return { body: input, byteLength: rawByteLength, compressed: false, algorithm: "none" };
      }
    } catch {
      // Fall through to main-thread CompressionStream / fflate.
    }
  }

  // Secondary: main-thread native CompressionStream('gzip')
  const streamOutput = await compressWithStream(rawBytes);
  if (streamOutput) {
    if (streamOutput.byteLength < rawByteLength) {
      return {
        body: streamOutput,
        byteLength: streamOutput.byteLength,
        compressed: true,
        algorithm: "gzip-stream",
      };
    }
    return {
      body: input,
      byteLength: rawByteLength,
      compressed: false,
      algorithm: "none",
    };
  }

  // Fallback: fflate RFC 1952 gzip compression
  let fallbackOutput: Uint8Array | null = null;
  try {
    const encoder = options.fallbackEncoder ?? compressWithFflate;
    fallbackOutput = encoder(rawBytes);
  } catch {
    fallbackOutput = null;
  }

  if (isValidGzipBytes(fallbackOutput) && fallbackOutput.byteLength < rawByteLength) {
    return {
      body: fallbackOutput,
      byteLength: fallbackOutput.byteLength,
      compressed: true,
      algorithm: "gzip-fflate",
    };
  }

  return {
    body: input,
    byteLength: rawByteLength,
    compressed: false,
    algorithm: "none",
  };
}
