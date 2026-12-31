import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import {
  DEFAULT_MODEL_TRANSFORM,
  defaultModelOption,
  modelEntriesFromSelections,
  modelSelectionDelta,
  modelSelectionsPayload,
  modelTransformMatrix,
  normalizeModelText,
  normalizeModelTransform,
} from "../js/model-elements.js";

const slots = [
  {
    id: 1,
    slot_type: "part",
    label: "Couvercle",
    anchor_name: "Anchor_Cover",
    replace_node_name: "Cover_Original",
    transform: { position: [1, 2, 3], rotation: [0, 90, 0], scale: [2, 2, 2] },
    options: [
      { id: 10, label: "Rouge", url: "/rouge.glb", price_delta: 5, is_default: true },
      { id: 11, label: "Bleu", url: "/bleu.glb", price_delta: 8 },
    ],
  },
  {
    id: 2,
    slot_type: "text",
    label: "Gravure",
    anchor_name: "Anchor_Text",
    replace_node_name: "",
    transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    max_length: 5,
    text_size: 0.4,
    text_depth: 0.1,
    options: [
      { id: 20, label: "Blanc", value: "#ffffff", price_delta: 2, is_default: true },
      { id: 21, label: "Rouge", value: "#ff0000", price_delta: 3 },
    ],
  },
];

describe("normalizeModelTransform", () => {
  it("renvoie les valeurs par défaut pour une entrée vide", () => {
    expect(normalizeModelTransform()).toEqual(DEFAULT_MODEL_TRANSFORM);
    expect(normalizeModelTransform(null)).toEqual(DEFAULT_MODEL_TRANSFORM);
  });

  it("borne position, rotation et échelle", () => {
    const result = normalizeModelTransform({
      position: [500, -500, "x"],
      rotation: [-720, 45, 120],
      scale: [0, 200, 1.5],
    });
    expect(result).toEqual({
      position: [100, -100, 0],
      rotation: [-360, 45, 120],
      scale: [0.001, 100, 1.5],
    });
  });
});

describe("modelTransformMatrix", () => {
  it("applique translation, échelle et rotation en degrés", () => {
    const matrix = modelTransformMatrix({
      position: [1, 2, 3],
      rotation: [0, 0, 90],
      scale: [2, 2, 2],
    });
    expect(matrix.elements[12]).toBeCloseTo(1);
    expect(matrix.elements[13]).toBeCloseTo(2);
    expect(matrix.elements[14]).toBeCloseTo(3);
    const rotated = new Vector3(2, 0, 0).transformDirection(matrix);
    expect(rotated.x).toBeCloseTo(0);
    expect(rotated.y).toBeCloseTo(1);
    expect(rotated.z).toBeCloseTo(0);
  });
});

describe("defaultModelOption", () => {
  it("privilégie l'option marquée par défaut", () => {
    expect(defaultModelOption(slots[0]).id).toBe(10);
  });

  it("retombe sur la première option puis null", () => {
    expect(defaultModelOption({ options: [{ id: 3 }] }).id).toBe(3);
    expect(defaultModelOption({ options: [] })).toBeNull();
    expect(defaultModelOption(null)).toBeNull();
  });
});

describe("normalizeModelText", () => {
  it("nettoie et tronque par points de code", () => {
    expect(normalizeModelText("  Bonjour  ", 5)).toBe("Bonjo");
    expect(normalizeModelText("Été😀œ", 4)).toBe("Été😀");
    expect(normalizeModelText("   ")).toBe("");
    expect(normalizeModelText(null)).toBe("");
  });
});

describe("modelEntriesFromSelections", () => {
  it("construit les entrées par défaut sans texte vide", () => {
    const entries = modelEntriesFromSelections(slots, {});
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      slot_id: 1,
      slot_kind: "model",
      slot_type: "part",
      slot_label: "Couvercle",
      anchor_name: "Anchor_Cover",
      replace_node_name: "Cover_Original",
      option_id: 10,
      label: "Rouge",
      url: "/rouge.glb",
      price_delta: 5,
    });
    expect(entries[0].transform).toEqual(slots[0].transform);
  });

  it("respecte les options et textes choisis", () => {
    const selections = {
      1: { option_id: 11 },
      2: { option_id: 21, text: "  Bonjour le monde " },
    };
    const entries = modelEntriesFromSelections(slots, selections);
    expect(entries).toHaveLength(2);
    expect(entries[0].option_id).toBe(11);
    expect(entries[0].url).toBe("/bleu.glb");
    expect(entries[1]).toMatchObject({
      slot_id: 2,
      slot_type: "text",
      option_id: 21,
      label: "Rouge",
      value: "#ff0000",
      color: "#ff0000",
      text: "Bonjo",
      max_length: 5,
      text_size: 0.4,
      text_depth: 0.1,
      price_delta: 3,
    });
  });

  it("ignore les emplacements sans option ou sans ancre", () => {
    const entries = modelEntriesFromSelections(
      [
        { id: 1, slot_type: "part", anchor_name: "", options: slots[0].options },
        { id: 2, slot_type: "part", anchor_name: "A", options: [] },
        { id: 3, slot_type: "text", anchor_name: "B", options: slots[1].options },
      ],
      {}
    );
    expect(entries).toEqual([]);
  });

  it("retombe sur l'option par défaut si l'identifiant est inconnu", () => {
    const entries = modelEntriesFromSelections(slots, { 1: { option_id: 999 } });
    expect(entries[0].option_id).toBe(10);
  });
});

describe("modelSelectionsPayload", () => {
  it("envoie une sélection par emplacement", () => {
    const payload = modelSelectionsPayload(slots, {
      1: { option_id: 11 },
      2: { option_id: 21, text: "Coucou" },
    });
    expect(payload).toEqual({
      "1": { option_id: 11 },
      "2": { option_id: 21, text: "Coucou" },
    });
  });

  it("conserve le texte vide pour permettre son effacement", () => {
    const payload = modelSelectionsPayload(slots, { 2: { text: "" } });
    expect(payload).toEqual({
      "1": { option_id: 10 },
      "2": { option_id: 20, text: "" },
    });
  });
});

describe("modelSelectionDelta", () => {
  it("additionne les suppléments des entrées réellement affichées", () => {
    expect(modelSelectionDelta(slots, {})).toBe(5);
    expect(
      modelSelectionDelta(slots, {
        1: { option_id: 11 },
        2: { option_id: 21, text: "Coucou" },
      })
    ).toBe(11);
  });
});
