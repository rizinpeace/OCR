// Show blocks of text on a page. Text is only ever added as text, never as HTML.
import { runs } from "./document.js";

function inline(parent, text) {
  for (const r of runs(text)) {
    if (!r.bold && !r.italic) parent.append(r.text);
    else parent.appendChild(document.createElement(r.bold ? "strong" : "em")).textContent = r.text;
  }
}

export function renderBlock(b) {
  const el = document.createElement(b.type === "heading" ? `h${b.level}` : b.type === "table" ? "table" : "p");
  if (b.pageBreak) el.classList.add("page-break");
  if (b.type === "table") {
    for (const row of b.rows) {
      const tr = el.insertRow();
      for (const cell of row) inline(tr.insertCell(), cell);
    }
    return el;
  }
  if (b.type === "bullet" || b.type === "numbered") {
    el.classList.add("item");
    const marker = el.appendChild(document.createElement("span"));
    marker.className = "marker";
    marker.textContent = `${b.type === "bullet" ? "•" : b.marker} `;
  } else if (["quote", "caption", "footnote"].includes(b.type)) el.classList.add(b.type);
  if (b.type === "footnote" && b.marker) {
    el.appendChild(document.createElement("sup")).textContent = b.marker;
    el.append(" ");
  }
  inline(el, b.text);
  return el;
}
