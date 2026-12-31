import {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, Packer, PageNumber, Paragraph, Table, TableCell,
  TableRow, TabStopType, TextRun, WidthType, convertMillimetersToTwip,
} from "docx";
import { runs } from "./document.js";

const PAGE_SIZES = { A4: [210, 297], Letter: [215.9, 279.4] };
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
const MARGIN = 1440, CM = 567;

const textRuns = (text, extra = {}) => runs(text).flatMap((r) => r.text.split("\n").map((line, i) =>
  new TextRun({ text: line, bold: r.bold || undefined, italics: r.italic || undefined, break: i ? 1 : undefined, ...extra })));

function paragraph(b) {
  const pageBreakBefore = b.pageBreak || undefined;
  const children = textRuns(b.text);
  switch (b.type) {
    case "heading": return new Paragraph({ heading: HEADINGS[b.level - 1], children, pageBreakBefore });
    case "bullet": return new Paragraph({ bullet: { level: 0 }, children, pageBreakBefore });
    case "quote": return new Paragraph({ indent: { left: CM, right: CM }, children, pageBreakBefore });
    case "caption": return new Paragraph({ children: textRuns(b.text, { italics: true, size: 20 }), pageBreakBefore });
    case "numbered": // Keep the printed number rather than renumbering.
      return new Paragraph({
        indent: { left: CM, hanging: CM }, tabStops: [{ type: TabStopType.LEFT, position: CM }],
        children: [new TextRun(`${b.marker}\t`), ...children], pageBreakBefore,
      });
    case "footnote":
      return new Paragraph({
        children: [...(b.marker ? [new TextRun({ text: b.marker, superScript: true, size: 19 }), new TextRun({ text: " ", size: 19 })] : []),
          ...textRuns(b.text, { size: 19 })], pageBreakBefore,
      });
    default: return new Paragraph({ children, pageBreakBefore });
  }
}

function table(b, width) {
  const column = Math.floor(width / b.rows[0].length);
  const line = { style: BorderStyle.SINGLE, size: 4, color: "808080" };
  return [
    ...(b.pageBreak ? [new Paragraph({ pageBreakBefore: true })] : []),
    new Table({
      width: { size: column * b.rows[0].length, type: WidthType.DXA },
      columnWidths: b.rows[0].map(() => column),
      borders: { top: line, bottom: line, left: line, right: line, insideHorizontal: line, insideVertical: line },
      rows: b.rows.map((row) => new TableRow({
        cantSplit: true,
        children: row.map((cell) => new TableCell({
          width: { size: column, type: WidthType.DXA }, margins: { top: 40, bottom: 40, left: 100, right: 100 },
          children: [new Paragraph({ spacing: { after: 0 }, children: textRuns(cell) })],
        })),
      })),
    }),
    new Paragraph({ spacing: { after: 80 } }),
  ];
}

export function exportDocx(blocks, title, pageSize = "A4") {
  const [width, height] = PAGE_SIZES[pageSize].map((mm) => convertMillimetersToTwip(mm));
  const heading = (size) => ({
    run: { font: "Cambria", size, bold: true, color: "000000" },
    paragraph: { spacing: { before: 320, after: 160 }, keepNext: true },
  });
  const doc = new Document({
    title, creator: "Image to Text",
    styles: {
      default: {
        document: { run: { font: "Cambria", size: 23 }, paragraph: { spacing: { after: 160, line: 276 } } },
        heading1: heading(40), heading2: heading(30), heading3: heading(25),
      },
    },
    sections: [{
      properties: { page: { size: { width, height }, margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN } } },
      footers: { default: new Footer({ children: [new Paragraph({
        alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: 18 })],
      })] }) },
      children: blocks.flatMap((b) => (b.type === "table" ? table(b, width - 2 * MARGIN) : [paragraph(b)])),
    }],
  });
  return Packer.toBlob(doc);
}
