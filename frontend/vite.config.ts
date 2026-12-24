import { defineConfig, loadEnv } from "vite";

function localProxyTarget(apiBaseUrl?: string): string | undefined {
  const value = apiBaseUrl?.trim() || "http://127.0.0.1:8000/api/v1";
  try {
    const url = new URL(value);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return url.origin;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = localProxyTarget(env.VITE_API_BASE_URL);
  return {
    server: target
      ? {
          proxy: {
            "/api": {
              target,
              changeOrigin: false,
            },
          },
        }
      : undefined,
  };
});
