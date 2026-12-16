export function startCursorTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
): () => void {
  let lastCapturedAt = 0;
  const onMouseMove = (event: MouseEvent): void => {
    const now = Date.now();
    if (now - lastCapturedAt < 100) return;
    lastCapturedAt = now;
    emit("cursor_move", { x: event.clientX, y: event.clientY }, now);
  };
  document.addEventListener("mousemove", onMouseMove, { passive: true });
  return () => document.removeEventListener("mousemove", onMouseMove);
}
