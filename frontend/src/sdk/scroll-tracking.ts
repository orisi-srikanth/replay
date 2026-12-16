export function startScrollTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
): () => void {
  let timer: number | undefined;
  let maxDepth = 0;
  const capture = (): void => {
    timer = undefined;
    const documentHeight = Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight ?? 0,
    );
    const viewportHeight = window.innerHeight;
    const scrollY = window.scrollY;
    const depth = documentHeight <= viewportHeight
      ? 100
      : Math.min(100, Math.round(((scrollY + viewportHeight) / documentHeight) * 100));
    const increased = depth > maxDepth;
    maxDepth = Math.max(maxDepth, depth);
    emit("scroll", {
      x: window.scrollX,
      y: scrollY,
      depth_percent: depth,
      max_depth_percent: maxDepth,
      document_height: documentHeight,
      viewport_height: viewportHeight,
      new_depth: increased,
    });
  };
  const onScroll = (): void => {
    if (timer !== undefined) return;
    timer = window.setTimeout(capture, 250);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
