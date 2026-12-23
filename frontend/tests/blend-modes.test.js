import { describe, expect, it } from "vitest";
import {
  BLEND_MODES,
  blendModeLabel,
  canvasBlendOperation,
  cssBlendMode,
  normalizeBlendMode,
} from "../js/blend-modes.js";

describe("modes de fusion", () => {
  it("normalise les valeurs connues", () => {
    expect(normalizeBlendMode("multiply")).toBe("multiply");
    expect(normalizeBlendMode("  SCREEN ")).toBe("screen");
    expect(normalizeBlendMode("Soft-Light")).toBe("soft-light");
  });

  it("retombe sur normal pour les valeurs invalides", () => {
    expect(normalizeBlendMode("")).toBe("normal");
    expect(normalizeBlendMode(null)).toBe("normal");
    expect(normalizeBlendMode("burn")).toBe("normal");
    expect(normalizeBlendMode(42)).toBe("normal");
  });

  it("expose les opérations Canvas et CSS correspondantes", () => {
    expect(canvasBlendOperation("normal")).toBe("source-over");
    expect(canvasBlendOperation("multiply")).toBe("multiply");
    expect(canvasBlendOperation("invalide")).toBe("source-over");
    expect(cssBlendMode("soft-light")).toBe("soft-light");
    expect(cssBlendMode("invalide")).toBe("normal");
    expect(blendModeLabel("difference")).toBe("Différence");
  });

  it("garantit un mode de fusion par entrée", () => {
    const values = BLEND_MODES.map((mode) => mode.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values[0]).toBe("normal");
    expect(values).toContain("multiply");
    expect(values).toContain("difference");
  });
});
