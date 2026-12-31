export const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
export const MAX_VIDEO_SIZE = 30 * 1024 * 1024;
export const MAX_MEDIA_FILES = 12;

const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp)$/i;
const VIDEO_EXTENSIONS = /\.(mp4|webm)$/i;
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/webm"]);

export function mediaFileKind(file) {
  const name = String((file && file.name) || "");
  const type = String((file && file.type) || "").toLowerCase();
  if (IMAGE_MIMES.has(type) || IMAGE_EXTENSIONS.test(name)) return "image";
  if (VIDEO_MIMES.has(type) || VIDEO_EXTENSIONS.test(name)) return "video";
  return null;
}

export function validateUploadFile(file, { kind = "media" } = {}) {
  if (!file) return "Fichier introuvable";
  const mediaKind = mediaFileKind(file);
  if (kind === "preset") {
    if (mediaKind !== "image") {
      return "Format d'image non pris en charge (PNG, JPEG ou WebP)";
    }
    if (file.size > MAX_IMAGE_SIZE) return "Image trop volumineuse (5 Mo maximum)";
    return "";
  }
  if (!mediaKind) {
    return "Format non pris en charge (PNG, JPEG, WebP, MP4 ou WebM)";
  }
  if (mediaKind === "image" && file.size > MAX_IMAGE_SIZE) {
    return "Image trop volumineuse (5 Mo maximum)";
  }
  if (mediaKind === "video" && file.size > MAX_VIDEO_SIZE) {
    return "Vidéo trop volumineuse (30 Mo maximum)";
  }
  return "";
}

export function buildUploadQueue(files, { kind = "media", remaining = Infinity } = {}) {
  const accepted = [];
  const rejected = [];
  const list = Array.from(files || []);
  let slots = Number.isFinite(Number(remaining))
    ? Math.max(0, Math.trunc(Number(remaining)))
    : Infinity;
  if (kind === "media" && !Number.isFinite(slots)) slots = MAX_MEDIA_FILES;
  for (const file of list) {
    const name = String((file && file.name) || "fichier");
    const reason = validateUploadFile(file, { kind });
    if (reason) {
      rejected.push({ name, reason });
      continue;
    }
    if (kind === "media" && slots <= 0) {
      rejected.push({
        name,
        reason: "Limite de " + MAX_MEDIA_FILES + " médias atteinte",
      });
      continue;
    }
    accepted.push(file);
    if (kind === "media") slots -= 1;
  }
  return { accepted, rejected };
}

export async function runUploadQueue(files, uploadFn, { onProgress } = {}) {
  const list = Array.from(files || []);
  const succeeded = [];
  const failed = [];
  let current = 0;
  for (const file of list) {
    current += 1;
    if (typeof onProgress === "function") {
      onProgress({ current, total: list.length, file });
    }
    try {
      const result = await uploadFn(file);
      succeeded.push({ file, result });
    } catch (err) {
      const status = Number(err && err.status);
      failed.push({ file, error: err });
      if (status === 401) {
        return { succeeded, failed, aborted: true };
      }
    }
  }
  return { succeeded, failed, aborted: false };
}

export function labelFromFilename(name) {
  const base = String(name || "")
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "")
    .trim();
  return (base || "Image prédéfinie").slice(0, 80);
}

export function summarizeUploadResult(result) {
  const succeeded = Array.isArray(result && result.succeeded) ? result.succeeded.length : 0;
  const failed = Array.isArray(result && result.failed) ? result.failed : [];
  const parts = [succeeded + " fichier" + (succeeded > 1 ? "s" : "") + " importé" + (succeeded > 1 ? "s" : "")];
  if (failed.length) {
    parts.push(failed.length + " échec" + (failed.length > 1 ? "s" : ""));
  }
  return parts.join(", ");
}
