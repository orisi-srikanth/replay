import { describe, expect, it } from "vitest";
import { createInstallSnippet } from "./install";

const options = {
  sdkUrl: "https://cdn.example.test/brightcone.js",
  projectKey: "bc_live_A12345678901234567890123",
  apiBaseUrl: "https://api.example.test/api/v1",
};

describe("SDK installation snippets", () => {
  it("uses the async loader with backend-issued key and configured URLs", () => {
    const snippet = createInstallSnippet({ ...options, framework: "html" });

    expect(snippet).toContain("w.replay = w.replay || function(){ (w.replay.q = w.replay.q || []).push(arguments) };");
    expect(snippet).toContain("s.async = true;");
    expect(snippet).toContain(`s.src = '${options.sdkUrl}';`);
    expect(snippet).toContain("s.setAttribute('data-project-key', k);");
    expect(snippet).toContain(`s.setAttribute('data-api-base-url', '${options.apiBaseUrl}');`);
    expect(snippet).toContain(`})(window, document, '${options.projectKey}');`);
  });

  it("provides React/Vite and Next.js installation examples", () => {
    expect(createInstallSnippet({ ...options, framework: "react-vite" })).toContain(
      "Add to index.html",
    );
    const nextSnippet = createInstallSnippet({ ...options, framework: "nextjs" });
    expect(nextSnippet).toContain('import Script from "next/script";');
    expect(nextSnippet).toContain("s.setAttribute('data-project-key', k);");
  });
});
