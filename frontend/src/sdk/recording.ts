import { record, type eventWithTime } from "rrweb";
import { DEFAULT_BLOCKED_SELECTORS } from "./privacy";
import type { ReplaySdkOptions } from "./types";

export function startRecording(
  emit: (event: eventWithTime) => void,
  options: Pick<ReplaySdkOptions, "blockedSelectors">,
  onError: (error: Error) => void,
): () => void {
  const stop = record({
    emit,
    maskAllInputs: true,
    maskTextSelector: "[data-brightcone-mask]",
    blockSelector: [
      ...DEFAULT_BLOCKED_SELECTORS,
      ...(options.blockedSelectors ?? []),
    ].join(","),
    mousemoveWait: 100,
    recordCanvas: false,
    inlineImages: false,
    recordCrossOriginIframes: false,
    errorHandler: (error) => {
      onError(error instanceof Error ? error : new Error("rrweb recording failed."));
    },
  });
  return () => stop?.();
}
