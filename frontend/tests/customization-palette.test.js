import { describe, expect, it } from "vitest";
import {
  buildPalette,
  canPastePalette,
  duplicateOption,
  ensureSingleDefault,
  normalizeHexColor,
  parsePalette,
  sanitizeOptions,
} from "../js/customization-palette.js";

describe("customization palette", () => {
  it("normalise une couleur hexadécimale valide et rejette les valeurs invalides", () => {
    expect(normalizeHexColor(" #AABBCC ")).toBe("#aabbcc");
    expect(normalizeHexColor("aabbcc")).toBeNull();
    expect(normalizeHexColor("#12345")).toBeNull();
    expect(normalizeHexColor("")).toBeNull();
  });

  it("nettoie les options et ignore les valeurs invalides", () => {
    const options = sanitizeOptions(
      [
        { label: " Rouge ", value: "#FF0000", price_delta: "1500", is_default: true },
        { label: "Invalide", value: "rouge", price_delta: 0 },
        { label: "", value: "#00ff00", price_delta: 0 },
      ],
      "color"
    );
    expect(options).toEqual([
      { label: "Rouge", value: "#ff0000", price_delta: 1500, is_default: true },
    ]);
  });

  it("garantit une seule option par défaut", () => {
    const options = ensureSingleDefault([
      { label: "A", value: "#111111", price_delta: 0, is_default: true },
      { label: "B", value: "#222222", price_delta: 0, is_default: true },
      { label: "C", value: "#333333", price_delta: 0, is_default: false },
    ]);
    expect(options.map((option) => option.is_default)).toEqual([true, false, false]);
    const fallback = ensureSingleDefault([
      { label: "A", value: "#111111", price_delta: 0, is_default: false },
      { label: "B", value: "#222222", price_delta: 0, is_default: false },
    ]);
    expect(fallback.map((option) => option.is_default)).toEqual([true, false]);
  });

  it("construit une palette sérialisable pour les couleurs et les finitions", () => {
    const colorPalette = buildPalette("color", [
      { label: "Bleu", value: "#4f8cff", price_delta: 0 },
      { label: "Rouge", value: "#ff0000", price_delta: 2000, is_default: true },
    ]);
    expect(colorPalette).toEqual({
      v: 1,
      slot_type: "color",
      options: [
        { label: "Bleu", value: "#4f8cff", price_delta: 0, is_default: false },
        { label: "Rouge", value: "#ff0000", price_delta: 2000, is_default: true },
      ],
    });
    const finishPalette = buildPalette("finish", [
      { label: "Mat", value: "mat", price_delta: 0 },
      { label: "Inconnu", value: "brillance", price_delta: 0 },
    ]);
    expect(finishPalette.options).toEqual([
      { label: "Mat", value: "mat", price_delta: 0, is_default: true },
    ]);
  });

  it("relit une palette stockée et refuse les données corrompues", () => {
    const raw = JSON.stringify({
      v: 1,
      slot_type: "color",
      options: [{ label: "Vert", value: "#00ff00" }],
    });
    expect(parsePalette(raw)).toEqual({
      v: 1,
      slot_type: "color",
      options: [{ label: "Vert", value: "#00ff00", price_delta: 0, is_default: true }],
    });
    expect(parsePalette("{pas du json")).toBeNull();
    expect(parsePalette(JSON.stringify({ v: 2, slot_type: "color", options: [] }))).toBeNull();
    expect(buildPalette("color", [])).toBeNull();
  });

  it("vérifie la compatibilité avant de coller une palette", () => {
    const colorPalette = buildPalette("color", [{ label: "Bleu", value: "#4f8cff" }]);
    const finishPalette = buildPalette("finish", [{ label: "Mat", value: "mat" }]);
    expect(canPastePalette(colorPalette, "color")).toBe(true);
    expect(canPastePalette(finishPalette, "finish")).toBe(true);
    expect(canPastePalette(colorPalette, "finish")).toBe(false);
    expect(canPastePalette(null, "color")).toBe(false);
  });

  it("duplique une option sans conserver le statut par défaut", () => {
    expect(
      duplicateOption(
        { label: "Rouge", value: "#FF0000", price_delta: 1000, is_default: true },
        "color"
      )
    ).toEqual({
      label: "Rouge",
      value: "#ff0000",
      price_delta: 1000,
      is_default: false,
    });
    expect(duplicateOption({ label: "Invalide", value: "#abc" }, "color")).toBeNull();
  });
});
