"""Remembered choices. The API key goes in Windows Credential Manager, not in a file."""
from __future__ import annotations

from pathlib import Path

import keyring
from keyring.errors import KeyringError
from PySide6.QtCore import QSettings, QStandardPaths

SERVICE = "ImageToText"
_ACCOUNT = "gemini-api-key"


def store() -> QSettings:
    return QSettings(QSettings.Format.IniFormat, QSettings.Scope.UserScope, SERVICE, SERVICE)


def cache_dir() -> Path:
    base = QStandardPaths.writableLocation(QStandardPaths.StandardLocation.GenericCacheLocation)
    return Path(base) / SERVICE / "pages"


def load_key(service: str = SERVICE) -> str:
    try:
        return keyring.get_password(service, _ACCOUNT) or ""
    except KeyringError:
        return ""


def save_key(key: str, service: str = SERVICE) -> bool:
    """Save the key, or remove it when empty. False if this computer can't store it."""
    try:
        if key:
            keyring.set_password(service, _ACCOUNT, key)
        elif keyring.get_password(service, _ACCOUNT):
            keyring.delete_password(service, _ACCOUNT)
        return True
    except KeyringError:
        return False
