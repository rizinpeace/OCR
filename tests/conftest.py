import os
import sys

import pytest

if sys.platform != "win32":  # On Windows the offscreen display has no fonts.
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")


@pytest.fixture(scope="session")
def qapp():
    from PySide6.QtWidgets import QApplication
    return QApplication.instance() or QApplication([])
