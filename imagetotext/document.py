"""The text of a page as blocks, and joining pages into one document."""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field

BLOCK_TYPES = [
    "heading", "paragraph", "bullet", "numbered", "quote", "verse", "table", "caption", "footnote",
]
_BAD_CHARS = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_INLINE = re.compile(r"\*\*(?=\S)(.+?)(?<=\S)\*\*|\*(?=\S)([^*]+?)(?<=\S)\*", re.S)


@dataclass
class Block:
    type: str
    text: str = ""
    level: int = 1          # Headings: 1 to 3.
    marker: str = ""        # Numbered items and footnotes: the printed number, e.g. "3."
    rows: list[list[str]] = field(default_factory=list)
    page_break: bool = False


@dataclass
class Page:
    source: str
    blocks: list[Block] = field(default_factory=list)
    continues: bool = False  # Starts in the middle of a paragraph from the previous page.
    engine: str = ""
    note: str = ""
    error: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "Page":
        return cls(**{**d, "blocks": [Block(**b) for b in d["blocks"]]})


def clean(text) -> str:
    return _BAD_CHARS.sub("", str(text or "")).replace("\r\n", "\n").strip()


def parse_blocks(raw: list) -> list[Block]:
    """Turn the AI's JSON blocks into Blocks, tolerating missing fields."""
    out = []
    for r in raw:
        if not isinstance(r, dict):
            continue
        kind = r.get("type") if r.get("type") in BLOCK_TYPES else "paragraph"
        rows = [[clean(c) for c in row] for row in r.get("rows") or [] if isinstance(row, list)]
        rows = [row for row in rows if any(row)]
        text = clean(r.get("text"))
        if kind == "table" and rows:
            width = max(map(len, rows))
            out.append(Block("table", rows=[row + [""] * (width - len(row)) for row in rows]))
            continue
        if kind == "table":
            kind = "paragraph"
        if not text:
            continue
        if kind != "verse":
            text = re.sub(r"\s*\n\s*", " ", text)
        try:
            level = min(max(int(r.get("level") or 1), 1), 3)
        except (TypeError, ValueError):
            level = 1
        out.append(Block(kind, text, level, clean(r.get("marker"))))
    return out


def runs(text: str) -> list[tuple[str, bool, bool]]:
    """Split '**bold** and *italic*' into (text, bold, italic) pieces."""
    out, pos = [], 0
    for m in _INLINE.finditer(text):
        if m.start() > pos:
            out.append((text[pos:m.start()], False, False))
        out.append((m.group(1), True, False) if m.group(1) else (m.group(2), False, True))
        pos = m.end()
    if pos < len(text):
        out.append((text[pos:], False, False))
    return out


def _join(first: str, second: str) -> str:
    if re.search(r"\w[-\u00ad]$", first) and second[:1].islower():
        return first[:-1] + second
    return f"{first} {second}"


def assemble(pages: list[Page], page_breaks: bool = False) -> list[Block]:
    """Join pages in order. Without page breaks, a paragraph cut by a page turn is rejoined."""
    out: list[Block] = []
    previous_ok = False
    for page in pages:
        blocks = [Block(**asdict(b)) for b in page.blocks]
        if page.error:
            blocks = [Block("paragraph", f"[This page could not be read: {page.source}]")]
        if not blocks:
            continue
        if page_breaks:
            blocks[0].page_break = bool(out)
        elif page.continues and previous_ok and blocks[0].type == "paragraph":
            # Footnotes at the bottom of the previous page sit between the two halves.
            last = next((b for b in reversed(out) if b.type != "footnote"), None)
            if last and last.type in ("paragraph", "bullet", "numbered", "quote"):
                last.text = _join(last.text, blocks.pop(0).text)
        out += blocks
        previous_ok = not page.error
    return out


def plain_text(page: Page) -> str:
    out = []
    for b in page.blocks:
        if b.type == "table":
            out.append("\n".join(" | ".join(r) for r in b.rows))
            continue
        text = "".join(r[0] for r in runs(b.text))
        prefix = {"bullet": "• ", "numbered": f"{b.marker} ", "footnote": f"{b.marker} "}.get(b.type, "")
        out.append((prefix.lstrip() + text).strip())
    return "\n\n".join(out)
