import json
import struct
from functools import lru_cache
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


def list_nodes(data: bytes) -> list[dict]:
    gltf = read_glb_json(data)
    nodes = gltf.get("nodes") or []
    parent_by_index: dict[int, int] = {}
    for index, node in enumerate(nodes):
        if not isinstance(node, dict):
            continue
        for child in node.get("children") or []:
            if isinstance(child, int):
                parent_by_index[child] = index
    scene_roots: set[int] = set()
    for scene in gltf.get("scenes") or []:
        if isinstance(scene, dict):
            for root in scene.get("nodes") or []:
                if isinstance(root, int):
                    scene_roots.add(root)

    def clean_name(value) -> str:
        return value.strip() if isinstance(value, str) else ""

    result = []
    for index, node in enumerate(nodes):
        if not isinstance(node, dict):
            continue
        name = clean_name(node.get("name"))
        if not name:
            continue
        parent_index = parent_by_index.get(index)
        parent_name = ""
        if parent_index is not None and 0 <= parent_index < len(nodes):
            parent = nodes[parent_index]
            if isinstance(parent, dict):
                parent_name = clean_name(parent.get("name"))
        children = node.get("children") or []
        mesh_index = node.get("mesh")
        result.append(
            {
                "index": index,
                "name": name,
                "mesh_index": mesh_index if isinstance(mesh_index, int) else None,
                "parent_index": parent_index,
                "parent_name": parent_name,
                "child_count": len(children) if isinstance(children, list) else 0,
                "is_root": (
                    index in scene_roots
                    if scene_roots
                    else parent_index is None
                ),
            }
        )
    return result


@lru_cache(maxsize=64)
def _cached_nodes(path_str: str, mtime_ns: int, size: int) -> tuple[tuple, ...]:
    nodes = list_nodes(Path(path_str).read_bytes())
    return tuple(
        (
            item["index"],
            item["name"],
            item["mesh_index"],
            item["parent_index"],
            item["parent_name"],
            item["child_count"],
            item["is_root"],
        )
        for item in nodes
    )


def list_nodes_from_file(path: Path) -> list[dict]:
    resolved = Path(path).resolve()
    stat = resolved.stat()
    cached = _cached_nodes(str(resolved), stat.st_mtime_ns, stat.st_size)
    return [
        {
            "index": index,
            "name": name,
            "mesh_index": mesh_index,
            "parent_index": parent_index,
            "parent_name": parent_name,
            "child_count": child_count,
            "is_root": bool(is_root),
        }
        for (
            index,
            name,
            mesh_index,
            parent_index,
            parent_name,
            child_count,
            is_root,
        ) in cached
    ]


@lru_cache(maxsize=64)
def _cached_materials(path_str: str, mtime_ns: int, size: int) -> tuple[tuple, ...]:
    materials = list_materials(Path(path_str).read_bytes())
    return tuple(
        (item["index"], item["name"], tuple(item["meshes"])) for item in materials
    )


def list_materials_from_file(path: Path) -> list[dict]:
    resolved = Path(path).resolve()
    stat = resolved.stat()
    cached = _cached_materials(str(resolved), stat.st_mtime_ns, stat.st_size)
    return [
        {"index": index, "name": name, "meshes": list(meshes)}
        for index, name, meshes in cached
    ]
