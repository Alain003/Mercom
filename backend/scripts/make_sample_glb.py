"""Écrit un modèle GLB d'exemple sur le disque.

Usage :
    python backend/scripts/make_sample_glb.py [chemin_de_sortie.glb]
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sample_glb import build_sample_glb


def main() -> None:
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("sample_product.glb")
    out_path.write_bytes(build_sample_glb())
    print(f"Modèle d'exemple écrit : {out_path.resolve()}")


if __name__ == "__main__":
    main()
