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

/**
 * `vite build --mode web`: a service worker (sw.js) so the site installs as
 * an app and starts offline. It precaches this build's own files (the app,
 * pdf.js's worker and wasm, the icons) and keeps any other same-origin file
 * it serves; arXiv, INSPIRE and Firebase are left to the network (PDFs are
 * kept in IndexedDB by the app). The list's hash names the cache, so a new
 * deploy brings a fresh cache and drops the old one.
 */
function serviceWorkerPlugin(): Plugin {
  // Large or rarely needed (CJK fonts, fallbacks for browsers without wasm,
  // KaTeX's older font formats): fetched, then kept, on demand.
  const lazy = /^(pdfjs\/(cmaps|standard_fonts|iccs)\/|fixtures\/|samples\/)|LICENSE|_nowasm_fallback|KaTeX_.*\.(woff|ttf)$/;
  return {
    name: "inline-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const publicFiles: string[] = [];
      const walk = (dir: string, rel = "") => {
        for (const name of readdirSync(dir)) {
          const sub = rel ? `${rel}/${name}` : name;
          if (statSync(join(dir, name)).isDirectory()) walk(join(dir, name), sub);
          else publicFiles.push(sub);
        }
      };
      walk(join(root, "public"));
      const files = ["./", ...Object.keys(bundle), ...publicFiles].filter((f) => !lazy.test(f) && !f.endsWith(".map")).sort();
      let hash = 0;
      for (const ch of files.join("\n")) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) | 0;
      const version = `inline-${(hash >>> 0).toString(36)}`;
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: readFileSync(join(root, "src/sw.template.js"), "utf8")
          .replace("__VERSION__", version)
          .replace("__PRECACHE__", JSON.stringify(files)),
      });
    },
  };
}

/**
 * `vite build --mode extension`: the browser extension in dist-extension/,
 * loadable unpacked. It needs no server (see src/backend/index.ts), and
 * carries the manifest, background script and offline fixtures.
 */
function extensionPlugin(): Plugin {
  return {
    name: "inline-extension",
    generateBundle() {
      for (const name of readdirSync(join(root, "extension"))) {
        this.emitFile({ type: "asset", fileName: name, source: readFileSync(join(root, "extension", name)) });
      }
      for (const name of readdirSync(join(root, "fixtures/arxiv"))) {
        this.emitFile({ type: "asset", fileName: `fixtures/${name}`, source: readFileSync(join(root, "fixtures/arxiv", name)) });
      }
    },
  };
}

// Modes: the default (dev server, with its /api routes), "extension" (the
// browser extension) and "web" (a static site, e.g. Firebase Hosting or
// GitHub Pages: no server, every service called from the page).
export default defineConfig(({ mode }) =>
  mode === "extension"
    ? {
        base: "./",
        plugins: [pdfjsAssetsPlugin(), extensionPlugin()],
        build: { target: "es2022", outDir: "dist-extension", emptyOutDir: true },
      }
    : mode === "web"
      ? {
          base: "./",
          plugins: [pdfjsAssetsPlugin(), serviceWorkerPlugin()],
          build: { target: "es2022", outDir: "dist-web", emptyOutDir: true },
        }
      : {
          plugins: [apiPlugin(), pdfjsAssetsPlugin()],
          build: { target: "es2022" },
        },
);
