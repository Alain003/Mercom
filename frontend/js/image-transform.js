export const DEFAULT_IMAGE_TRANSFORM = Object.freeze({
  zoom: 1,
  offset_x: 0,
  offset_y: 0,
  rotation: -90,
  flip_x: false,
  flip_y: false,
});

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 6;

export function normalizeImageTransform(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const clamp = (value, fallback, min, max) => {
    if (value === null || value === undefined || value === "") return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(Math.max(number, min), max);
  };
  const toBool = (value) =>
    value === true || value === 1 || value === "1" || value === "true";
  return {
    zoom: clamp(source.zoom, 1, ZOOM_MIN, ZOOM_MAX),
    offset_x: clamp(source.offset_x, 0, -0.5, 0.5),
    offset_y: clamp(source.offset_y, 0, -0.5, 0.5),
    rotation: clamp(source.rotation, DEFAULT_IMAGE_TRANSFORM.rotation, -180, 180),
    flip_x: toBool(source.flip_x),
    flip_y: toBool(source.flip_y),
  };
}

export function imageAspectOf(image) {
  if (!image) return 1;
  const width = Number(image.naturalWidth || image.width);
  const height = Number(image.naturalHeight || image.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 1;
  }
  return width / height;
}

export function imageContainSize(layout, imageAspect) {
  const uSize = Math.max(Number(layout && layout.uSize) || 0, 0);
  const vSize = Math.max(Number(layout && layout.vSize) || 0, 0);
  if (uSize <= 0 || vSize <= 0) return { u: 0, v: 0 };
  const aspect = Number(imageAspect);
  const safeAspect = Number.isFinite(aspect) && aspect > 1e-6 ? aspect : 1;
  if (safeAspect >= uSize / vSize) {
    return { u: uSize, v: uSize / safeAspect };
  }
  return { u: vSize * safeAspect, v: vSize };
}

export function imageFitZoom(
  layout,
  imageAspect,
  mode = "contain",
  rotation = DEFAULT_IMAGE_TRANSFORM.rotation
) {
  const size = imageContainSize(layout, imageAspect);
  const uSize = Math.max(Number(layout && layout.uSize) || 0, 0);
  const vSize = Math.max(Number(layout && layout.vSize) || 0, 0);
  if (!size.u || !size.v || uSize <= 0 || vSize <= 0) return 1;
  const safeRotation = Number.isFinite(Number(rotation))
    ? Number(rotation)
    : DEFAULT_IMAGE_TRANSFORM.rotation;
  const theta = (safeRotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(theta));
  const sin = Math.abs(Math.sin(theta));
  let zoom;
  if (mode === "cover") {
    zoom = Math.max(
      (uSize * cos + vSize * sin) / size.u,
      (uSize * sin + vSize * cos) / size.v
    );
  } else if (mode === "contain") {
    zoom = Math.min(
      uSize / (size.u * cos + size.v * sin),
      vSize / (size.u * sin + size.v * cos)
    );
    zoom = Math.min(zoom, 1);
  } else {
    return 1;
  }
  return Math.min(Math.max(zoom, ZOOM_MIN), ZOOM_MAX);
}

export function domeUvPoint(point, frame) {
  if (!point || !frame) return { u: 0, v: 0 };
  const radiusX = Number(frame.radiusX);
  const radiusZ = Number(frame.radiusZ);
  const height = Number(frame.height);
  const px = Number(point.x) - Number(frame.centerX);
  const pz = Number(point.z) - Number(frame.centerZ);
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(pz) ||
    !Number.isFinite(radiusX) ||
    !Number.isFinite(radiusZ) ||
    !Number.isFinite(height) ||
    radiusX <= 0 ||
    radiusZ <= 0 ||
    height <= 0
  ) {
    return { u: 0, v: 0 };
  }
  const planarRadius = Math.hypot(px, pz);
  if (planarRadius <= 1e-9) return { u: 0, v: 0 };
  const dirU = px / planarRadius;
  const dirV = -pz / planarRadius;
  const nx = px / radiusX;
  const nz = pz / radiusZ;
  const ny = Math.min(
    Math.max((Number(point.y) - Number(frame.baseY)) / height, 0),
    1
  );
  const length = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(length) || length <= 1e-12) return { u: 0, v: 0 };
  const theta = Math.acos(Math.min(Math.max(ny / length, -1), 1));
  const directionRadius =
    1 /
    Math.sqrt((dirU / radiusX) * (dirU / radiusX) + (dirV / radiusZ) * (dirV / radiusZ));
  const radial = theta * directionRadius;
  return { u: radial * dirU, v: radial * dirV };
}

export function imageTextureMatrix(layout, imageAspect, rawTransform = null) {
  const size = imageContainSize(layout, imageAspect);
  if (!size.u || !size.v) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const t = normalizeImageTransform(rawTransform);
  const uSize = Number(layout.uSize);
  const vSize = Number(layout.vSize);
  const centerU = Number.isFinite(Number(layout.centerU)) ? Number(layout.centerU) : 0.5;
  const centerV = Number.isFinite(Number(layout.centerV)) ? Number(layout.centerV) : 0.5;
  const a = size.u * t.zoom * (t.flip_x ? -1 : 1);
  const b = size.v * t.zoom * (t.flip_y ? -1 : 1);
  const qcU = centerU - t.offset_x * uSize;
  const qcV = centerV - t.offset_y * vSize;
  const theta = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const invA = 1 / a;
  const invB = 1 / b;
  const l00 = cos * invA;
  const l01 = sin * invA;
  const l10 = -sin * invB;
  const l11 = cos * invB;
  return [
    l00, l01, 0.5 - l00 * qcU - l01 * qcV,
    l10, l11, 0.5 - l10 * qcU - l11 * qcV,
    0, 0, 1,
  ];
}
