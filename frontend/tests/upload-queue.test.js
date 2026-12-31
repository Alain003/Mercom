import { describe, expect, it, vi } from "vitest";
import {
  MAX_IMAGE_SIZE,
  MAX_VIDEO_SIZE,
  buildUploadQueue,
  labelFromFilename,
  mediaFileKind,
  runUploadQueue,
  summarizeUploadResult,
} from "../js/upload-queue.js";

function file(name, type, size = 10) {
  return { name, type, size };
}

describe("validateUploadFile via buildUploadQueue", () => {
  it("accepts and classifies media images and videos", () => {
    const image = file("photo.png", "image/png");
    const video = file("clip.mp4", "video/mp4");
    expect(mediaFileKind(image)).toBe("image");
    expect(mediaFileKind(video)).toBe("video");
    const queue = buildUploadQueue([image, video], { remaining: 12 });
    expect(queue.accepted).toEqual([image, video]);
    expect(queue.rejected).toEqual([]);
  });

  it("rejects unsupported, oversized and surplus files with reasons", () => {
    const valid = file("photo.webp", "image/webp");
    const invalid = file("notes.txt", "text/plain");
    const hugeImage = file("huge.png", "image/png", MAX_IMAGE_SIZE + 1);
    const hugeVideo = file("huge.mp4", "video/mp4", MAX_VIDEO_SIZE + 1);
    const queue = buildUploadQueue([valid, invalid, hugeImage, hugeVideo], {
      remaining: 1,
    });
    expect(queue.accepted).toEqual([valid]);
    expect(queue.rejected.map((item) => item.name)).toEqual([
      "notes.txt",
      "huge.png",
      "huge.mp4",
    ]);
    expect(queue.rejected[1].reason).toContain("5 Mo");
    expect(queue.rejected[2].reason).toContain("30 Mo");
  });

  it("enforces the 12 media limit and reports excess files", () => {
    const files = Array.from({ length: 14 }, (_, index) =>
      file("image-" + index + ".jpg", "image/jpeg")
    );
    const queue = buildUploadQueue(files, { remaining: 12 });
    expect(queue.accepted).toHaveLength(12);
    expect(queue.rejected).toHaveLength(2);
    expect(queue.rejected[0].reason).toContain("12");
  });

  it("rejects videos for preset images and accepts images", () => {
    const queue = buildUploadQueue(
      [file("preset.png", "image/png"), file("clip.mp4", "video/mp4")],
      { kind: "preset" }
    );
    expect(queue.accepted.map((item) => item.name)).toEqual(["preset.png"]);
    expect(queue.rejected[0].name).toBe("clip.mp4");
  });
});

describe("runUploadQueue", () => {
  it("uploads sequentially, reports progress and keeps going after an error", async () => {
    const order = [];
    const progress = [];
    const files = [file("a.png", "image/png"), file("b.png", "image/png"), file("c.png", "image/png")];
    const result = await runUploadQueue(
      files,
      async (current) => {
        order.push(current.name);
        if (current.name === "b.png") throw new Error("échec");
        return current.name;
      },
      { onProgress: (state) => progress.push(state.current + "/" + state.total) }
    );
    expect(order).toEqual(["a.png", "b.png", "c.png"]);
    expect(progress).toEqual(["1/3", "2/3", "3/3"]);
    expect(result.succeeded).toHaveLength(2);
    expect(result.failed).toHaveLength(1);
    expect(result.aborted).toBe(false);
    expect(summarizeUploadResult(result)).toContain("2 fichiers importés");
    expect(summarizeUploadResult(result)).toContain("1 échec");
  });

  it("stops immediately on an authentication error", async () => {
    const upload = vi.fn(async () => {
      const error = new Error("non authentifié");
      error.status = 401;
      throw error;
    });
    const result = await runUploadQueue(
      [file("a.png", "image/png"), file("b.png", "image/png")],
      upload
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.aborted).toBe(true);
  });
});

describe("labelFromFilename", () => {
  it("derives a clean label from the filename", () => {
    expect(labelFromFilename("C:\\fakepath\\Mon logo final.PNG")).toBe("Mon logo final");
    expect(labelFromFilename("")).toBe("Image prédéfinie");
  });
});
