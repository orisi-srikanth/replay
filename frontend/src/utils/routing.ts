function normalizeAuthAlias(path: string): string {
  const [pathname, search] = path.split("?");
  if (pathname === "/login") {
    return search ? `/signin?${search}` : "/signin";
  }
  return path;
}

export function route(): string {
  const hashRoute = location.hash.replace(/^#/, "");
  if (hashRoute) return normalizeAuthAlias(hashRoute);
  if (location.pathname && location.pathname !== "/" && location.pathname !== "/index.html") {
    return normalizeAuthAlias(`${location.pathname}${location.search}`);
  }
  return "/";
}

export function navigate(path: string): void {
  if (location.pathname !== "/" && location.pathname !== "/index.html") {
    window.history.replaceState(null, "", "/");
  }
  location.hash = path;
}

export function authReturnTo(): string {
  const search = route().split("?").slice(1).join("?");
  const destination = new URLSearchParams(search).get("returnTo");
  if (!destination || destination.includes("?") || destination.includes("#")) return "/app";
  if (["/app", "/projects", "/settings", "/docs"].includes(destination)) {
    return destination;
  }
  if (/^\/projects\/[^/]+(?:\/(?:dashboard|recordings|settings|sessions\/[^/]+))?$/.test(destination)) {
    return destination;
  }
  return "/app";
}

export function authSwitchHref(target: "/signin" | "/signup"): string {
  const search = route().split("?").slice(1).join("?");
  const params = new URLSearchParams(search);
  return params.has("returnTo")
    ? `#${target}?returnTo=${encodeURIComponent(authReturnTo())}`
    : `#${target}`;
}
