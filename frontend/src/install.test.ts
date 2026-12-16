import { describe, expect, it } from "vitest";
import { createInstallSnippet } from "./install";

const options = {
  sdkUrl: "https://cdn.example.test/brightcone.js",
  projectKey: "bc_live_A12345678901234567890123",
  apiBaseUrl: "https://api.example.test/api/v1",
};

describe("SDK installation snippets", () => {
  it("uses the supplied backend-issued key and configured URLs", () => {
    const snippet = createInstallSnippet({ ...options, framework: "html" });

    expect(snippet).toContain(`src="${options.sdkUrl}"`);
    expect(snippet).toContain(`data-project-key="${options.projectKey}"`);
    expect(snippet).toContain(`data-api-base-url="${options.apiBaseUrl}"`);
    expect(snippet).toContain("defer");
  });

  it("provides React/Vite and Next.js installation examples", () => {
    expect(createInstallSnippet({ ...options, framework: "react-vite" })).toContain(
      "Add to index.html",
    );
    expect(createInstallSnippet({ ...options, framework: "nextjs" })).toContain(
      'import Script from "next/script";',
    );
  });
});
