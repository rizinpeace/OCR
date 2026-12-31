from __future__ import annotations

import sys


def main() -> int:
    from PySide6.QtWidgets import QApplication
    app = QApplication(sys.argv)
    app.setApplicationName("Image to Text")
    if len(sys.argv) == 3 and sys.argv[1] == "--self-test":
        from imagetotext.selftest import run
        return run(sys.argv[2])
    from imagetotext.ui import MainWindow
    window = MainWindow()
    window.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
