"""密钥加密存储。

密钥用 Fernet 加密后存进数据库，加密用的主密钥放在 data/secret.key（首次启动自动生成）。
备份或迁移数据库时，要连同这个文件一起拷走，否则密钥解不开，只能在界面里重新填。
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken


class SecretBox:
    def __init__(self, key_file: Path):
        key_file.parent.mkdir(parents=True, exist_ok=True)
        if not key_file.exists():
            key_file.write_bytes(Fernet.generate_key())
            try:
                key_file.chmod(0o600)
            except OSError:
                pass
        self._f = Fernet(key_file.read_bytes().strip())

    def encrypt(self, plain: str) -> str:
        return self._f.encrypt(plain.encode("utf-8")).decode("ascii")

    def decrypt(self, token: str) -> str | None:
        try:
            return self._f.decrypt(token.encode("ascii")).decode("utf-8")
        except (InvalidToken, ValueError):
            return None


def hint(secret: str) -> str:
    """只给界面看的末尾 4 位。"""
    s = secret.strip()
    return s[-4:] if len(s) >= 8 else "••"


@lru_cache
def box_for(key_file: str) -> SecretBox:
    return SecretBox(Path(key_file))
