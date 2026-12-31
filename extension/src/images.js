// Open images and cut side-by-side book scans into a left and a right page.
import UTIF from "utif2";

const isTiff = (f) => /\.tiff?$/i.test(f.name) || f.type === "image/tiff";
const isHeic = (f) => /\.hei[cf]$/i.test(f.name) || /^image\/hei[cf]/.test(f.type);

export async function frameCount(file) {
  if (!isTiff(file)) return 1;
  try {
    return tiffPages(await file.arrayBuffer()).length || 1;
  } catch {
    return 1; // An unreadable file is reported when it is converted.
  }
}

// Files can also hold thumbnails and entries with no picture.
const tiffPages = (buffer) => UTIF.decode(buffer).filter((d) => d.t256 && !((d.t254?.[0] ?? 0) & 1));

function decodeTiff(buffer, frame) {
  const page = tiffPages(buffer)[frame];
  if (!page) throw new Error("it has no pictures inside.");
  UTIF.decodeImage(buffer, page);
  const rgba = new Uint8ClampedArray(UTIF.toRGBA8(page));
  return new ImageData(rgba, page.width, page.height);
}

let heicWorker, heicJob = 0;
function decodeHeic(buffer) {
  heicWorker ??= new Worker("heic-worker.js");
  const id = ++heicJob;
  return new Promise((resolve, reject) => {
    const done = ({ data }) => {
      if (data.id !== id) return;
      heicWorker.removeEventListener("message", done);
      if (data.error) reject(new Error(data.error));
      else resolve(new ImageData(data.pixels, data.width, data.height));
    };
    heicWorker.addEventListener("message", done);
    heicWorker.postMessage({ id, buffer }, [buffer]);
  });
}

async function decode(file, frame) {
  if (isTiff(file)) return createImageBitmap(decodeTiff(await file.arrayBuffer(), frame));
  if (isHeic(file)) return createImageBitmap(await decodeHeic(await file.arrayBuffer()));
  return createImageBitmap(file); // Applies the camera's rotation tag.
}

/** The image on a white canvas, turned as the user asked and no larger than maxSide. */
export async function load(item, maxSide = 8000) {
  const bitmap = await decode(item.file, item.frame);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
  const sideways = item.rotation % 180 !== 0;
  const canvas = new OffscreenCanvas(sideways ? h : w, sideways ? w : h);
  const c = canvas.getContext("2d", { willReadFrequently: true });
  c.fillStyle = "white";
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.imageSmoothingQuality = "high";
  c.translate(canvas.width / 2, canvas.height / 2);
  c.rotate((item.rotation * Math.PI) / 180);
  c.drawImage(bitmap, -w / 2, -h / 2, w, h);
  bitmap.close();
  return canvas;
}

/** Where to cut this image (0..1), or null when it is one page. */
export function cutOf(item) {
  if (item.layout === "single") return null;
  if (item.layout === "spread") return item.split ?? item.detected ?? 0.5;
  return item.detected ?? null;
}

export function detectSplit(canvas) {
  if (canvas.width < canvas.height * 1.1) return null;
  const scale = Math.min(1, 1200 / canvas.width);
  const w = Math.round(canvas.width * scale), h = Math.round(canvas.height * scale);
  const small = new OffscreenCanvas(w, h);
  const c = small.getContext("2d", { willReadFrequently: true });
  c.imageSmoothingQuality = "high";
  c.drawImage(canvas, 0, 0, w, h);
  const { data } = c.getImageData(0, 0, w, h);
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < grey.length; i++)
    grey[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  return findGap(grey, w, h);
}

/**
 * The x position (0..1) of the gap between two facing pages, or null.
 *
 * Text makes brightness change a lot going down a column of pixels. The gap between two pages
 * doesn't, even when the fold leaves a dark shadow there.
 */
export function findGap(grey, w, h) {
  const top = Math.floor(h * 0.06), bottom = Math.floor(h * 0.94);
  const raw = new Float64Array(w);
  for (let y = top + 1; y < bottom; y++)
    for (let x = 0; x < w; x++)
      if (Math.abs(grey[y * w + x] - grey[(y - 1) * w + x]) > 18) raw[x]++;
  const size = Math.max(3, Math.floor(w / 200)), rows = bottom - top - 1;
  const activity = raw.map((_, x) => {
    let sum = 0;
    for (let k = 0; k < size; k++) sum += raw[x + k - (size >> 1)] ?? 0;
    return sum / size / rows;
  });
  const busy = [...activity].sort((a, b) => a - b)[Math.floor((w - 1) * 0.75)];
  if (busy < 0.01) return null; // Nearly blank.
  const quiet = Math.max(busy * 0.15, 0.004);

  const lo = Math.floor(w * 0.36), hi = Math.floor(w * 0.64), mid = w / 2;
  let gaps = [], start = null;
  for (let x = lo; x <= hi; x++) {
    const inside = x < hi && activity[x] < quiet;
    if (inside && start === null) start = x;
    else if (!inside && start !== null) {
      gaps.push([start, x]);
      start = null;
    }
  }
  gaps = gaps.filter(([a, b]) => b - a >= w * 0.012);
  if (!gaps.length) return null;
  const score = ([a, b]) => Math.max(a - mid, mid - b, 0) - 0.25 * (b - a);
  const [a, b] = gaps.reduce((best, g) => (score(g) < score(best) ? g : best));
  let cut = (a + b) / 2;
  if (a === lo || b === hi) { // Runs into a blank page: stay near the centre, clear of the text.
    const margin = Math.min(w * 0.015, (b - a) / 2);
    cut = Math.min(Math.max(mid, a + margin), b - margin);
  }
  return cut / w;
}

/** The pages of an image in reading order: left, then right. */
export function splitPages(canvas, cut) {
  if (cut === null) return [canvas];
  const x = Math.min(Math.max(Math.round(canvas.width * cut), 1), canvas.width - 1);
  return [[0, x], [x, canvas.width - x]].map(([left, width]) => {
    const page = new OffscreenCanvas(width, canvas.height);
    page.getContext("2d").drawImage(canvas, -left, 0);
    return page;
  });
}

export function resize(canvas, scale) {
  const out = new OffscreenCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
  const c = out.getContext("2d");
  c.imageSmoothingQuality = "high";
  c.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}
