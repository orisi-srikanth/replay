export type DeviceCategory = "Desktop" | "Mobile" | "Tablet" | "Unknown";

export interface SessionMetadata {
  device_category: DeviceCategory;
  browser_name: string;
  browser_version: string;
  os_name: string;
  os_version: string;
}

const UNKNOWN = "Unknown";
const DEVICE_CATEGORIES: DeviceCategory[] = ["Desktop", "Mobile", "Tablet", "Unknown"];

export function isSessionMetadata(value: unknown): value is SessionMetadata {
  if (typeof value !== "object" || value === null) return false;
  const metadata = value as Record<string, unknown>;
  return DEVICE_CATEGORIES.includes(metadata.device_category as DeviceCategory) &&
    typeof metadata.browser_name === "string" &&
    typeof metadata.browser_version === "string" &&
    typeof metadata.os_name === "string" &&
    typeof metadata.os_version === "string";
}

function majorVersion(userAgent: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = userAgent.match(pattern);
    if (match?.[1]) return match[1];
  }
  return UNKNOWN;
}

function browserDetails(userAgent: string): [string, string] {
  const browsers: Array<[string, RegExp[]]> = [
    ["Edge", [/Edg(?:A|iOS)?\/(\d+)/]],
    ["Samsung Internet", [/SamsungBrowser\/(\d+)/]],
    ["Opera", [/(?:OPR|Opera)\/(\d+)/]],
    ["Firefox", [/(?:Firefox|FxiOS)\/(\d+)/]],
    ["Chrome", [/(?:Chrome|CriOS)\/(\d+)/]],
    ["Chromium", [/Chromium\/(\d+)/]],
    ["Safari", [/Version\/(\d+)(?:\.\d+)? .*Safari\//]],
  ];
  for (const [name, patterns] of browsers) {
    const version = majorVersion(userAgent, patterns);
    if (version !== UNKNOWN) return [name, version];
  }
  return [UNKNOWN, UNKNOWN];
}

function operatingSystemDetails(userAgent: string): [string, string] {
  const android = userAgent.match(/Android\s+([0-9.]+)/i);
  if (android) return ["Android", android[1]];

  const ios = userAgent.match(/(?:CPU (?:iPhone )?OS|iPhone OS)\s+([0-9_]+)/i);
  if (ios) return ["iOS", ios[1].replace(/_/g, ".")];

  const chromeOs = userAgent.match(/\bCrOS\s+\S+\s+([0-9.]+)/i);
  if (chromeOs) return ["Chrome OS", chromeOs[1]];

  if (/Windows NT/i.test(userAgent)) return ["Windows", UNKNOWN];
  if (/Macintosh|Mac OS X/i.test(userAgent)) return ["macOS", UNKNOWN];
  if (/Linux/i.test(userAgent)) return ["Linux", UNKNOWN];
  return [UNKNOWN, UNKNOWN];
}

function deviceCategory(
  userAgent: string,
  platform: string,
  maxTouchPoints: number,
  osName: string,
): DeviceCategory {
  if (!userAgent.trim()) return "Unknown";
  if (/\b(?:iPad|Tablet|PlayBook|Silk)\b/i.test(userAgent)) return "Tablet";
  if (/\bAndroid\b/i.test(userAgent) && !/\bMobile\b/i.test(userAgent)) {
    return "Tablet";
  }
  if (platform === "MacIntel" && maxTouchPoints > 1) return "Tablet";
  if (/\b(?:iPhone|iPod|Windows Phone|Mobile)\b/i.test(userAgent)) return "Mobile";
  if (["Windows", "macOS", "Linux", "Chrome OS"].includes(osName)) return "Desktop";
  return "Unknown";
}

export function detectSessionMetadata(
  userAgent?: string,
  platform?: string,
  maxTouchPoints?: number,
): SessionMetadata {
  const currentNavigator = typeof navigator === "undefined" ? undefined : navigator;
  const agent = userAgent ?? currentNavigator?.userAgent ?? "";
  const browser = browserDetails(agent);
  const operatingSystem = operatingSystemDetails(agent);
  return {
    device_category: deviceCategory(
      agent,
      platform ?? currentNavigator?.platform ?? "",
      maxTouchPoints ?? currentNavigator?.maxTouchPoints ?? 0,
      operatingSystem[0],
    ),
    browser_name: browser[0],
    browser_version: browser[1],
    os_name: operatingSystem[0],
    os_version: operatingSystem[1],
  };
}
