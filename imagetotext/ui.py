from __future__ import annotations

import threading
from pathlib import Path

from PySide6.QtCore import QObject, QPointF, QRectF, Qt, QThread, QUrl, Signal
from PySide6.QtGui import QColor, QDesktopServices, QFont, QImage, QPainter, QPen, QPixmap
from PySide6.QtWidgets import (
    QAbstractItemView, QCheckBox, QComboBox, QDialog, QDialogButtonBox, QFileDialog, QFormLayout,
    QHBoxLayout, QHeaderView, QLabel, QLineEdit, QMainWindow, QMessageBox, QPlainTextEdit,
    QProgressBar, QPushButton, QSplitter, QTabWidget, QTreeWidget, QTreeWidgetItem, QVBoxLayout, QWidget,
)

from . import export_docx, export_pdf, gemini, settings
from .document import Page, assemble, plain_text
from .images import AUTO, SINGLE, SPREAD, Item, analyse, frame_count, load
from .ordering import find_images, missing_numbers
from .pipeline import GEMINI, OFFLINE, Converter

KEY_URL = "https://aistudio.google.com/apikey"
LAYOUTS = [(AUTO, "Detect automatically"), (SINGLE, "One page"), (SPREAD, "Two pages, left then right")]


class Task(QThread):
    """Run a function in the background and report back on the main thread."""
    succeeded = Signal(object)
    failed = Signal(str)

    def __init__(self, fn, parent: QObject):
        super().__init__(parent)
        self.fn = fn

    def run(self):
        try:
            result = self.fn()
        except Exception as e:
            self.failed.emit(str(e) or type(e).__name__)
        else:
            self.succeeded.emit(result)


class Signals(QObject):
    analysed = Signal(object, int, object)   # item, rotation it was analysed at, cut
    started = Signal(object)
    converted = Signal(object, object)       # item, pages


class Preview(QWidget):
    """The image, with a line where it will be cut. Clicking moves the line."""
    cut_moved = Signal(float)

    def __init__(self):
        super().__init__()
        self.pixmap, self.cut, self.message = None, None, ""
        self.setMinimumSize(320, 320)

    def show_image(self, pixmap, cut, message=""):
        self.pixmap, self.cut, self.message = pixmap, cut, message
        self.setCursor(Qt.CursorShape.SplitHCursor if cut is not None else Qt.CursorShape.ArrowCursor)
        self.update()

    def area(self) -> QRectF:
        size = self.pixmap.size().scaled(self.size(), Qt.AspectRatioMode.KeepAspectRatio)
        return QRectF((self.width() - size.width()) / 2, (self.height() - size.height()) / 2,
                      size.width(), size.height())

    def paintEvent(self, _):
        p = QPainter(self)
        p.setRenderHints(QPainter.RenderHint.SmoothPixmapTransform | QPainter.RenderHint.Antialiasing)
        if not self.pixmap:
            p.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter | Qt.TextFlag.TextWordWrap, self.message)
            return
        r = self.area()
        p.drawPixmap(r, self.pixmap, QRectF(self.pixmap.rect()))
        if self.cut is None:
            return
        x = r.left() + r.width() * self.cut
        p.setPen(QPen(QColor("#d6336c"), 2, Qt.PenStyle.DashLine))
        p.drawLine(QPointF(x, r.top()), QPointF(x, r.bottom()))
        for text, centre in (("1", (r.left() + x) / 2), ("2", (x + r.right()) / 2)):
            badge = QRectF(centre - 14, r.top() + 10, 28, 28)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor("#d6336c"))
            p.drawEllipse(badge)
            p.setPen(QColor("white"))
            p.drawText(badge, Qt.AlignmentFlag.AlignCenter, text)

    def mousePressEvent(self, event):
        if self.pixmap and self.cut is not None and event.button() == Qt.MouseButton.LeftButton:
            r = self.area()
            position = (event.position().x() - r.left()) / r.width()
            if 0.05 < position < 0.95:
                self.cut_moved.emit(position)


class KeyDialog(QDialog):
    def __init__(self, parent, key: str):
        super().__init__(parent)
        self.setWindowTitle("Gemini API key")
        self.models: list[str] = []
        self.task = None
        self.field = QLineEdit(key)
        self.field.setEchoMode(QLineEdit.EchoMode.Password)
        self.field.setMinimumWidth(380)
        link = QLabel(f'Get a key from <a href="{KEY_URL}">Google AI Studio</a>, then paste it here.')
        link.linkActivated.connect(lambda u: QDesktopServices.openUrl(QUrl(u)))
        self.status = QLabel("")
        self.status.setWordWrap(True)
        self.buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Cancel)
        self.save = self.buttons.addButton("Check and save", QDialogButtonBox.ButtonRole.ActionRole)
        self.save.setDefault(True)
        self.save.clicked.connect(self.check)
        self.buttons.rejected.connect(self.reject)
        box = QVBoxLayout(self)
        for w in (link, self.field, self.status, self.buttons):
            box.addWidget(w)

    def key(self) -> str:
        return self.field.text().strip()

    def check(self):
        if not self.key():  # An empty key removes the saved one.
            return self.accept()
        self.save.setEnabled(False)
        self.status.setText("Checking the key…")
        # Owned by the main window so closing this dialog doesn't destroy a running thread.
        self.task = Task(gemini.Gemini(self.key()).list_models, self.parent())
        self.task.succeeded.connect(self.checked)
        self.task.failed.connect(self.rejected_key)
        self.task.start()

    def checked(self, models):
        if self.isVisible():
            self.models = models
            self.accept()

    def rejected_key(self, message):
        self.save.setEnabled(True)
        self.status.setText(message)


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Image to Text")
        self.resize(1180, 760)
        self.items: list[Item] = []
        self.results: dict[int, tuple[tuple, list[Page]]] = {}  # id(item) -> (engine used, pages)
        self.folder: Path | None = None
        self.converter: Converter | None = None
        self.task: Task | None = None
        self.scan_stop = threading.Event()
        self.retired: list[Task] = []
        self.loading = False
        self.closing = False
        self.key = settings.load_key()
        self.store = settings.store()
        self.signals = Signals()
        self.signals.analysed.connect(self.on_analysed)
        self.signals.started.connect(lambda item: self.set_status(item, "Reading…"))
        self.signals.converted.connect(self.on_converted)
        self.build()
        self.refresh_controls()

    # ---- window -------------------------------------------------------------------------------
    def build(self):
        self.open_button = QPushButton("Choose image folder…")
        self.open_button.clicked.connect(self.choose_folder)
        self.folder_label = QLabel("No folder chosen")
        self.folder_label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        top = QHBoxLayout()
        top.addWidget(self.open_button)
        top.addWidget(self.folder_label, 1)

        self.tree = QTreeWidget()
        self.tree.setHeaderLabels(["Image", "Pages", "Status"])
        self.tree.setRootIsDecorated(False)
        self.tree.setSelectionMode(QAbstractItemView.SelectionMode.ExtendedSelection)
        header = self.tree.header()
        header.setStretchLastSection(True)
        header.setSectionResizeMode(0, QHeaderView.ResizeMode.Interactive)
        header.resizeSection(0, 230)
        header.resizeSection(1, 60)
        self.tree.itemSelectionChanged.connect(self.show_selected)
        self.tree.itemChanged.connect(self.on_checked)
        self.up = QPushButton("Move up")
        self.up.clicked.connect(lambda: self.move(-1))
        self.down = QPushButton("Move down")
        self.down.clicked.connect(lambda: self.move(1))
        self.rotate = QPushButton("Rotate")
        self.rotate.setToolTip("Turn the selected images a quarter turn clockwise")
        self.rotate.clicked.connect(self.rotate_selected)
        self.layout_box = QComboBox()
        for value, label in LAYOUTS:
            self.layout_box.addItem(label, value)
        self.layout_box.setToolTip("How to treat the selected images")
        self.layout_box.activated.connect(self.set_layout)
        row = QHBoxLayout()
        for w in (self.up, self.down, self.rotate):
            row.addWidget(w)
        row.addWidget(self.layout_box, 1)
        self.warning = QLabel("")
        self.warning.setWordWrap(True)
        self.warning.hide()
        left = QWidget()
        box = QVBoxLayout(left)
        box.setContentsMargins(0, 0, 0, 0)
        box.addWidget(self.warning)
        box.addWidget(self.tree, 1)
        box.addLayout(row)

        self.preview = Preview()
        self.preview.cut_moved.connect(self.set_cut)
        self.text = QPlainTextEdit(readOnly=True)
        self.text.setFont(QFont(["Cambria", "Georgia", "DejaVu Serif"], 12))
        self.reread = QPushButton("Read this image again")
        self.reread.clicked.connect(self.reread_selected)
        text_tab = QWidget()
        box = QVBoxLayout(text_tab)
        box.addWidget(self.text, 1)
        box.addWidget(self.reread, 0, Qt.AlignmentFlag.AlignLeft)
        self.tabs = QTabWidget()
        self.tabs.addTab(self.preview, "Image")
        self.tabs.addTab(text_tab, "Text")
        split = QSplitter()
        split.addWidget(left)
        split.addWidget(self.tabs)
        split.setSizes([500, 680])

        self.engine = QComboBox()
        self.engine.addItem("Gemini AI (best formatting)", GEMINI)
        self.engine.addItem("Offline (basic text, no account)", OFFLINE)
        self.engine.setCurrentIndex(self.engine.findData(self.store.value("engine", GEMINI)))
        self.engine.currentIndexChanged.connect(self.refresh_controls)
        self.model = QComboBox(editable=True)
        self.model.addItems(gemini.MODELS)
        self.model.setCurrentText(self.store.value("model", gemini.DEFAULT_MODEL))
        self.model.setMinimumWidth(190)
        self.key_button = QPushButton()
        self.key_button.clicked.connect(self.edit_key)
        self.page_size = QComboBox()
        self.page_size.addItems(list(export_docx.PAGE_SIZES))
        self.page_size.setCurrentText(self.store.value("page_size", "A4"))
        self.page_breaks = QCheckBox("Start each book page on a new page")
        self.page_breaks.setToolTip("When off, text flows on and a paragraph cut by a page turn is rejoined")
        self.page_breaks.setChecked(self.store.value("page_breaks", "false") == "true")
        read = QHBoxLayout()
        read.addWidget(QLabel("Read with"))
        for w in (self.engine, self.model, self.key_button):
            read.addWidget(w)
        read.addStretch()
        paper = QHBoxLayout()
        paper.addWidget(self.page_size)
        paper.addWidget(self.page_breaks)
        paper.addStretch()
        form = QFormLayout()
        form.addRow(read)
        form.addRow("Paper", paper)

        self.convert = QPushButton("Convert")
        self.convert.setDefault(True)
        self.convert.clicked.connect(self.start)
        self.stop_button = QPushButton("Stop")
        self.stop_button.clicked.connect(self.stop)
        self.progress = QProgressBar()
        self.progress.setFormat("%v of %m images")
        self.word = QPushButton("Save as Word…")
        self.word.clicked.connect(lambda: self.save("docx"))
        self.pdf = QPushButton("Save as PDF…")
        self.pdf.clicked.connect(lambda: self.save("pdf"))
        actions = QHBoxLayout()
        actions.addWidget(self.convert)
        actions.addWidget(self.stop_button)
        actions.addWidget(self.progress, 1)
        actions.addWidget(self.word)
        actions.addWidget(self.pdf)

        centre = QWidget()
        box = QVBoxLayout(centre)
        box.addLayout(top)
        box.addWidget(split, 1)
        box.addLayout(form)
        box.addLayout(actions)
        self.setCentralWidget(centre)
        self.preview.show_image(None, None, "Choose the folder that holds your images.")

    def running(self) -> bool:
        return self.task is not None

    def refresh_controls(self):
        idle, ai = not self.running(), self.engine.currentData() == GEMINI
        some = bool(self.selected())
        self.open_button.setEnabled(idle)
        self.engine.setEnabled(idle)
        for w in (self.model, self.key_button):
            w.setVisible(ai)
            w.setEnabled(idle)
        self.key_button.setText("Change API key…" if self.key else "Add API key…")
        for w in (self.up, self.down, self.rotate, self.layout_box, self.reread):
            w.setEnabled(idle and some)
        self.convert.setEnabled(idle and any(i.include for i in self.items))
        self.stop_button.setEnabled(not idle)
        ready = idle and any(i.include and id(i) in self.results for i in self.items)
        self.word.setEnabled(ready)
        self.pdf.setEnabled(ready)

    # ---- the list of images -------------------------------------------------------------------
    def choose_folder(self):
        chosen = QFileDialog.getExistingDirectory(
            self, "Choose the folder that holds your images", self.store.value("folder", ""))
        if chosen:
            self.open_folder(Path(chosen))

    def open_folder(self, folder: Path):
        try:
            paths = find_images(folder)
        except OSError as e:
            QMessageBox.warning(self, "Image to Text", f"This folder could not be opened.\n{e}")
            return
        self.scan_stop.set()
        self.folder = folder
        self.store.setValue("folder", str(folder))
        self.items, self.results = [], {}
        for p in paths:
            n = frame_count(p)
            self.items += [Item(p, frame, n) for frame in range(n)]
        self.folder_label.setText(f"{folder}   ({len(self.items)} images)")
        gaps = missing_numbers(paths)
        shown = ", ".join(map(str, gaps[:12])) + ("…" if len(gaps) > 12 else "")
        self.warning.setText(f"No image found for number {shown}." if gaps else "")
        self.warning.setVisible(bool(gaps))
        self.progress.setMaximum(max(len(self.items), 1))
        self.progress.setValue(0)
        self.fill_tree(self.items[:1])
        if not self.items:
            self.preview.show_image(None, None, "There are no images in this folder.")
        self.start_scan()

    def start_scan(self):
        """Look for book spreads in the background."""
        stop = self.scan_stop = threading.Event()
        work = [(i, i.rotation) for i in self.items if not i.analysed]

        def scan():
            for item, rotation in work:
                if stop.is_set():
                    return
                try:
                    cut = analyse(item)
                except Exception:
                    cut = None  # Reported when the image is converted.
                self.signals.analysed.emit(item, rotation, cut)

        task = Task(scan, self)
        self.retired.append(task)
        task.finished.connect(lambda: self.retired.remove(task))
        task.start()

    def on_analysed(self, item, rotation, cut):
        if item.rotation != rotation or item.analysed or not any(i is item for i in self.items):
            return
        item.detected, item.analysed = cut, True
        self.update_row(item)
        if self.current() is item:
            self.show_selected()

    def fill_tree(self, select: list[Item]):
        self.loading = True
        self.tree.clear()
        for item in self.items:
            row = QTreeWidgetItem([item.name, "", ""])
            row.setFlags(row.flags() | Qt.ItemFlag.ItemIsUserCheckable)
            row.setCheckState(0, Qt.CheckState.Checked if item.include else Qt.CheckState.Unchecked)
            row.setToolTip(0, item.name)
            self.tree.addTopLevelItem(row)
            self.update_row(item)
        self.loading = False
        for i, item in enumerate(self.items):
            if any(item is s for s in select):
                self.tree.topLevelItem(i).setSelected(True)
                self.tree.scrollToItem(self.tree.topLevelItem(i))
        self.show_selected()

    def index(self, item) -> int | None:
        return next((n for n, i in enumerate(self.items) if i is item), None)

    def set_status(self, item, status: str):
        n = self.index(item)
        if n is not None:
            self.tree.topLevelItem(n).setText(2, status)

    def update_row(self, item):
        n = self.index(item)
        row = self.tree.topLevelItem(n) if n is not None else None
        if row is None:
            return
        was, self.loading = self.loading, True
        known = item.analysed or item.layout != AUTO
        row.setText(1, ("2" if item.cut() is not None else "1") if known else "…")
        status, tip = "", ""
        if id(item) in self.results:
            pages = self.results[id(item)][1]
            errors = [p.error for p in pages if p.error]
            notes = [p.note for p in pages if p.note]
            if errors:
                status = tip = errors[0]
            elif notes:
                status, tip = "Done, check formatting", notes[0]
            else:
                status = "Done" if any(p.blocks for p in pages) else "Done, no text found"
        row.setText(2, status)
        row.setToolTip(2, tip)
        self.loading = was

    def selected(self) -> list[Item]:
        rows = sorted(self.tree.indexOfTopLevelItem(r) for r in self.tree.selectedItems())
        return [self.items[r] for r in rows]

    def current(self) -> Item | None:
        chosen = self.selected()
        return chosen[0] if chosen else None

    def on_checked(self, row, column):
        if not self.loading and column == 0:
            self.items[self.tree.indexOfTopLevelItem(row)].include = (
                row.checkState(0) == Qt.CheckState.Checked)
            self.refresh_controls()

    def show_selected(self):
        if self.loading:
            return
        item = self.current()
        self.refresh_controls()
        if item is None:
            self.preview.show_image(None, None, "Select an image to see it.")
            self.text.clear()
            return
        self.layout_box.setCurrentIndex(self.layout_box.findData(item.layout))
        try:
            im = load(item, 1600)
            image = QImage(im.tobytes(), im.width, im.height, im.width * 3, QImage.Format.Format_RGB888)
            self.preview.show_image(QPixmap.fromImage(image), item.cut())
        except Exception as e:
            self.preview.show_image(None, None, f"This image could not be opened.\n{e}")
        pages = self.results.get(id(item), (None, []))[1]
        self.text.setPlainText("\n\n――――――――――\n\n".join(
            p.error or "\n\n".join(filter(None, [p.note and f"[{p.note}]", plain_text(p)])) for p in pages)
            or "This image has not been converted yet.")

    def move(self, step: int):
        chosen = self.selected()
        order = self.items if step < 0 else self.items[::-1]
        order = list(order)
        blocked = -1
        for i, item in enumerate(order):
            if any(item is c for c in chosen):
                if i - 1 > blocked:
                    order[i - 1], order[i] = order[i], order[i - 1]
                    blocked = i - 1
                else:
                    blocked = i
        self.items = order if step < 0 else order[::-1]
        self.fill_tree(chosen)

    def changed(self, items):
        """An image's settings changed, so its old text no longer applies."""
        for item in items:
            self.results.pop(id(item), None)
            self.update_row(item)
        self.show_selected()

    def rotate_selected(self):
        chosen = self.selected()
        for item in chosen:
            item.rotation = (item.rotation + 90) % 360
            item.split, item.detected, item.analysed = None, None, False
        self.changed(chosen)
        self.scan_stop.set()
        self.start_scan()

    def set_layout(self):
        chosen = self.selected()
        for item in chosen:
            item.layout = self.layout_box.currentData()
            if item.layout != SPREAD:
                item.split = None
        self.changed(chosen)

    def set_cut(self, position: float):
        item = self.current()
        if item and not self.running():
            item.layout, item.split = SPREAD, position
            self.changed([item])

    # ---- converting ---------------------------------------------------------------------------
    def edit_key(self) -> bool:
        dialog = KeyDialog(self, self.key)
        if dialog.exec() != QDialog.DialogCode.Accepted:
            return False
        self.key = dialog.key()
        if not settings.save_key(self.key):
            QMessageBox.information(self, "Image to Text",
                                    "The key works, but this computer could not save it. "
                                    "You will need to paste it again next time.")
        if dialog.models:
            chosen = self.model.currentText()
            self.model.clear()
            self.model.addItems(dialog.models)
            if chosen not in dialog.models and gemini.DEFAULT_MODEL in dialog.models:
                chosen = gemini.DEFAULT_MODEL
            self.model.setCurrentText(chosen)
        self.refresh_controls()
        return bool(self.key)

    def engine_used(self) -> tuple:
        engine = self.engine.currentData()
        return (engine, self.model.currentText().strip() if engine == GEMINI else "")

    def start(self):
        used = self.engine_used()
        todo = []
        for item in self.items:
            if item.include:
                old, pages = self.results.get(id(item), (None, []))
                if old != used or any(p.error for p in pages):
                    todo.append(item)
        if not todo:
            QMessageBox.information(self, "Image to Text", "Every selected image is already converted. "
                                    "Save it as Word or PDF, or use “Read this image again”.")
            return
        self.run(todo)

    def reread_selected(self):
        self.run(self.selected(), fresh=True)

    def run(self, todo: list[Item], fresh=False):
        if self.engine.currentData() == GEMINI and not self.key and not self.edit_key():
            return
        engine, model = self.used = self.engine_used()
        self.store.setValue("engine", engine)
        if model:
            self.store.setValue("model", model)
        try:
            converter = Converter(engine, settings.cache_dir(), self.key, model)
        except OSError as e:
            QMessageBox.warning(self, "Image to Text", str(e))
            return
        self.converter = converter
        for item in todo:
            self.results.pop(id(item), None)
            self.set_status(item, "Waiting")
        self.progress.setMaximum(len(todo))
        self.progress.setValue(0)
        self.task = Task(lambda: converter.run(
            todo,
            on_done=lambda i, pages: self.signals.converted.emit(todo[i], pages),
            on_start=lambda i: self.signals.started.emit(todo[i]),
            fresh=fresh), self)
        self.problem = ""
        self.task.failed.connect(self.on_failed)
        self.task.finished.connect(self.on_finished)
        self.task.start()
        self.refresh_controls()

    def on_converted(self, item, pages):
        self.results[id(item)] = (self.used, pages)
        self.update_row(item)
        self.progress.setValue(self.progress.value() + 1)
        if self.current() is item:
            self.show_selected()

    def on_failed(self, message):
        self.problem = message

    def stop(self):
        if self.converter:
            self.converter.stop.set()
            self.stop_button.setEnabled(False)

    def on_finished(self):
        self.task = None
        if self.closing:
            self.close()
            return
        for item in self.items:
            self.update_row(item)
        self.show_selected()
        if self.problem:
            QMessageBox.warning(self, "Image to Text", self.problem)

    # ---- saving -------------------------------------------------------------------------------
    def save(self, kind: str):
        included = [i for i in self.items if i.include]
        waiting = sum(id(i) not in self.results for i in included)
        failed = sum(any(p.error for p in self.results[id(i)][1]) for i in included if id(i) in self.results)
        if waiting or failed:
            parts = ([f"{waiting} not converted yet, and left out"] if waiting else []) + (
                [f"{failed} could not be read, and marked in the text"] if failed else [])
            answer = QMessageBox.question(self, "Image to Text",
                                          "Some images are incomplete: " + "; ".join(parts) + ".\n\nSave anyway?")
            if answer != QMessageBox.StandardButton.Yes:
                return
        name = {"docx": "Word document (*.docx)", "pdf": "PDF (*.pdf)"}[kind]
        path, _ = QFileDialog.getSaveFileName(self, "Save", str(self.folder / f"{self.folder.name}.{kind}"), name)
        if path:
            path = Path(path)
            if path.suffix.lower() != f".{kind}":
                path = path.with_name(f"{path.name}.{kind}")
            self.write(kind, path)

    def write(self, kind: str, path: Path):
        size = self.page_size.currentText()
        self.store.setValue("page_size", size)
        self.store.setValue("page_breaks", "true" if self.page_breaks.isChecked() else "false")
        pages = [p for i in self.items if i.include and id(i) in self.results for p in self.results[id(i)][1]]
        blocks = assemble(pages, self.page_breaks.isChecked())
        try:
            (export_docx if kind == "docx" else export_pdf).export(blocks, path, size)
        except Exception as e:
            QMessageBox.warning(self, "Image to Text", f"The file could not be saved. "
                                f"If it is open in another program, close it and try again.\n\n{e}")
            return
        box = QMessageBox(QMessageBox.Icon.Information, "Image to Text", f"Saved {path.name}.", parent=self)
        open_button = box.addButton("Open it", QMessageBox.ButtonRole.AcceptRole)
        box.addButton("Close", QMessageBox.ButtonRole.RejectRole)
        box.exec()
        if box.clickedButton() is open_button:
            QDesktopServices.openUrl(QUrl.fromLocalFile(str(path)))

    def closeEvent(self, event):
        self.scan_stop.set()
        if self.running():  # Let pages being read finish, then close.
            self.closing = True
            self.stop()
            self.setEnabled(False)
            self.setWindowTitle("Image to Text (finishing the current page…)")
            event.ignore()
            return
        for task in list(self.retired):
            task.wait(10000)
        event.accept()
