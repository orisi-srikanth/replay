export function getInstallEnv(): { sdkUrl: string; ingestBaseUrl: string; missing: string[] } {
  const sdkUrl = (process.env.NEXT_PUBLIC_SDK_URL ?? "").trim();
  const ingestBaseUrl = (process.env.NEXT_PUBLIC_INGEST_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const missing: string[] = [];
  if (!sdkUrl) missing.push("NEXT_PUBLIC_SDK_URL");
  if (!ingestBaseUrl) missing.push("NEXT_PUBLIC_INGEST_BASE_URL");
  return { sdkUrl, ingestBaseUrl, missing };
}

export function buildInstallSnippet(projectKey: string): string {
  const { sdkUrl, ingestBaseUrl } = getInstallEnv();

  return `<script>
(function(w,d,k){
  w.replay = w.replay || function(){ (w.replay.q = w.replay.q || []).push(arguments) };
  var s = d.createElement('script');
  s.async = true;
  s.src = '${sdkUrl}';
  s.setAttribute('data-project-key', k);
  s.setAttribute('data-api-base-url', '${ingestBaseUrl}');
  d.head.appendChild(s);
})(window, document, '${projectKey}');
</script>`;
}
