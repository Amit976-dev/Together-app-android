import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync } from "node:zlib";

const root = path.resolve(import.meta.dirname, ".."), dist = path.join(root, "dist"), watch = process.argv.includes("--watch");
const hasHls = existsSync(path.join(root, "node_modules/hls.js"));
if (!hasHls) console.warn("hls.js isn't installed: adaptive streaming will rely on the browser's own HLS support.");

const finish = {
  name: "finish",
  setup(b) {
    b.onResolve({ filter: /^hls\.js$/ }, (a) => (hasHls ? undefined : { path: a.path, namespace: "no-hls" }));
    b.onLoad({ filter: /.*/, namespace: "no-hls" }, () => ({ contents: "export default null" }));
    b.onEnd((r) => {
      if (r.errors.length) return;
      const out = Object.entries(r.metafile.outputs), name = (ext) => "/" + path.relative(dist, path.join(root, out.find(([k, v]) => v.entryPoint === "web/main.tsx" && k.endsWith(ext))[0]));
      const js = name(".js"), css = "/" + path.relative(dist, path.join(root, r.metafile.outputs["dist" + js].cssBundle));
      writeFileSync(path.join(dist, "index.html"), readFileSync(path.join(root, "web/index.html"), "utf8").replace("%JS%", js).replace("%CSS%", css));
      const files = ["/", "/icon.svg", "/icon-192.png", ...Object.keys(r.metafile.outputs).filter((k) => !k.endsWith(".map")).map((k) => "/" + path.relative("dist", k))];
      const version = createHash("sha256").update(files.join() + readFileSync(path.join(dist, "index.html"))).digest("hex").slice(0, 12);
      writeFileSync(path.join(dist, "sw.js"), readFileSync(path.join(root, "web/sw.js"), "utf8").replace("%VERSION%", version).replace("%FILES%", JSON.stringify(files)));
      if (!watch) for (const f of readdirSync(path.join(dist, "assets"))) if (/\.(js|css)$/.test(f)) writeFileSync(path.join(dist, "assets", f + ".br"), brotliCompressSync(readFileSync(path.join(dist, "assets", f))));
      console.log("Built dist/");
    });
  },
};
rmSync(dist, { recursive: true, force: true });
cpSync(path.join(root, "web/public"), dist, { recursive: true });
const ctx = await esbuild.context({
  absWorkingDir: root, entryPoints: ["web/main.tsx"], outdir: "dist/assets", bundle: true, splitting: true, format: "esm", target: ["es2022", "safari16"],
  jsx: "automatic", minify: !watch, sourcemap: watch, metafile: true, entryNames: "[name]-[hash]", chunkNames: "[name]-[hash]", assetNames: "[name]-[hash]",
  loader: { ".woff": "file" }, define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' }, plugins: [finish], logLevel: "warning",
});
if (watch) await ctx.watch(); else { await ctx.rebuild(); await ctx.dispose(); }
