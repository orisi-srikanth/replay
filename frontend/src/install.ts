export type InstallFramework = "html" | "react-vite" | "nextjs";

interface InstallSnippetOptions {
  framework: InstallFramework;
  sdkUrl: string;
  projectKey: string;
  apiBaseUrl: string;
}

export function createInstallSnippet({
  framework,
  sdkUrl,
  projectKey,
  apiBaseUrl,
}: InstallSnippetOptions): string {
  const scriptTag = `<script src="${sdkUrl}" data-project-key="${projectKey}" data-api-base-url="${apiBaseUrl}" defer></script>`;
  if (framework === "html") {
    return `<!-- Add before </body> -->\n${scriptTag}`;
  }
  if (framework === "react-vite") {
    return `<!-- Add to index.html before </body> -->\n${scriptTag}`;
  }
  return `import Script from "next/script";\n\nexport function BrightconeReplayScript() {\n  return (\n    <Script\n      src="${sdkUrl}"\n      data-project-key="${projectKey}"\n      data-api-base-url="${apiBaseUrl}"\n      strategy="afterInteractive"\n    />\n  );\n}`;
}
