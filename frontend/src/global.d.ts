/// <reference types="vite/client" />

declare module "*.css";

interface ImportMetaEnv {
  readonly VITE_API_MODE?: "api" | "mock";
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_REPLAY_API_BASE_URL?: string;
  readonly VITE_SDK_BUNDLE_URL?: string;
}
