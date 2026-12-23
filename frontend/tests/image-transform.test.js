import { describe, expect, it } from "vitest";
import {
  DEFAULT_IMAGE_TRANSFORM,
  domeUvPoint,
  imageAspectOf,
  imageContainSize,
  imageFitZoom,
  imageTextureMatrix,
  normalizeImageTransform,
} from "../js/image-transform.js";

describe("normalizeImageTransform", () => {
  it("renvoie les valeurs par défaut pour une entrée vide", () => {
    expect(normalizeImageTransform()).toEqual(DEFAULT_IMAGE_TRANSFORM);
  });

  it("borne zoom, offsets et rotation", () => {
    expect(
      normalizeImageTransform({
        zoom: 99,
        offset_x: -4,
        offset_y: 3,
        rotation: 720,
        flip_x: "true",
        flip_y: 1,
      })
    ).toEqual({
      zoom: 6,
      offset_x: -0.5,
      offset_y: 0.5,
      rotation: 180,
      flip_x: true,
      flip_y: true,
    });
  });

  it("ignore les valeurs non finies", () => {
    const result = normalizeImageTransform({
      zoom: "abc",
      offset_x: null,
      rotation: Number.NaN,
    });
    expect(result.zoom).toBe(1);
    expect(result.offset_x).toBe(0);
    expect(result.rotation).toBe(-90);
  });
});

describe("dimensions d'image", () => {
  it("calcule le ratio d'une image", () => {
    expect(imageAspectOf({ naturalWidth: 800, naturalHeight: 400 })).toBe(2);
    expect(imageAspectOf(null)).toBe(1);
  });

  it("ajuste l'image dans la surface (contain)", () => {
    const layout = { uSize: 1, vSize: 0.5 };
    expect(imageContainSize(layout, 2)).toEqual({ u: 1, v: 0.5 });
    expect(imageContainSize(layout, 0.5)).toEqual({ u: 0.25, v: 0.5 });
    expect(imageContainSize({ uSize: 0, vSize: 1 }, 1)).toEqual({ u: 0, v: 0 });
  });

  it("calcule le zoom ajuster / remplir", () => {
    const layout = { uSize: 2, vSize: 0.5 };
    const contain = imageFitZoom(layout, 1, "contain", 0);
    expect(contain).toBeCloseTo(1, 5);
    const cover = imageFitZoom(layout, 1, "cover", 0);
    expect(cover).toBeCloseTo(4, 5);
    expect(imageFitZoom(layout, 1, "cover", 90)).toBeCloseTo(4, 5);
    expect(imageFitZoom(layout, 1, "inconnu", 0)).toBe(1);
  });
});

describe("projection dôme", () => {
  it("projette le sommet au centre et les côtés sur le rayon", () => {
    const frame = {
      centerX: 0,
      centerZ: 0,
      baseY: 0,
      height: 2,
      radiusX: 1,
      radiusZ: 1,
    };
    expect(domeUvPoint({ x: 0, y: 2, z: 0 }, frame)).toEqual({ u: 0, v: 0 });
    const side = domeUvPoint({ x: 1, y: 0, z: 0 }, frame);
    expect(side.u).toBeCloseTo(Math.PI / 2, 5);
    expect(side.v).toBeCloseTo(0, 5);
  });

  it("renvoie zéro pour une frame invalide", () => {
    expect(domeUvPoint({ x: 0, y: 0, z: 0 }, null)).toEqual({ u: 0, v: 0 });
  });
});

describe("matrice de texture", () => {
  it("retourne l'identité sans surface exploitable", () => {
    expect(imageTextureMatrix({ uSize: 0, vSize: 0 }, 1)).toEqual([
      1, 0, 0, 0, 1, 0, 0, 0, 1,
    ]);
  });

  it("projette le centre de l'image sur le centre de la surface", () => {
    const layout = { uSize: 1, vSize: 1, centerU: 0.5, centerV: 0.5 };
    const matrix = imageTextureMatrix(layout, 1, {
      zoom: 1,
      offset_x: 0,
      offset_y: 0,
      rotation: 0,
      flip_x: false,
      flip_y: false,
    });
    const u = matrix[0] * 0.5 + matrix[1] * 0.5 + matrix[2];
    const v = matrix[3] * 0.5 + matrix[4] * 0.5 + matrix[5];
    expect(u).toBeCloseTo(0.5, 5);
    expect(v).toBeCloseTo(0.5, 5);
  });

  it("déplace l'image selon les offsets", () => {
    const layout = { uSize: 1, vSize: 1, centerU: 0.5, centerV: 0.5 };
    const matrix = imageTextureMatrix(layout, 1, {
      zoom: 1,
      offset_x: 0.25,
      offset_y: -0.1,
      rotation: 0,
      flip_x: false,
      flip_y: false,
    });
    expect(matrix[0] * 0.5 + matrix[1] * 0.5 + matrix[2]).toBeCloseTo(0.75, 5);
    expect(matrix[3] * 0.5 + matrix[4] * 0.5 + matrix[5]).toBeCloseTo(0.4, 5);
  });
});
