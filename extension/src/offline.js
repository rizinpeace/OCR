// Basic OCR that runs inside Chrome with no account or internet.
import Tesseract from "tesseract.js";
import { clean, joinText } from "./document.js";
import { resize } from "./images.js";

export const OFFLINE_VERSION = 1;
let worker, workerLanguage, queue = Promise.resolve();

async function getWorker(language) {
  if (worker && workerLanguage === language) return worker;
  await worker?.terminate();
  worker = null;
  worker = await Tesseract.createWorker(language, 1, {
    workerPath: chrome.runtime.getURL("ocr/worker.min.js"),
    corePath: chrome.runtime.getURL("ocr"),
    langPath: chrome.runtime.getURL("ocr"),
    workerBlobURL: false,
    cacheMethod: "none",
  });
  workerLanguage = language;
  return worker;
}

/** One page at a time: the engine is shared. */
export function read(canvas, language) {
  const job = queue.then(async () => {
    const longest = Math.max(canvas.width, canvas.height);
    const image = longest < 1800 ? resize(canvas, 2) : longest > 4500 ? resize(canvas, 4500 / longest) : canvas;
    const blob = await image.convertToBlob({ type: "image/png" });
    const { data } = await (await getWorker(language)).recognize(blob, {}, { blocks: true, text: false });
    return layout(data.blocks ?? []);
  });
  queue = job.catch(() => {});
  return job;
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

/** Turn the engine's blocks, already in reading order, into headings and paragraphs. */
export function layout(ocrBlocks) {
  let lines = ocrBlocks.flatMap((block, b) => block.paragraphs.flatMap((paragraph, p) =>
    paragraph.lines.filter((l) => l.confidence > 20 && clean(l.text)).map((l) => ({
      // Asterisks would read as bold or italic marks.
      text: clean(l.text).replace(/\*/g, "∗"), group: `${b}.${p}`,
      height: l.bbox.y1 - l.bbox.y0, x0: l.bbox.x0, x1: l.bbox.x1,
    }))));
  // A lone number at the very top or bottom is the page number.
  const pageNumber = (l) => /^[\s\-–—.]*\d+[\s\-–—.]*$/.test(l.text);
  if (lines.length > 2 && pageNumber(lines.at(-1))) lines.pop();
  if (lines.length > 2 && pageNumber(lines[0])) lines.shift();
  if (!lines.length) return { blocks: [], continues: false };

  const height = median(lines.map((l) => l.height));
  const blocks = [];
  let previous;
  for (const line of lines) {
    const type = line.height > height * 1.4 && line.text.length < 90 ? "heading" : "paragraph";
    const last = blocks.at(-1);
    if (last && last.type === type && previous.group === line.group) last.text = joinText(last.text, line.text);
    else blocks.push({ type, text: line.text, level: line.height > height * 1.8 ? 1 : 2, marker: "" });
    previous = line;
  }
  return { blocks, continues: blocks[0].type === "paragraph" && /^\p{Ll}/u.test(blocks[0].text) };
}
