// Builds dist/image-to-text (load it unpacked in Chrome) and dist/image-to-text-chrome.zip.
import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const out = "dist/image-to-text";
await rm("dist", { recursive: true, force: true });
await mkdir(`${out}/ocr`, { recursive: true });

const shared = { bundle: true, minify: true, outdir: out, target: "chrome122", legalComments: "eof" };
await build({ ...shared, entryPoints: ["src/app.js", "src/popup.js", "src/print.js"], format: "esm" });
await build({ ...shared, entryPoints: ["src/heic-worker.js"], format: "iife" });
for (const f of ["manifest.json", "app.html", "app.css", "popup.html", "print.html", "icons"])
  await cp(`src/${f}`, `${out}/${f}`, { recursive: true });

// The offline reader. Chrome extensions may not download code, so everything ships inside.
await cp("node_modules/tesseract.js/dist/worker.min.js", `${out}/ocr/worker.min.js`);
for (const kind of ["relaxedsimd-lstm", "simd-lstm", "lstm"])
  await cp(`node_modules/tesseract.js-core/tesseract-core-${kind}.wasm.js`, `${out}/ocr/tesseract-core-${kind}.wasm.js`);
for (const lang of ["eng", "fil"])
  await cp(`node_modules/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`, `${out}/ocr/${lang}.traineddata.gz`);

await mkdir(`${out}/licenses`);
for (const [name, file] of [["docx", "LICENSE"], ["utif2", "LICENSE"], ["tesseract.js", "LICENSE.md"],
  ["tesseract.js-core", "LICENSE"], ["libheif-js", "libheif-wasm/LICENSE"]])
  await cp(`node_modules/${name}/${file}`, `${out}/licenses/${name}.txt`);

execFileSync("zip", ["-qr", "image-to-text-chrome.zip", "image-to-text"], { cwd: "dist" });
console.log("Built dist/image-to-text-chrome.zip");
