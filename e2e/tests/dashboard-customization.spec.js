const { test, expect } = require("@playwright/test");
const { DEMO_MERCHANT, SAMPLE_GLB, login } = require("./helpers");

async function createProduct(context, origin, name) {
  const res = await context.request.post(origin + "/api/products", {
    data: {
      nom: name,
      description: "Produit personnalisable pour le test E2E du dashboard.",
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

test("dashboard : palette, duplication, accordéon et sauvegardes sans rechargement", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 620 } });
  const page = await context.newPage();
  let origin = process.env.E2E_BASE_URL || "http://127.0.0.1:8000";
  let productId = null;
  const productName = "Produit Dashboard E2E " + Date.now();

  try {
    await login(page, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
    await expect(page).toHaveURL(/dashboard\.html/);
    origin = new URL(page.url()).origin;
    try {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    } catch (err) {
      /* permissions presse-papiers optionnelles */
    }

    const product = await createProduct(context, origin, productName);
    productId = product.id;

    await page.goto("/dashboard.html");
    const listItem = page.locator(
      '#product-list .product-item[data-product-id="' + productId + '"]'
    );
    await expect(listItem).toBeVisible();
    await listItem.click();
    await expect(page.locator("#customization-panel")).toBeVisible();
    await expect(page.locator(".editor-card")).toHaveCount(3);

    const corps = page.locator('.editor-card[data-material="Corps"]');
    const plaque = page.locator('.editor-card[data-material="Plaque"]');
    const bouton = page.locator('.editor-card[data-material="Bouton"]');

    await expect(corps).toHaveClass(/is-collapsed/);
    await expect(corps.locator(".editor-toggle")).toBeDisabled();
    await expect(corps.locator(".editor-body")).toBeHidden();

    await corps.locator(".slot-enabled").check();
    await expect(corps).toHaveClass(/is-expanded/);
    await expect(corps.locator(".editor-body")).toBeVisible();
    await expect(corps.locator(".editor-toggle")).toBeEnabled();
    await expect(corps.locator(".editor-summary-text")).toContainText("Couleur");

    const firstColorRow = corps.locator(".type-color .option-row").first();
    await expect(firstColorRow.locator(".opt-hex")).toHaveValue("#4f8cff");
    await firstColorRow.locator(".opt-hex").fill("#ff8800");
    await expect(firstColorRow.locator('input[type="color"].opt-value')).toHaveValue(
      "#ff8800"
    );
    await firstColorRow.locator(".copy-hex-btn").click();
    await expect(page.locator("#toast-root")).toContainText("#ff8800");
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe("#ff8800");

    await firstColorRow.locator(".duplicate-option-btn").click();
    await expect(corps.locator(".type-color .option-row")).toHaveCount(2);
    await expect(corps.locator(".type-color .option-row").nth(1).locator(".opt-hex")).toHaveValue(
      "#ff8800"
    );
    await expect(corps.locator(".type-color .opt-default:checked")).toHaveCount(1);

    await corps.locator(".type-color .copy-palette-btn").click();
    await expect(page.locator("#toast-root")).toContainText("Palette copiée");
    const storedPalette = await page.evaluate(() =>
      window.localStorage.getItem("forma3d:customization-palette")
    );
    expect(JSON.parse(storedPalette).options).toHaveLength(2);
    await expect(bouton.locator(".type-finish .paste-palette-btn")).toBeDisabled();

    await plaque.locator(".slot-enabled").check();
    await expect(plaque).toHaveClass(/is-expanded/);
    await expect(plaque.locator(".type-color .paste-palette-btn")).toBeEnabled();
    page.once("dialog", (dialog) => dialog.accept());
    await plaque.locator(".type-color .paste-palette-btn").click();
    await expect(plaque.locator(".type-color .option-row")).toHaveCount(2);
    await expect(plaque.locator(".type-color .option-row").nth(1).locator(".opt-hex")).toHaveValue(
      "#ff8800"
    );

    await plaque.locator(".editor-toggle").click();
    await expect(plaque).toHaveClass(/is-collapsed/);
    await expect(plaque.locator(".editor-body")).toBeHidden();
    await page.locator('.surface-chip[data-surface-jump="Plaque"]').click();
    await expect(plaque).toHaveClass(/is-expanded/);
    await expect(plaque.locator(".editor-body")).toBeVisible();
    await page.locator('[data-action="expand-all"]').click();
    await expect(page.locator(".editor-card.is-expanded")).toHaveCount(2);
    await page.locator('[data-action="collapse-all"]').click();
    await expect(page.locator(".editor-card.is-expanded")).toHaveCount(0);
    await corps.locator(".editor-toggle").click();
    await expect(corps).toHaveClass(/is-expanded/);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator("#save-custom-btn").scrollIntoViewIfNeeded();
    const beforeSaveScroll = await page.evaluate(() => window.scrollY);
    expect(beforeSaveScroll).toBeGreaterThan(0);
    const customizationReloads = [];
    page.on("request", (request) => {
      if (
        request.method() === "GET" &&
        (request.url().endsWith("/api/products/mine") ||
          request.url().endsWith("/api/products/" + productId))
      ) {
        customizationReloads.push(request.url());
      }
    });
    const putPromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/customization") &&
        response.request().method() === "PUT"
    );
    await page.locator("#save-custom-btn").click();
    expect((await putPromise).status()).toBe(200);
    await expect(page.locator("#toast-root")).toContainText("Personnalisation enregistrée");
    expect(customizationReloads).toEqual([]);
    await expect(corps).toHaveClass(/is-expanded/);
    await expect(page.locator(".editor-card.is-expanded")).toHaveCount(1);
    await expect(corps.locator(".type-color .option-row")).toHaveCount(2);
    const afterSaveScroll = await page.evaluate(() => window.scrollY);
    expect(Math.abs(afterSaveScroll - beforeSaveScroll)).toBeLessThan(120);

    const infoReloads = [];
    page.on("request", (request) => {
      if (
        request.method() === "GET" &&
        (request.url().endsWith("/api/products/mine") ||
          request.url().endsWith("/api/products/" + productId))
      ) {
        infoReloads.push(request.url());
      }
    });
    const updatedName = productName + " modifié";
    await page.locator("#pf-nom").fill(updatedName);
    const patchPromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId) &&
        response.request().method() === "PATCH"
    );
    await page.locator("#save-info-btn").click();
    expect((await patchPromise).status()).toBe(200);
    await expect(page.locator("#toast-root")).toContainText("Produit enregistré");
    await expect(listItem.locator(".product-item-name")).toContainText(updatedName);
    expect(infoReloads).toEqual([]);
  } finally {
    if (productId) {
      await context.request
        .delete(origin + "/api/products/" + productId)
        .catch(() => {});
    }
    await context.close();
  }
});

test("dashboard : sélection rapide de produits sans écrasement par une réponse obsolète", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  let origin = process.env.E2E_BASE_URL || "http://127.0.0.1:8000";
  const productIds = [];

  try {
    await login(page, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
    await expect(page).toHaveURL(/dashboard\.html/);
    origin = new URL(page.url()).origin;

    const suffix = Date.now();
    const first = await createProduct(context, origin, "Produit Sélection A " + suffix);
    const second = await createProduct(context, origin, "Produit Sélection B " + suffix);
    productIds.push(first.id, second.id);

    await page.route("**/api/products/" + first.id, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });

    await page.goto("/dashboard.html");
    const firstItem = page.locator(
      '#product-list .product-item[data-product-id="' + first.id + '"]'
    );
    const secondItem = page.locator(
      '#product-list .product-item[data-product-id="' + second.id + '"]'
    );
    await expect(firstItem).toBeVisible();
    await expect(secondItem).toBeVisible();

    await firstItem.click();
    await page.waitForTimeout(60);
    await secondItem.click();

    await expect(page.locator("#pf-nom")).toHaveValue(second.nom);
    await expect(page.locator("#customization-panel")).toBeVisible();
    await expect(page.locator(".editor-card")).toHaveCount(3);
    await page.waitForTimeout(800);
    await expect(page.locator("#pf-nom")).toHaveValue(second.nom);
    await expect(page.locator(".editor-card")).toHaveCount(3);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    for (const id of productIds) {
      await context.request.delete(origin + "/api/products/" + id).catch(() => {});
    }
    await context.close();
  }
});
