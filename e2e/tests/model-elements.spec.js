const fs = require("node:fs");
const { test, expect } = require("@playwright/test");
const { DEMO_MERCHANT, SAMPLE_GLB, login } = require("./helpers");

async function createModelProduct(context, origin, name) {
  const res = await context.request.post(origin + "/api/products", {
    data: {
      nom: name,
      description: "Produit avec elements 3D pour le test E2E.",
      categorie: "Test",
      base_price: 100,
    },
  });
  expect(res.status()).toBe(201);
  const product = await res.json();
  const modelRes = await context.request.post(
    origin + "/api/products/" + product.id + "/model",
    {
      multipart: {
        file: {
          name: "modele.glb",
          mimeType: "model/gltf-binary",
          buffer: SAMPLE_GLB,
        },
      },
    }
  );
  expect(modelRes.status()).toBe(200);
  return product;
}

test("elements 3D : creation marchand, configuration client, partage et export", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const customerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const customerPage = await customerContext.newPage();
  let origin = process.env.E2E_BASE_URL || "http://127.0.0.1:8000";
  let productId = null;

  try {
    await login(page, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
    await expect(page).toHaveURL(/dashboard\.html/);
    origin = new URL(page.url()).origin;

    const product = await createModelProduct(
      context,
      origin,
      "Produit Elements 3D E2E " + Date.now()
    );
    productId = product.id;

    await page.goto("/dashboard.html");
    const listItem = page.locator(
      '#product-list .product-item[data-product-id="' + productId + '"]'
    );
    await expect(listItem).toBeVisible();
    await listItem.click();

    const panel = page.locator("#model-elements-panel");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".model-node-chip")).toHaveCount(3);
    await expect(panel).toContainText("Corps");

    await panel.locator(".model-create > summary").click();
    await panel.locator(".model-new-type").selectOption("text");
    await expect(panel.locator(".model-new-text-size")).toBeVisible();
    await panel.locator(".model-new-label").fill("Gravure E2E");
    await panel.locator(".model-new-anchor").selectOption("Corps");
    await panel.locator(".model-new-max-length").fill("10");
    await panel.locator(".model-new-text-size").fill("0.25");
    await panel.locator(".model-new-text-depth").fill("0.04");
    await panel.locator(".model-new-text-color").evaluate((input) => {
      input.value = "#ffcc00";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await panel.locator(".model-new-text-label").fill("Dore");
    await panel.locator(".model-new-text-price").fill("4");
    const textSlotResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/model-slots") &&
        response.request().method() === "POST"
    );
    await panel.locator("#create-model-slot-btn").click();
    expect((await textSlotResponse).status()).toBe(201);
    const textCard = page.locator('.model-slot-card[data-model-slot-type="text"]');
    await expect(textCard).toHaveCount(1, { timeout: 15000 });
    await expect(textCard.locator(".model-option-row")).toHaveCount(1);

    const panelAfterText = page.locator("#model-elements-panel");
    await panelAfterText.locator(".model-create > summary").click();
    await panelAfterText.locator(".model-new-type").selectOption("part");
    await expect(panelAfterText.locator(".model-new-text-size")).toBeHidden();
    await panelAfterText.locator(".model-new-label").fill("Couvercle E2E");
    await panelAfterText.locator(".model-new-anchor").selectOption("Plaque");
    await panelAfterText.locator(".model-new-replace").selectOption("Bouton");
    await panelAfterText
      .locator('.model-create .model-transform-input[data-transform="position"][data-axis="0"]')
      .fill("0.2");
    const partSlotResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/model-slots") &&
        response.request().method() === "POST"
    );
    await panelAfterText.locator("#create-model-slot-btn").click();
    expect((await partSlotResponse).status()).toBe(201);
    const partCard = page.locator('.model-slot-card[data-model-slot-type="part"]');
    await expect(partCard).toHaveCount(1, { timeout: 15000 });

    await partCard.locator("summary").click();
    await partCard.locator(".model-part-file").setInputFiles({
      name: "variante-bois.glb",
      mimeType: "model/gltf-binary",
      buffer: SAMPLE_GLB,
    });
    await partCard.locator(".model-part-label").fill("Variante bois");
    await partCard.locator(".model-part-price").fill("12");
    await partCard.locator(".model-option-add .model-opt-default").check();
    const partSlotId = await partCard.getAttribute("data-model-slot-id");
    const partUploadResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith(
          "/api/products/" + productId + "/model-slots/" + partSlotId + "/part-options"
        ) && response.request().method() === "POST"
    );
    await partCard.locator(".model-part-upload-btn").click();
    expect((await partUploadResponse).status()).toBe(201);
    await expect(partCard.locator(".model-option-row")).toHaveCount(1, { timeout: 15000 });
    await expect(partCard.locator(".model-option-row .model-opt-default")).toBeChecked();

    const productRes = await context.request.get(origin + "/api/products/" + productId);
    const productData = await productRes.json();
    expect(productData.model_slots).toHaveLength(2);
    const savedPart = productData.model_slots.find((slot) => slot.slot_type === "part");
    expect(savedPart.transform.position[0]).toBeCloseTo(0.2);
    expect(savedPart.options).toHaveLength(1);
    expect(savedPart.options[0].label).toBe("Variante bois");
    expect(savedPart.options[0].is_default).toBe(true);

    const publishRes = await context.request.patch(origin + "/api/products/" + productId, {
      data: { is_published: true },
    });
    expect(publishRes.status()).toBe(200);

    const pageErrors = [];
    customerPage.on("pageerror", (error) => pageErrors.push(error.message));
    await customerPage.goto("/configurator.html?id=" + productId);
    await expect(customerPage.locator(".model-control")).toHaveCount(2, { timeout: 15000 });
    await expect(customerPage.locator("#export-btn")).toBeEnabled({ timeout: 30000 });
    await expect(customerPage.locator("#viewer-status")).toHaveClass(/hidden/);

    const partControl = customerPage.locator(".model-control", {
      has: customerPage.locator(".model-part-option"),
    });
    await expect(partControl.locator(".model-part-option.selected")).toContainText("Variante bois");
    const textControl = customerPage.locator(".model-control", {
      has: customerPage.locator('input[data-action="model-text"]'),
    });
    const initialTotal = await customerPage.locator("#total-price").textContent();
    await textControl.locator('input[data-action="model-text"]').fill("Ete 3D");
    await expect(textControl.locator(".model-text-count")).toHaveText("6 / 10");
    await expect(customerPage.locator("#total-price")).not.toHaveText(initialTotal);

    const configResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/configurations") &&
        response.request().method() === "POST"
    );
    await customerPage.locator("#share-btn").click();
    const configResponse = await configResponsePromise;
    expect(configResponse.status()).toBe(201);
    const config = await configResponse.json();
    const savedPartEntry = config.selections.find(
      (entry) => entry.slot_kind === "model" && entry.slot_type === "part"
    );
    expect(savedPartEntry).toBeTruthy();
    expect(savedPartEntry.label).toBe("Variante bois");
    expect(savedPartEntry.price_delta).toBe(12);
    const savedTextEntry = config.selections.find(
      (entry) => entry.slot_kind === "model" && entry.slot_type === "text"
    );
    expect(savedTextEntry).toBeTruthy();
    expect(savedTextEntry.text).toBe("Ete 3D");
    expect(savedTextEntry.color).toBe("#ffcc00");
    expect(savedTextEntry.price_delta).toBe(4);
    await expect(customerPage.locator("#share-url")).toHaveValue(/share=/);

    const downloadPromise = customerPage.waitForEvent("download", { timeout: 30000 });
    await customerPage.locator("#export-btn").click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    const glb = fs.readFileSync(downloadPath);
    expect(glb.subarray(0, 4).toString()).toBe("glTF");
    const glbText = glb.toString("latin1");
    expect(glbText).toContain("forma3d-text-");
    expect(glbText).toContain("forma3d-part-");
    expect(pageErrors).toEqual([]);
  } finally {
    await customerContext.close().catch(() => {});
    if (productId) {
      await context.request
        .delete(origin + "/api/products/" + productId)
        .catch(() => {});
    }
    await context.close().catch(() => {});
  }
});
