import os

from PyInstaller.utils.hooks import collect_all

datas, binaries, hidden = collect_all("rapidocr")
a = Analysis(
    ["launch.py"], pathex=[os.path.dirname(SPECPATH)], datas=datas, binaries=binaries,
    hiddenimports=hidden + ["keyring.backends.Windows"],
    excludes=["tkinter", "pytest", "pypdfium2"],
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, exclude_binaries=True, name="Image to Text", console=False, upx=False)
COLLECT(exe, a.binaries, a.datas, name="Image to Text", upx=False)
