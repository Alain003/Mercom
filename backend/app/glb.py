import json
import struct
from pathlib import Path

GLB_MAGIC = b"glTF"
CHUNK_JSON = 0x4E4F534A


class GLBError(ValueError):
    pass


def read_glb_json(data: bytes) -> dict:
    if len(data) < 20:
        raise GLBError("Fichier GLB trop court")
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != GLB_MAGIC:
        raise GLBError("Format GLB invalide (en-tête glTF manquant)")
    if version != 2:
        raise GLBError("Version GLB non supportée (version 2 attendue)")
    if length > len(data):
        raise GLBError("Fichier GLB tronqué")
    offset = 12
    while offset + 8 <= length:
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == CHUNK_JSON:
            try:
                return json.loads(chunk.decode("utf-8"))
            except Exception as exc:
                raise GLBError("Chunk JSON illisible") from exc
    raise GLBError("Aucun chunk JSON trouvé dans le fichier")


def list_materials(data: bytes) -> list[dict]:
    gltf = read_glb_json(data)
    materials = gltf.get("materials") or []
    usage: dict[int, list[str]] = {}
    for mesh in gltf.get("meshes") or []:
        mesh_name = mesh.get("name") or ""
        for prim in mesh.get("primitives") or []:
            mat_index = prim.get("material")
            if isinstance(mat_index, int):
                names = usage.setdefault(mat_index, [])
                if mesh_name and mesh_name not in names:
                    names.append(mesh_name)
    result = []
    for index, material in enumerate(materials):
        name = (material.get("name") or f"materiau_{index}").strip() or f"materiau_{index}"
        result.append({"index": index, "name": name, "meshes": usage.get(index, [])})
    return result


def list_materials_from_file(path: Path) -> list[dict]:
    return list_materials(Path(path).read_bytes())
