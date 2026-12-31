// Chrome can't open iPhone HEIC photos itself. This runs off the main thread so the page stays responsive.
import libheif from "libheif-js/libheif-wasm/libheif-bundle.mjs";

let ready;
onmessage = async ({ data: { id, buffer } }) => {
  try {
    const heif = await (ready ??= Promise.resolve(libheif()));
    const image = new heif.HeifDecoder().decode(new Uint8Array(buffer))[0];
    if (!image) throw new Error("it is not a valid HEIC photo.");
    const width = image.get_width(), height = image.get_height();
    const pixels = new Uint8ClampedArray(width * height * 4);
    await new Promise((resolve, reject) => image.display({ data: pixels, width, height },
      (shown) => (shown ? resolve() : reject(new Error("the HEIC photo could not be decoded.")))));
    postMessage({ id, pixels, width, height }, [pixels.buffer]);
  } catch (e) {
    postMessage({ id, error: e.message || String(e) });
  }
};
