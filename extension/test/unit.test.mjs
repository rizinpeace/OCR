import test from "node:test";
import assert from "node:assert/strict";
import { missingNumbers, sortByName } from "../src/ordering.js";
import { assemble, parseBlocks, runs } from "../src/document.js";
import { Refused, parseResponse } from "../src/gemini.js";
import { nameFor } from "../src/web.js";

const para = (text) => ({ type: "paragraph", text });
const page = (source, blocks, extra) => ({ source, blocks, ...extra });

test("the number in the name decides the order", () => {
  assert.deepEqual(sortByName(["page10.jpg", "page9.jpg", "page1.jpg"]), ["page1.jpg", "page9.jpg", "page10.jpg"]);
  assert.deepEqual(sortByName(["scan 3.jpg", "1.png", "Page_02.jpg"]), ["1.png", "Page_02.jpg", "scan 3.jpg"]);
  assert.deepEqual(sortByName(["cover.jpg", "2.jpg", "1.jpg"]), ["1.jpg", "2.jpg", "cover.jpg"]);
  assert.deepEqual(sortByName(["vol2_p1.jpg", "vol1_p10.jpg", "vol1_p2.jpg"]), ["vol1_p2.jpg", "vol1_p10.jpg", "vol2_p1.jpg"]);
});

test("missing numbers", () => {
  assert.deepEqual(missingNumbers(["1.jpg", "2.jpg", "5.jpg"]), [3, 4]);
  assert.deepEqual(missingNumbers(["1.jpg", "9000.jpg"]), []);
});

test("a paragraph cut by a page turn is rejoined", () => {
  const pages = [page("1", [para("It was a beau-"), { type: "footnote", text: "Note.", marker: "1" }]),
    page("2", [para("tiful day."), para("Next.")], { continues: true })];
  assert.deepEqual(assemble(pages).map((b) => b.text), ["It was a beautiful day.", "Note.", "Next."]);
  assert.equal(pages[0].blocks[0].text, "It was a beau-");
});

test("page breaks keep pages apart, and failed pages are marked", () => {
  const pages = [page("1", [para("One")]), page("2", []), page("3", [para("two.")], { continues: true })];
  assert.deepEqual(assemble(pages, true).map((b) => [b.text, b.pageBreak]), [["One", false], ["two.", true]]);
  assert.deepEqual(assemble([page("1", [para("a")]), page("2.jpg", [], { error: "x" }), page("3", [para("b")], { continues: true })])
    .map((b) => b.text), ["a", "[This page could not be read: 2.jpg]", "b"]);
});

test("odd AI replies are tolerated", () => {
  const blocks = parseBlocks([{ type: "weird", text: "a\nb\x00" }, "junk", { type: "heading", text: "H", level: 9 },
    { type: "table", text: "", rows: [["a"], ["b", "c"]] }, { type: "paragraph" }]);
  assert.deepEqual(blocks.map((b) => [b.type, b.text]), [["paragraph", "a b"], ["heading", "H"], ["table", ""]]);
  assert.equal(blocks[1].level, 3);
  assert.deepEqual(blocks[2].rows, [["a", ""], ["b", "c"]]);
  assert.throws(() => parseResponse({ candidates: [{ finishReason: "RECITATION" }] }), Refused);
  assert.throws(() => parseResponse({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }), /unreadable/);
});

test("bold and italic marks", () => {
  assert.deepEqual(runs("a **b** *c* 2 * 3 * 4").map((r) => [r.text, r.bold, r.italic]),
    [["a ", false, false], ["b", true, false], [" ", false, false], ["c", false, true], [" 2 * 3 * 4", false, false]]);
});

test("names for web images", () => {
  const png = new Blob([], { type: "image/png" });
  assert.equal(nameFor("https://a.b/scans/page%2007.php?x=1", png, 3), "Web 3 - page 07.png");
  assert.equal(nameFor("data:image/png;base64,AA", png, 1), "Web 1 - image.png");
});
