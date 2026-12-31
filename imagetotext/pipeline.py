"""Convert a list of images to pages of text, remembering pages already read."""
from __future__ import annotations

import hashlib
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Callable

from . import gemini, offline
from .document import Page
from .images import Item, analyse, load, split_pages

GEMINI, OFFLINE = "gemini", "offline"
OFFLINE_VERSION = 1


class Converter:
    def __init__(self, engine: str, cache_dir: Path, key: str = "", model: str = gemini.DEFAULT_MODEL,
                 workers: int = 3):
        self.engine, self.model, self.cache_dir = engine, model, Path(cache_dir)
        self.stop = threading.Event()
        self.client = gemini.Gemini(key, model, self.stop) if engine == GEMINI else None
        self.workers = workers if engine == GEMINI else 1
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _cache_file(self, im) -> Path:
        engine = (f"{GEMINI}/{self.model}/{gemini.PROMPT_VERSION}" if self.engine == GEMINI
                  else f"{OFFLINE}/{OFFLINE_VERSION}")
        digest = hashlib.sha256(f"{engine}|{im.size}|".encode() + im.tobytes()).hexdigest()
        return self.cache_dir / f"{digest}.json"

    def _read(self, im, source: str, fresh: bool) -> Page:
        cached = self._cache_file(im)
        if not fresh:
            try:
                page = Page.from_dict(json.loads(cached.read_text("utf-8")))
                page.source = source
                return page
            except (OSError, ValueError, TypeError, KeyError):
                pass
        page = Page(source, engine=self.engine)
        if self.client:
            try:
                page.blocks, page.continues = self.client.read(im)
            except gemini.Refused as e:
                # Gemini can refuse to repeat published text, so book pages do hit this.
                page.blocks, page.continues = offline.read(im)
                page.engine = OFFLINE
                page.note = f"{e} Read with the offline engine instead, so check the formatting."
        else:
            page.blocks, page.continues = offline.read(im)
        temp = cached.with_suffix(f".{threading.get_ident()}.tmp")
        temp.write_text(json.dumps(page.to_dict(), ensure_ascii=False), "utf-8")
        os.replace(temp, cached)
        return page

    def convert_item(self, item: Item, fresh: bool = False) -> list[Page]:
        """The pages of one image: one, or left then right."""
        try:
            im = load(item)
            if not item.analysed:
                item.detected, item.analysed = analyse(item), True
            parts = split_pages(im, item.cut())
        except Exception as e:
            return [Page(item.name, error=f"The image could not be opened: {e}")]
        names = [item.name] if len(parts) == 1 else [f"{item.name} (left)", f"{item.name} (right)"]
        pages = []
        for part, name in zip(parts, names):
            if self.stop.is_set():
                raise gemini.Cancelled
            try:
                pages.append(self._read(part, name, fresh))
            except (gemini.FatalError, gemini.Cancelled):
                raise
            except Exception as e:
                pages.append(Page(name, error=str(e) or type(e).__name__))
        return pages

    def run(self, items: list[Item], on_done: Callable[[int, list[Page]], None],
            on_start: Callable[[int], None] = lambda i: None, fresh: bool = False) -> None:
        """Convert items. Results arrive out of order, tagged with the item's index.

        Raises FatalError if nothing more can be converted. Finished items stay valid.
        """
        def work(i: int) -> list[Page]:
            if self.stop.is_set():
                raise gemini.Cancelled
            on_start(i)
            return self.convert_item(items[i], fresh)

        fatal = None
        with ThreadPoolExecutor(self.workers) as pool:
            futures = {pool.submit(work, i): i for i in range(len(items))}
            for future in as_completed(futures):
                try:
                    on_done(futures[future], future.result())
                except gemini.Cancelled:
                    pass
                except gemini.FatalError as e:
                    fatal = fatal or e
                    self.stop.set()
        if fatal:
            raise fatal
