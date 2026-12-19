"""Génère un petit modèle GLB d'exemple (100 % bibliothèque standard).

Le modèle contient 3 matériaux nommés (Corps, Plaque, Bouton) avec des UV
correctes, ce qui permet de tester le configurateur, l'import de modèle,
les surfaces couleur/finition/image et la génération de devis.
"""

import json
import struct

GLB_MAGIC = b"glTF"
JSON_CHUNK_TYPE = 0x4E4F534A
BIN_CHUNK_TYPE = 0x004E4942


def _box_geometry(size, center=(0.0, 0.0, 0.0)):
    sx, sy, sz = size
    cx, cy, cz = center
    hx, hy, hz = sx / 2.0, sy / 2.0, sz / 2.0
    faces = [
        ((1, 0, 0), [(hx, -hy, hz), (hx, -hy, -hz), (hx, hy, -hz), (hx, hy, hz)]),
        ((-1, 0, 0), [(-hx, -hy, -hz), (-hx, -hy, hz), (-hx, hy, hz), (-hx, hy, -hz)]),
        ((0, 1, 0), [(-hx, hy, hz), (hx, hy, hz), (hx, hy, -hz), (-hx, hy, -hz)]),
        ((0, -1, 0), [(-hx, -hy, -hz), (hx, -hy, -hz), (hx, -hy, hz), (-hx, -hy, hz)]),
        ((0, 0, 1), [(-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)]),
        ((0, 0, -1), [(hx, -hy, -hz), (-hx, -hy, -hz), (-hx, hy, -hz), (hx, hy, -hz)]),
    ]
    uvs_quad = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]

    positions, normals, uvs, indices = [], [], [], []
    for normal, corners in faces:
        base = len(positions)
        for i, (x, y, z) in enumerate(corners):
            positions.append((x + cx, y + cy, z + cz))
            normals.append(normal)
            uvs.append(uvs_quad[i])
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return positions, normals, uvs, indices


def _pad4(data: bytes, fill: bytes = b"\x00") -> bytes:
    remainder = len(data) % 4
    return data if remainder == 0 else data + fill * (4 - remainder)


def build_sample_glb() -> bytes:
    boxes = [
        {
            "mesh": "Corps",
            "material": "Corps",
            "size": (1.5, 0.45, 0.85),
            "center": (0.0, 0.225, 0.0),
            "color": (0.22, 0.25, 0.30, 1.0),
            "roughness": 0.55,
            "metallic": 0.35,
        },
        {
            "mesh": "Plaque",
            "material": "Plaque",
            "size": (0.7, 0.03, 0.6),
            "center": (-0.34, 0.465, 0.0),
            "color": (0.93, 0.93, 0.90, 1.0),
            "roughness": 0.72,
            "metallic": 0.0,
        },
        {
            "mesh": "Bouton",
            "material": "Bouton",
            "size": (0.24, 0.1, 0.24),
            "center": (0.46, 0.5, 0.12),
            "color": (0.86, 0.32, 0.22, 1.0),
            "roughness": 0.4,
            "metallic": 0.1,
        },
    ]

    bin_data = bytearray()
    buffer_views = []
    accessors = []
    meshes = []
    nodes = []
    materials = []

    def add_view(raw: bytes, target: int) -> int:
        while len(bin_data) % 4 != 0:
            bin_data.append(0)
        offset = len(bin_data)
        bin_data.extend(raw)
        buffer_views.append(
            {"buffer": 0, "byteOffset": offset, "byteLength": len(raw), "target": target}
        )
        return len(buffer_views) - 1

    for index, box in enumerate(boxes):
        positions, normals, uvs, indices = _box_geometry(box["size"], box["center"])

        pos_raw = b"".join(struct.pack("<3f", *p) for p in positions)
        nor_raw = b"".join(struct.pack("<3f", *n) for n in normals)
        uv_raw = b"".join(struct.pack("<2f", *t) for t in uvs)
        idx_raw = b"".join(struct.pack("<H", i) for i in indices)

        pos_view = add_view(pos_raw, 34962)
        nor_view = add_view(nor_raw, 34962)
        uv_view = add_view(uv_raw, 34962)
        idx_view = add_view(idx_raw, 34963)

        pos_acc = len(accessors)
        accessors.append(
            {
                "bufferView": pos_view,
                "componentType": 5126,
                "count": len(positions),
                "type": "VEC3",
                "min": [min(p[k] for p in positions) for k in range(3)],
                "max": [max(p[k] for p in positions) for k in range(3)],
            }
        )
        nor_acc = len(accessors)
        accessors.append(
            {"bufferView": nor_view, "componentType": 5126, "count": len(normals), "type": "VEC3"}
        )
        uv_acc = len(accessors)
        accessors.append(
            {"bufferView": uv_view, "componentType": 5126, "count": len(uvs), "type": "VEC2"}
        )
        idx_acc = len(accessors)
        accessors.append(
            {"bufferView": idx_view, "componentType": 5123, "count": len(indices), "type": "SCALAR"}
        )

        materials.append(
            {
                "name": box["material"],
                "pbrMetallicRoughness": {
                    "baseColorFactor": list(box["color"]),
                    "metallicFactor": box["metallic"],
                    "roughnessFactor": box["roughness"],
                },
            }
        )
        meshes.append(
            {
                "name": box["mesh"],
                "primitives": [
                    {
                        "attributes": {
                            "POSITION": pos_acc,
                            "NORMAL": nor_acc,
                            "TEXCOORD_0": uv_acc,
                        },
                        "indices": idx_acc,
                        "material": index,
                    }
                ],
            }
        )
        nodes.append({"name": box["mesh"], "mesh": index})

    gltf = {
        "asset": {"version": "2.0", "generator": "Forma3D sample generator"},
        "scene": 0,
        "scenes": [{"name": "Forma3D Sample", "nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_data)}],
    }

    json_bytes = _pad4(json.dumps(gltf, separators=(",", ":")).encode("utf-8"), b" ")
    bin_bytes = _pad4(bytes(bin_data), b"\x00")
    total_length = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)

    out = bytearray()
    out += struct.pack("<4sII", GLB_MAGIC, 2, total_length)
    out += struct.pack("<II", len(json_bytes), JSON_CHUNK_TYPE)
    out += json_bytes
    out += struct.pack("<II", len(bin_bytes), BIN_CHUNK_TYPE)
    out += bin_bytes
    return bytes(out)
