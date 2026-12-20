import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { createApi } from "./server/api";

const root = import.meta.dirname;
const pdfjsDir = join(root, "node_modules/pdfjs-dist");
const PDFJS_ASSETS = ["cmaps", "standard_fonts", "wasm", "iccs"];

/** Serves /api/* (see server/api.ts) in `vite` and `vite preview`. */
function apiPlugin(): Plugin {
  return {
    name: "inline-api",
    configureServer(server) {
      server.middlewares.use(createApi(root));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createApi(root));
    },
  };
}

/** Makes pdf.js's font, cmap, wasm and ICC data available under /pdfjs/. */
function pdfjsAssetsPlugin(): Plugin {
  return {
    name: "inline-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
        if (!PDFJS_ASSETS.includes(rel.split("/")[0]) || rel.includes("..")) return next();
        try {
          res.end(readFileSync(join(pdfjsDir, rel)));
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      const walk = (rel: string) => {
        for (const name of readdirSync(join(pdfjsDir, rel))) {
          const sub = `${rel}/${name}`;
          if (statSync(join(pdfjsDir, sub)).isDirectory()) walk(sub);
          else this.emitFile({ type: "asset", fileName: `pdfjs/${sub}`, source: readFileSync(join(pdfjsDir, sub)) });
        }
      };
      PDFJS_ASSETS.forEach(walk);
    },
  };
}

export default defineConfig({
  plugins: [apiPlugin(), pdfjsAssetsPlugin()],
  build: { target: "es2022" },
});
