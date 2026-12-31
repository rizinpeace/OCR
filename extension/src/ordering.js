// Put images in page order using the number in the file name.
const EXTENSIONS = /\.(jpe?g|png|tiff?|bmp|webp|gif|avif|hei[cf])$/i;
const stem = (name) => name.replace(/\.[^.]*$/, "");

export const isImageName = (name) => EXTENSIONS.test(name) && !name.startsWith(".");
export const numbersIn = (name) => (stem(name).match(/[0-9]+/g) || []).map(Number);

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** "page 10" comes after "page 9". */
function natural(a, b) {
  const [x, y] = [a, b].map((n) => stem(n).toLowerCase().split(/([0-9]+)/));
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = i % 2 ? Number(x[i]) - Number(y[i]) : compare(x[i], y[i]);
    if (c) return c;
  }
  return x.length - y.length || compare(a.toLowerCase(), b.toLowerCase());
}

/**
 * When every name has at most one number, that number alone decides the order, and names with no
 * number go last. Names with several numbers (dates, volume + page) are compared part by part.
 */
export function sortByName(entries, nameOf = (e) => e) {
  const single = entries.every((e) => numbersIn(nameOf(e)).length <= 1);
  return [...entries].sort((p, q) => {
    const [a, b] = [nameOf(p), nameOf(q)];
    if (single) {
      const [x, y] = [numbersIn(a), numbersIn(b)];
      if (x.length !== y.length) return y.length - x.length;
      if (x.length && x[0] !== y[0]) return x[0] - y[0];
    }
    return natural(a, b);
  });
}

/** Numbers skipped in the sequence, when each file has exactly one number. */
export function missingNumbers(names) {
  const nums = names.map(numbersIn);
  if (nums.length < 2 || nums.some((n) => n.length !== 1)) return [];
  const present = new Set(nums.map((n) => n[0]));
  const sorted = [...present].sort((a, b) => a - b);
  const [low, high] = [sorted[0], sorted.at(-1)];
  if (high - low > 3 * present.size) return []; // Not a page sequence.
  const out = [];
  for (let n = low; n < high; n++) if (!present.has(n)) out.push(n);
  return out;
}
