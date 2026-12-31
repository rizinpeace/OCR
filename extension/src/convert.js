// Turn images into pages of text, remembering pages already read.
import * as gemini from "./gemini.js";
import * as offline from "./offline.js";
import * as store from "./store.js";
import { cutOf, detectSplit, load, resize, splitPages } from "./images.js";

async function cacheKey(file, parts) {
  const head = new TextEncoder().encode(JSON.stringify(parts));
  const body = new Uint8Array(await file.arrayBuffer());
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readPage(canvas, options, screenshot) {
  if (options.engine === "offline") return { ...(await offline.read(canvas, options.language)), note: "" };
  try {
    const scale = Math.min(1, gemini.MAX_SIDE / Math.max(canvas.width, canvas.height));
    const jpeg = await (scale < 1 ? resize(canvas, scale) : canvas).convertToBlob({ type: "image/jpeg", quality: 0.9 });
    return { ...(await gemini.read(jpeg, { ...options, screenshot })), note: "" };
  } catch (e) {
    if (!(e instanceof gemini.Refused)) throw e;
    // Gemini can refuse to repeat published text, so book pages do hit this.
    return { ...(await offline.read(canvas, options.language)),
      note: `${e.message} Read with the offline reader instead, so check the text and formatting.` };
  }
}

/** The pages of one image: one, or left then right. */
export async function convertItem(item, options, fresh) {
  let canvases;
  try {
    const canvas = await load(item);
    if (!item.analysed) {
      item.detected = detectSplit(await load(item, 1600)); // Same size as the preview, so the same cut.
      item.analysed = true;
    }
    canvases = splitPages(canvas, cutOf(item));
  } catch (e) {
    return [{ source: item.name, blocks: [], error: `The image could not be opened: ${e.message}` }];
  }
  const engine = options.engine === "offline"
    ? ["offline", offline.OFFLINE_VERSION, options.language]
    : ["gemini", gemini.PROMPT_VERSION, options.model, Boolean(item.screenshot)];
  const cut = cutOf(item), pages = [];
  for (const [side, canvas] of canvases.entries()) {
    options.signal.throwIfAborted();
    const source = item.name + (canvases.length > 1 ? [" (left)", " (right)"][side] : "");
    try {
      const key = await cacheKey(item.file, [engine, item.frame, item.rotation, cut, side]);
      let page = fresh ? null : await store.get("pages", key);
      if (!page) {
        page = await readPage(canvas, options, item.screenshot);
        await store.put("pages", page, key);
      }
      pages.push({ ...page, source });
    } catch (e) {
      options.signal.throwIfAborted();
      if (e instanceof gemini.FatalError) throw e;
      pages.push({ source, blocks: [], error: e.message || String(e) });
    }
  }
  return pages;
}

/** Convert items, several at a time with Gemini. Finished items stay valid if this throws. */
export async function convertAll(items, options, { onStart, onDone, fresh = false }) {
  const stop = new AbortController();
  const signal = AbortSignal.any([options.signal, stop.signal]);
  const waiting = [...items];
  let fatal;
  const work = async () => {
    while (waiting.length && !signal.aborted) {
      const item = waiting.shift();
      onStart(item);
      try {
        onDone(item, await convertItem(item, { ...options, signal }, fresh));
      } catch (e) {
        onDone(item, null);
        if (!signal.aborted) {
          fatal = e;
          stop.abort();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: options.engine === "gemini" ? 3 : 1 }, work));
  if (fatal) throw fatal;
}
