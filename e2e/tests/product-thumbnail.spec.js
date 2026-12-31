const { test, expect } = require("@playwright/test");
const { DEMO_MERCHANT, SAMPLE_GLB, login } = require("./helpers");

test("produit personnalisable : miniature stockée générée une seule fois puis affichée", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const merchantContext = await browser.newContext();
  const publicContext = await browser.newContext();
  const merchantPage = await merchantContext.newPage();
  const publicPage = await publicContext.newPage();
  let productId = null;
  let origin = process.env.E2E_BASE_URL || "http://127.0.0.1:8000";
  const productName = "Produit Miniature E2E " + Date.now();

  try {
    await login(merchantPage, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
    await expect(merchantPage).toHaveURL(/dashboard\.html/);
    origin = new URL(merchantPage.url()).origin;

    const createRes = await merchantContext.request.post(origin + "/api/products", {
      data: {
        nom: productName,
        description: "Produit personnalisable créé par le test E2E miniature.",
        categorie: "Test",
        base_price: 120,
      },
    });
    expect(createRes.status()).toBe(201);
    productId = (await createRes.json()).id;

    const modelRes = await merchantContext.request.post(
      origin + "/api/products/" + productId + "/model",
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
    const firstModelUrl = (await modelRes.json()).model_url;

    await merchantPage.goto("/dashboard.html");
    const listItem = merchantPage.locator(
      '#product-list .product-item[data-product-id="' + productId + '"]'
    );
    await expect(listItem).toBeVisible();
    await listItem.click();
    await expect(merchantPage.locator("#publish-btn")).toHaveText("Publier");

    // Publishing generates the thumbnail client-side once and stores it.
    const firstThumbResponsePromise = merchantPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/thumbnail") &&
        response.request().method() === "POST",
      { timeout: 30_000 }
    );
    const publishResponsePromise = merchantPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId) &&
        response.request().method() === "PATCH"
    );
    await merchantPage.click("#publish-btn");
    const firstThumbResponse = await firstThumbResponsePromise;
    expect(firstThumbResponse.status()).toBe(200);
    const firstThumbUrl = (await firstThumbResponse.json()).thumbnail_url;
    expect(firstThumbUrl).toMatch(
      /^\/api\/uploads\/thumbnails\/[0-9a-f]{32}\.(png|webp)$/
    );
    expect((await publishResponsePromise).status()).toBe(200);
    await expect(merchantPage.locator("#publish-btn")).toHaveText("Dépublier");

    // Catalogue displays the persisted thumbnail without fetching the 3D model.
    const publicRequests = [];
    publicPage.on("request", (request) => publicRequests.push(request.url()));
    await publicPage.goto("/index.html");
    const card = publicPage.locator("#catalog-grid .product-card", { hasText: productName });
    await expect(card).toBeVisible();
    const art = card.locator(".product-art");
    await expect(art).toHaveClass(/has-thumb/);
    await expect(art).not.toHaveAttribute("data-model-url");
    const thumbImg = art.locator("img.product-thumb");
    await expect(thumbImg).toHaveAttribute("src", firstThumbUrl);
    await expect
      .poll(() => thumbImg.evaluate((node) => node.complete && node.naturalWidth > 0))
      .toBe(true);
    const storedKeys = await publicPage.evaluate(() =>
      Object.keys(window.sessionStorage).filter((key) => key.startsWith("forma3d:thumb:"))
    );
    expect(storedKeys).not.toContain("forma3d:thumb:" + firstModelUrl);
    expect(publicRequests.some((url) => url.endsWith(firstModelUrl))).toBe(false);

    const imageRes = await publicContext.request.get(origin + firstThumbUrl);
    expect(imageRes.status()).toBe(200);
    expect(imageRes.headers()["content-type"]).toBe("image/webp");

    // Importing a new model invalidates the old thumbnail and regenerates it once.
    const nextModelResponsePromise = merchantPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/model") &&
        response.request().method() === "POST"
    );
    const nextThumbResponsePromise = merchantPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/thumbnail") &&
        response.request().method() === "POST",
      { timeout: 30_000 }
    );
    await merchantPage.setInputFiles("#model-file", {
      name: "nouveau-modele.glb",
      mimeType: "model/gltf-binary",
      buffer: SAMPLE_GLB,
    });
    await merchantPage.click("#upload-model-btn");
    const nextModelResponse = await nextModelResponsePromise;
    expect(nextModelResponse.status()).toBe(200);
    const secondModelUrl = (await nextModelResponse.json()).model_url;
    const secondThumbResponse = await nextThumbResponsePromise;
    expect(secondThumbResponse.status()).toBe(200);
    const secondThumbUrl = (await secondThumbResponse.json()).thumbnail_url;
    expect(secondThumbUrl).not.toBe(firstThumbUrl);
    await expect(merchantPage.locator("#toast-root")).toContainText("Modèle importé");

    const oldImageRes = await publicContext.request.get(origin + firstThumbUrl);
    expect(oldImageRes.status()).toBe(404);

    publicRequests.length = 0;
    await publicPage.reload();
    const updatedCard = publicPage.locator("#catalog-grid .product-card", {
      hasText: productName,
    });
    await expect(updatedCard).toBeVisible();
    await expect(updatedCard.locator("img.product-thumb")).toHaveAttribute(
      "src",
      secondThumbUrl
    );
    expect(publicRequests.some((url) => url.endsWith(secondModelUrl))).toBe(false);

    // The merchant configures defaults; manual recapture applies them.
    const customizeRes = await merchantContext.request.put(
      origin + "/api/products/" + productId + "/customization",
      {
        data: {
          slots: [
            {
              material_name: "Corps",
              label: "Corps",
              slot_type: "color",
              options: [
                { label: "Vert", value: "#00ff00", price_delta: 0, is_default: true },
              ],
            },
            {
              material_name: "Plaque",
              label: "Plaque",
              slot_type: "color",
              options: [
                { label: "Vert", value: "#00ff00", price_delta: 0, is_default: true },
              ],
            },
            {
              material_name: "Bouton",
              label: "Bouton",
              slot_type: "finish",
              options: [
                {
                  label: "Métallique",
                  value: "metallique",
                  price_delta: 0,
                  is_default: true,
                },
              ],
            },
          ],
        },
      }
    );
    expect(customizeRes.status()).toBe(200);

    await merchantPage.reload();
    await expect(listItem).toBeVisible();
    await listItem.click();
    await expect(merchantPage.locator("#regenerate-thumbnail-btn")).toBeVisible();
    await expect(merchantPage.locator("#model-thumb-img")).toHaveAttribute(
      "src",
      secondThumbUrl
    );
    const recaptureThumbResponsePromise = merchantPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products/" + productId + "/thumbnail") &&
        response.request().method() === "POST",
      { timeout: 30_000 }
    );
    await merchantPage.click("#regenerate-thumbnail-btn");
    const recaptureResponse = await recaptureThumbResponsePromise;
    expect(recaptureResponse.status()).toBe(200);
    const thirdThumbUrl = (await recaptureResponse.json()).thumbnail_url;
    expect(thirdThumbUrl).not.toBe(secondThumbUrl);
    await expect(merchantPage.locator("#model-thumb-img")).toHaveAttribute(
      "src",
      thirdThumbUrl
    );
    const oldSecondImageRes = await publicContext.request.get(origin + secondThumbUrl);
    expect(oldSecondImageRes.status()).toBe(404);
    const thumbStats = await publicPage.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let green = 0;
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 32) continue;
        opaque += 1;
        if (data[i + 1] > data[i] + 20 && data[i + 1] > data[i + 2] + 20) green += 1;
      }
      return { green, opaque };
    }, thirdThumbUrl);
    expect(thumbStats.opaque).toBeGreaterThan(0);
    expect(thumbStats.green / thumbStats.opaque).toBeGreaterThan(0.25);

    publicRequests.length = 0;
    await publicPage.reload();
    const recapturedCard = publicPage.locator("#catalog-grid .product-card", {
      hasText: productName,
    });
    await expect(recapturedCard).toBeVisible();
    await expect(recapturedCard.locator("img.product-thumb")).toHaveAttribute(
      "src",
      thirdThumbUrl
    );
    expect(publicRequests.some((url) => url.endsWith(secondModelUrl))).toBe(false);
  } finally {
    if (productId) {
      await merchantContext.request
        .delete(origin + "/api/products/" + productId)
        .catch(() => {});
    }
    await publicContext.close().catch(() => {});
    await merchantContext.close().catch(() => {});
  }
});
