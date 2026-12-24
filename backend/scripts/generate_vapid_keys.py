#!/usr/bin/env python3
"""Génère une paire de clés VAPID pour les notifications Web Push."""
import base64
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from cryptography.hazmat.primitives import serialization  # noqa: E402
from py_vapid import Vapid  # noqa: E402


def main() -> None:
    vapid = Vapid()
    vapid.generate_keys()
    raw = vapid.public_key.public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    public = base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")
    private_pem = Vapid.private_pem(vapid).decode("utf-8")
    print("# Clés VAPID générées localement — ne pas committer")
    print(f"VAPID_PUBLIC_KEY={public}")
    print(f'VAPID_PRIVATE_KEY="{private_pem.replace(chr(10), chr(92) + "n")}"')
    print("VAPID_SUBJECT=mailto:contact@forma3d.local")


if __name__ == "__main__":
    main()
