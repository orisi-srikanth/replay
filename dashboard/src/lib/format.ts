export function cleanMeta(value?: string | null): string {
  if (!value) return "";
  // Strip null bytes (e.g. ClickHouse FixedString(2) "\0\0") and non-printable control chars
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

export function formatDeviceLine(s: {
  device_type?: string | null;
  browser?: string | null;
  os?: string | null;
  country?: string | null;
}): string {
  const device = cleanMeta(s.device_type);
  const prettyDevice = device ? device.charAt(0).toUpperCase() + device.slice(1) : "";
  const parts = [
    prettyDevice,
    cleanMeta(s.browser),
    cleanMeta(s.os),
    cleanMeta(s.country).toUpperCase(),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Unknown device";
}

export function safeMs(value?: number | null): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function fmtTime(ms?: number | null): string {
  const totalSec = Math.floor(safeMs(ms) / 1000);
  if (totalSec >= 3600) {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function fmtDuration(ms?: number | null): string {
  const totalSec = Math.round(safeMs(ms) / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function shortSessionLabel(sessionId: string): string {
  const clean = cleanMeta(sessionId);
  return clean ? `Session #${clean.slice(0, 8)}` : "Session";
}

export function parseUtcMs(iso?: string | null): number {
  if (!iso) return NaN;
  const trimmed = iso.trim();
  if (!trimmed) return NaN;
  // ClickHouse DateTime strings look like "2026-12-30 15:55:08" (UTC without trailing "Z")
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  return Date.parse(normalized);
}

export function formatSessionDate(iso?: string | null): string {
  const ms = parseUtcMs(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const TAG_NAMES: Record<string, string> = {
  button: "Button",
  a: "Link",
  input: "Input field",
  textarea: "Text area",
  select: "Dropdown",
  label: "Label",
  form: "Form",
  img: "Image",
  svg: "Icon",
  video: "Video",
  html: "Page background",
  body: "Page body",
  main: "Main area",
  nav: "Navigation",
  aside: "Sidebar",
  header: "Header",
  footer: "Footer",
  section: "Section",
  article: "Card / Article",
  div: "Container",
  span: "Text element",
  p: "Paragraph",
  li: "List item",
  ul: "List",
  h1: "Heading",
  h2: "Heading",
  h3: "Subheading",
};

export function formatSelectorLabel(raw: string): { label: string; context: string } {
  const trimmed = cleanMeta(raw);
  if (!trimmed) return { label: "Unknown element", context: "" };
  if (/^\(\d+,\s*\d+\)$/.test(trimmed)) return { label: `Area ${trimmed}`, context: "Screen coordinate" };

  const segments = trimmed.split(/\s*>\s*/).filter(Boolean);
  const last = segments[segments.length - 1] ?? trimmed;

  const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(last);
  const tag = (tagMatch?.[1] ?? "element").toLowerCase();
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(last);
  const id = idMatch?.[1];

  const baseName = TAG_NAMES[tag] ?? tag.charAt(0).toUpperCase() + tag.slice(1);
  let label = baseName;

  if (id) {
    const prettyId = id.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    if (tag === "input") label = `${prettyId} input`;
    else if (tag === "button") label = `${prettyId} button`;
    else label = `${baseName} · ${prettyId}`;
  }

  // Derive a short readable parent context (e.g. "Inside form", "In sidebar")
  const parentTags = segments.slice(0, -1).map((seg) => (/^([a-z]+)/i.exec(seg)?.[1] ?? "").toLowerCase());
  let context = "";
  if (parentTags.includes("nav")) context = "In navigation";
  else if (parentTags.includes("aside")) context = "In sidebar";
  else if (parentTags.includes("header")) context = "In header";
  else if (parentTags.includes("footer")) context = "In footer";
  else if (parentTags.includes("form")) context = "Inside form";
  else if (parentTags.includes("main")) context = "Main content";
  else if (tag === "html" || tag === "body") context = "Empty space click";

  return { label, context };
}
