// The text of a page as blocks, and joining pages into one document.
export const BLOCK_TYPES = [
  "heading", "paragraph", "bullet", "numbered", "quote", "verse", "table", "caption", "footnote",
];

export function clean(text) {
  return String(text ?? "").toWellFormed().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replace(/\r\n/g, "\n").trim();
}

/** Turn the AI's JSON blocks into clean blocks, tolerating missing fields. */
export function parseBlocks(raw) {
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    let type = BLOCK_TYPES.includes(r.type) ? r.type : "paragraph";
    if (type === "table") {
      const rows = (Array.isArray(r.rows) ? r.rows : []).filter(Array.isArray)
        .map((row) => row.map(clean)).filter((row) => row.some(Boolean));
      if (rows.length) {
        const width = Math.max(...rows.map((row) => row.length));
        out.push({ type, text: "", rows: rows.map((row) => [...row, ...Array(width - row.length).fill("")]) });
        continue;
      }
      type = "paragraph";
    }
    let text = clean(r.text);
    if (!text) continue;
    if (type !== "verse") text = text.replace(/\s*\n\s*/g, " ");
    const level = Math.min(Math.max(Math.trunc(Number(r.level)) || 1, 1), 3);
    out.push({ type, text, level, marker: clean(r.marker) });
  }
  return out;
}

/** Split "**bold** and *italic*" into { text, bold, italic } pieces. */
export function runs(text) {
  const out = [];
  let pos = 0;
  for (const m of text.matchAll(/\*\*(?=\S)(.+?)(?<=\S)\*\*|\*(?=\S)([^*]+?)(?<=\S)\*/gs)) {
    if (m.index > pos) out.push({ text: text.slice(pos, m.index), bold: false, italic: false });
    out.push(m[1] ? { text: m[1], bold: true, italic: false } : { text: m[2], bold: false, italic: true });
    pos = m.index + m[0].length;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), bold: false, italic: false });
  return out;
}

export function joinText(first, second) {
  if (/[\p{L}\p{N}][-\u00ad]$/u.test(first) && /^\p{Ll}/u.test(second)) return first.slice(0, -1) + second;
  return `${first} ${second}`;
}

/** Join pages in order. Without page breaks, a paragraph cut by a page turn is rejoined. */
export function assemble(pages, pageBreaks = false) {
  const out = [];
  let previousOk = false;
  for (const page of pages) {
    const blocks = page.error
      ? [{ type: "paragraph", text: `[This page could not be read: ${page.source}]` }]
      : page.blocks.map((b) => ({ ...b }));
    if (!blocks.length) continue;
    if (pageBreaks) {
      blocks[0].pageBreak = out.length > 0;
    } else if (page.continues && previousOk && blocks[0].type === "paragraph") {
      // Footnotes at the bottom of the previous page sit between the two halves.
      const last = out.findLast((b) => b.type !== "footnote");
      if (last && ["paragraph", "bullet", "numbered", "quote"].includes(last.type))
        last.text = joinText(last.text, blocks.shift().text);
    }
    out.push(...blocks);
    previousOk = !page.error;
  }
  return out;
}
