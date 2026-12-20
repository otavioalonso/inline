// Builds the fixture PDFs in fixtures/src with pdflatex.
//   fixtures/src/demo.tex         -> public/samples/demo.pdf
//   fixtures/src/<arxiv-id>.tex   -> fixtures/arxiv/<arxiv-id>.pdf
//   fixtures/src/test/<name>.tex  -> fixtures/test/<name>.pdf  (for unit tests)
// %%FILLER:n%% markers become n sentences of deterministic filler text.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const srcDir = join(root, "fixtures/src");

const WORDS = (
  "reading context document reference citation page margin column layout " +
  "reader attention method result evaluation model structure scale offset " +
  "inline panel split viewer navigation latency comparison measure baseline " +
  "approach experiment section figure table detail effect variation sample " +
  "interface position distance focus memory cost study participant task " +
  "observe propose consider suggest require improve reduce preserve render"
).split(" ");

let seed = 42;
function rand() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
function sentence() {
  const n = 12 + Math.floor(rand() * 14);
  const words = Array.from({ length: n }, () => WORDS[Math.floor(rand() * WORDS.length)]);
  const s = words.join(" ");
  return s[0].toUpperCase() + s.slice(1) + ".";
}
const filler = (n) => Array.from({ length: n }, sentence).join(" ");

mkdirSync(join(root, "fixtures/arxiv"), { recursive: true });
mkdirSync(join(root, "public/samples"), { recursive: true });
mkdirSync(join(root, "fixtures/test"), { recursive: true });

const sources = [
  ...readdirSync(srcDir).filter((f) => f.endsWith(".tex")),
  ...readdirSync(join(srcDir, "test")).map((f) => `test/${f}`),
];
for (const file of sources.filter((f) => f.endsWith(".tex"))) {
  seed = 42;
  const tex = readFileSync(join(srcDir, file), "utf8").replace(/%%FILLER:(\d+)%%/g, (_, n) => filler(Number(n)));
  const work = mkdtempSync(join(tmpdir(), "inline-fixture-"));
  const name = basename(file, ".tex");
  writeFileSync(join(work, "paper.tex"), tex);
  for (let pass = 0; pass < 2; pass++) {
    try {
      execFileSync("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", "paper.tex"], { cwd: work, stdio: "ignore" });
    } catch (err) {
      throw new Error(`pdflatex failed on ${file}; see ${join(work, "paper.log")}`, { cause: err });
    }
  }
  const out = file.startsWith("test/")
    ? join(root, "fixtures/test", `${name}.pdf`)
    : name === "demo"
      ? join(root, "public/samples/demo.pdf")
      : join(root, "fixtures/arxiv", `${name}.pdf`);
  copyFileSync(join(work, "paper.pdf"), out);
  rmSync(work, { recursive: true, force: true });
  console.log(`built ${out.slice(root.length + 1)}`);
}
