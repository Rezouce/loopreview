import { build, context } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";

const watch = process.argv.includes("--watch");
// La version de lr (lr version, User-Agent de la vérification des mises à jour) vient de package.json.
const { version } = JSON.parse(readFileSync("package.json", "utf8"));

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });

const copyStatic = () => {
  copyFileSync("web/index.html", "dist/web/index.html");
  copyFileSync("web/style.css", "dist/web/style.css");
  copyFileSync("assets/icon.svg", "dist/web/icon.svg");
};

const cli = {
  entryPoints: ["src/cli/bin.ts"],
  outfile: "dist/lr.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: { js: "#!/usr/bin/env node" },
  define: { __LR_VERSION__: JSON.stringify(version) },
  logLevel: "info",
};

const web = {
  entryPoints: ["web/main.ts"],
  outfile: "dist/web/app.js",
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  minify: !watch,
  sourcemap: watch,
  logLevel: "info",
  plugins: [{ name: "static", setup: (b) => b.onEnd(copyStatic) }],
};

if (watch) {
  const ctxs = await Promise.all([context(cli), context(web)]);
  await Promise.all(ctxs.map((c) => c.watch()));
} else {
  await Promise.all([build(cli), build(web)]);
}
