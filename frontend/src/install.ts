export type InstallFramework = "html" | "react-vite" | "nextjs";

interface InstallSnippetOptions {
  framework: InstallFramework;
  sdkUrl: string;
  projectKey: string;
  apiBaseUrl: string;
}

function escapeJsSingleQuoted(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/</g, "\\x3c")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

function buildLoaderBody(
  sdkUrl: string,
  projectKey: string,
  apiBaseUrl: string,
): string {
  return [
    "(function(w,d,k){",
    "w.replay = w.replay || function(){ (w.replay.q = w.replay.q || []).push(arguments) };",
    "var s = d.createElement('script');",
    "s.async = true;",
    `s.src = '${escapeJsSingleQuoted(sdkUrl)}';`,
    "s.setAttribute('data-project-key', k);",
    `s.setAttribute('data-api-base-url', '${escapeJsSingleQuoted(apiBaseUrl)}');`,
    "d.head.appendChild(s);",
    `})(window, document, '${escapeJsSingleQuoted(projectKey)}');`,
  ].join("\n");
}

export function createInstallSnippet({
  framework,
  sdkUrl,
  projectKey,
  apiBaseUrl,
}: InstallSnippetOptions): string {
  const loaderBody = buildLoaderBody(sdkUrl, projectKey, apiBaseUrl);
  const scriptTag = `<script>\n${loaderBody}\n</script>`;
  if (framework === "html") {
    return scriptTag;
  }
  if (framework === "react-vite") {
    return `<!-- Add to index.html inside <head> -->\n${scriptTag}`;
  }
  return `import Script from "next/script";\n\nexport function BrightconeReplayScript() {\n  return (\n    <Script id="brightcone-replay" strategy="afterInteractive">\n      {\`${loaderBody}\`}\n    </Script>\n  );\n}`;
}
