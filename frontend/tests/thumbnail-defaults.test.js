import { describe, expect, it } from "vitest";
import { defaultSlotOption, resolveThumbnailDefaults } from "../js/thumbnail-defaults.js";

describe("resolveThumbnailDefaults", () => {
  it("uses the default color option", () => {
    const defaults = resolveThumbnailDefaults([
      {
        material_name: "Corps",
        slot_type: "color",
        options: [
          { label: "Rouge", value: "#ff0000", is_default: false },
          { label: "Bleu", value: "#0000ff", is_default: true },
        ],
      },
    ]);
    expect(defaults.get("Corps")).toEqual({ color: "#0000ff" });
  });

  it("falls back to the first option when no default is flagged", () => {
    const slot = {
      material_name: "Plaque",
      slot_type: "color",
      options: [{ label: "Vert", value: "#00ff00", is_default: false }],
    };
    expect(defaultSlotOption(slot)).toEqual(slot.options[0]);
    expect(resolveThumbnailDefaults([slot]).get("Plaque")).toEqual({ color: "#00ff00" });
  });

  it("uses the default finish option", () => {
    const defaults = resolveThumbnailDefaults([
      {
        material_name: "Bouton",
        slot_type: "finish",
        options: [
          { label: "Mat", value: "mat", is_default: false },
          { label: "Métallique", value: "metallique", is_default: true },
        ],
      },
    ]);
    expect(defaults.get("Bouton")).toEqual({ finish: "metallique" });
  });

  it("applies the default color to image slots when colors are proposed", () => {
    const defaults = resolveThumbnailDefaults([
      {
        material_name: "Plaque",
        slot_type: "image",
        options: [{ label: "Blanc", value: "#ffffff", is_default: true }],
        preset_images: [{ id: 1, url: "/api/uploads/presets/x.png" }],
      },
    ]);
    expect(defaults.get("Plaque")).toEqual({ color: "#ffffff" });
  });

  it("ignores image slots without color options and invalid entries", () => {
    const defaults = resolveThumbnailDefaults([
      {
        material_name: "Plaque",
        slot_type: "image",
        options: [],
        preset_images: [{ id: 1, url: "/api/uploads/presets/x.png" }],
      },
      {
        material_name: "",
        slot_type: "color",
        options: [{ value: "#000000", is_default: true }],
      },
      {
        material_name: "Corps",
        slot_type: "color",
        options: [{ value: "pas-une-couleur", is_default: true }],
      },
      null,
    ]);
    expect(defaults.size).toBe(0);
  });

  it("ignores missing slots", () => {
    expect(resolveThumbnailDefaults([]).size).toBe(0);
    expect(resolveThumbnailDefaults(null).size).toBe(0);
  });
});
