// Shows the document and opens Chrome's print window, whose PDFs handle every language and keep selectable text.
import { renderBlock } from "./render.js";
import * as store from "./store.js";

const { title, pageSize, blocks } = await store.get("misc", "print");
document.title = title; // Chrome suggests this as the file name.
const page = new CSSStyleSheet();
page.replaceSync(`@page { size: ${pageSize === "Letter" ? "letter" : "A4"}; margin: 25mm;
  @bottom-center { content: counter(page); font: 9pt Cambria, Georgia, serif; } }`);
document.adoptedStyleSheets.push(page);
document.querySelector("main").append(...blocks.map(renderBlock));
document.querySelector("#print").onclick = () => print();
document.body.dataset.ready = "true";
await document.fonts.ready;
setTimeout(() => print(), 200);
