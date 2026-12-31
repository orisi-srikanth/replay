import { mkdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const packageRoot = dirname(fileURLToPath(import.meta.url));
const outputFile = resolve(packageRoot, "dist/replay.js");

await mkdir(dirname(outputFile), { recursive: true });

const result = await build({
  absWorkingDir: packageRoot,
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "browser",
  target: ["es2017"],
  format: "iife",
  outfile: outputFile,
  minify: true,
  sourcemap: process.env.REPLAY_SOURCEMAP === "linked" ? "linked" : "external",
  legalComments: "none",
  define: {
    "process.env.LANG": '""',
    "process.env.NODE_ENV": '"production"',
  },
  nodePaths: [resolve(packageRoot, "node_modules")],
  metafile: true,
});

const output = Object.entries(result.metafile.outputs).find(
  ([path]) => resolve(packageRoot, path) === outputFile,
)?.[1];
const externalImports = output?.imports
  .filter((item) => item.external)
  .map((item) => item.path) ?? [];
if (!output || externalImports.length > 0) {
  throw new Error(
    `The browser SDK bundle contains unresolved external imports: ${externalImports.join(", ") || "output metadata missing"}.`,
  );
}

const { size } = await stat(outputFile);
if (size === 0) throw new Error("The SDK bundle is empty.");

console.log(`Built ${outputFile} (${size.toLocaleString("en-US")} bytes), target es2017.`);
console.log(`Source map: ${outputFile}.map`);
console.log("Bundle has no external runtime imports.");
