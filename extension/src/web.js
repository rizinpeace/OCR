// Take images from the web page the user is on.

/** Runs inside the web page, so it can't use anything outside this function. */
export function scanPage() {
  const found = new Map();
  const absolute = (u) => { try { return new URL(u, document.baseURI).href; } catch { return ""; } };
  const add = (url, thumb, width, height) => {
    if (/^(https?|data:image|blob):/.test(url) && !found.has(url)) found.set(url, { url, thumb: thumb || url, width, height });
  };
  const isPicture = (u) => /\.(jpe?g|png|webp|gif|bmp|tiff?|avif|hei[cf])$/i.test(u.split(/[?#]/)[0]);
  const largest = (srcset) => (srcset || "").split(/,\s+/)
    .map((s) => s.trim().split(/\s+/)).map(([u, size]) => [u, parseFloat(size) || 1])
    .sort((a, b) => b[1] - a[1])[0]?.[0];

  for (const el of document.querySelectorAll("img, canvas, [style*='background']")) {
    if (el instanceof HTMLCanvasElement) {
      if (el.width < 200 || el.height < 200) continue;
      try { add(el.toDataURL("image/png"), "", el.width, el.height); } catch { /* The site locked this canvas. */ }
      continue;
    }
    if (!(el instanceof HTMLImageElement)) {
      const url = getComputedStyle(el).backgroundImage.match(/url\("(.+?)"\)/)?.[1];
      if (url && el.offsetWidth >= 200 && el.offsetHeight >= 200) add(absolute(url), "", el.offsetWidth, el.offsetHeight);
      continue;
    }
    const shown = el.currentSrc || el.src;
    const link = el.closest("a[href]")?.href;
    const lazy = el.dataset.src || el.dataset.original || el.dataset.lazySrc || el.dataset.lazy;
    const big = largest(el.srcset || el.dataset.srcset);
    const loaded = el.naturalWidth > 2;
    if (link && isPicture(link)) add(link, shown, 0, 0); // A thumbnail that links to the full picture.
    else if (lazy && !loaded) add(absolute(lazy), "", 0, 0);
    else if (big && absolute(big) !== shown) add(absolute(big), shown, 0, 0);
    else if (shown) add(shown, shown, el.naturalWidth, el.naturalHeight);
  }
  return [...found.values()];
}

/** Also runs inside the web page, where the site treats the request as its own. */
async function fetchInPage(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

async function usable(blob, url) {
  // Chrome can't open TIFF and HEIC here, but the converter can.
  if (/\.(tiff?|hei[cf])$/i.test(url.split(/[?#]/)[0]) && !blob.type.startsWith("text/")) return blob;
  try {
    (await createImageBitmap(blob)).close();
    return blob;
  } catch {
    return null; // Often an error page sent in place of the image.
  }
}

/** The image as a blob, or null if it can't be read without access to its site. */
export async function fetchImage({ url, frameId }, tabId) {
  if (url.startsWith("data:")) return usable(await (await fetch(url)).blob(), url);
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] }, func: fetchInPage, args: [url],
    });
    const blob = result && await usable(await (await fetch(result)).blob(), url);
    if (blob) return blob;
  } catch { /* The tab was closed or moved to another site. */ }
  return fetchDirectly({ url });
}

export async function fetchDirectly({ url }) {
  if (!/^https?:/.test(url)) return null;
  try {
    const response = await fetch(url, { credentials: "include" });
    return response.ok ? await usable(await response.blob(), url) : null;
  } catch {
    return null;
  }
}

export const siteOf = (url) => `${new URL(url).protocol}//${new URL(url).hostname}/*`;

const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/tiff": "tif",
  "image/bmp": "bmp", "image/avif": "avif", "image/heic": "heic", "image/heif": "heif" };

/** A readable file name for an image from a web page. */
export function nameFor(url, blob, number) {
  let last = "";
  if (/^https?:/.test(url)) {
    try { last = decodeURIComponent(new URL(url).pathname.split("/").pop()); } catch { /* Odd escapes. */ }
  }
  const ending = last.match(/\.(tiff?|hei[cf])$/i)?.[1] ?? TYPES[blob.type] ?? "png";
  const base = last.replace(/\.[a-z0-9]{2,5}$/i, "").slice(0, 60) || "image";
  return `Web ${number} - ${base}.${ending}`;
}
