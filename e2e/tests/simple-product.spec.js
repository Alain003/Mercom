const { test, expect } = require("@playwright/test");
const { DEMO_MERCHANT, TEST_PNG, login } = require("./helpers");

test("produit simple : création, médias, fiche publique et commande", async ({ browser }) => {
  const merchantContext = await browser.newContext();
  const publicContext = await browser.newContext();
  const merchantPage = await merchantContext.newPage();
  const publicPage = await publicContext.newPage();
  let productId = null;
  const productName = "Produit Simple E2E " + Date.now();
  const customerEmail = "simple.e2e." + Date.now() + "@example.com";

  try {
    await login(merchantPage, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
    await expect(merchantPage).toHaveURL(/dashboard\.html/);

    await merchantPage.click("#new-product-btn");
    await expect(merchantPage.locator("#new-product-form")).toBeVisible();
    await merchantPage.selectOption("#np-type", "simple");
    await merchantPage.fill("#np-nom", productName);
    await merchantPage.fill("#np-cat", "Test");
    await merchantPage.fill("#np-price", "150");
    await merchantPage.fill("#np-tva", "20");
    await merchantPage.fill("#np-stock", "5");
    await merchantPage.fill("#np-desc", "Produit simple créé par le test E2E.");
    const createResponsePromise = merchantPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/products") && response.request().method() === "POST"
    );
    await merchantPage.click("#np-submit");
    const createResponse = await createResponsePromise;
    expect(createResponse.status()).toBe(201);
    productId = (await createResponse.json()).id;

    await expect(merchantPage.locator("#new-product-form")).toHaveCount(0);
    await expect(merchantPage.locator("#pf-nom")).toHaveValue(productName);
    await expect(merchantPage.locator("#media-panel")).toBeVisible();
    await expect(merchantPage.locator("#model-panel")).toHaveCount(0);
    await expect(merchantPage.locator("#customization-form")).toHaveCount(0);
    const listItem = merchantPage.locator(
      '#product-list .product-item[data-product-id="' + productId + '"]'
    );
    await expect(listItem).toContainText("Produit simple");
    await expect(listItem).toContainText("0 média");

    // Un produit simple sans média ne peut pas être publié.
    await merchantPage.click("#publish-btn");
    await expect(merchantPage.locator("#toast-root")).toContainText("au moins une image");
    await expect(merchantPage.locator("#publish-btn")).toHaveText("Publier");

    // Premier média : devient automatiquement la vignette.
    const upload1Promise = merchantPage.waitForResponse(
      (response) =>
        /\/api\/products\/\d+\/media$/.test(response.url()) &&
        response.request().method() === "POST"
    );
    await merchantPage.setInputFiles("#media-file", {
      name: "photo-1.png",
      mimeType: "image/png",
      buffer: TEST_PNG,
    });
    await merchantPage.click("#upload-media-btn");
    expect((await upload1Promise).status()).toBe(201);
    await expect(merchantPage.locator(".media-item")).toHaveCount(1);
    await expect(
      merchantPage.locator(".media-item.is-thumbnail .media-thumb-badge")
    ).toHaveText("Vignette");
    await expect(listItem).toContainText("1 média");

    // Deuxième média puis choix explicite de la vignette.
    const upload2Promise = merchantPage.waitForResponse(
      (response) =>
        /\/api\/products\/\d+\/media$/.test(response.url()) &&
        response.request().method() === "POST"
    );
    await merchantPage.setInputFiles("#media-file", {
      name: "photo-2.png",
      mimeType: "image/png",
      buffer: TEST_PNG,
    });
    await merchantPage.click("#upload-media-btn");
    expect((await upload2Promise).status()).toBe(201);
    await expect(merchantPage.locator(".media-item")).toHaveCount(2);
    const secondItem = merchantPage.locator(".media-item").nth(1);
    await expect(secondItem.locator(".media-thumb-btn")).toBeVisible();
    const thumbResponsePromise = merchantPage.waitForResponse(
      (response) =>
        /\/api\/products\/\d+\/media\/\d+\/thumbnail$/.test(response.url()) &&
        response.request().method() === "POST"
    );
    await secondItem.locator(".media-thumb-btn").click();
    expect((await thumbResponsePromise).status()).toBe(200);
    await expect(merchantPage.locator(".media-item").nth(1)).toHaveClass(/is-thumbnail/);
    await expect(merchantPage.locator(".media-item").nth(0)).not.toHaveClass(/is-thumbnail/);

    // Publication du produit simple.
    await merchantPage.click("#publish-btn");
    await expect(merchantPage.locator("#publish-btn")).toHaveText("Dépublier");

    // Catalogue public : carte simple avec image de vignette et CTA Commander.
    await publicPage.goto("/index.html");
    const card = publicPage.locator("#catalog-grid .product-card", { hasText: productName });
    await expect(card).toBeVisible();
    await expect(card.locator("img.product-media-thumb")).toBeVisible();
    await expect(card).toContainText("Prix HT");
    const cta = card.getByRole("link", { name: "Commander" });
    await expect(cta).toHaveAttribute("href", "produit.html?id=" + productId);
    await cta.click();
    await expect(publicPage).toHaveURL(new RegExp("produit\\.html\\?id=" + productId));

    // Fiche produit simple : galerie, miniatures, totaux dynamiques.
    await expect(publicPage.locator(".simple-info h1")).toHaveText(productName);
    await expect(publicPage.locator(".simple-desc")).toContainText("test E2E");
    const stageImage = publicPage.locator("#simple-stage img.simple-stage-media");
    await expect(stageImage).toBeVisible();
    await expect(publicPage.locator(".simple-thumb")).toHaveCount(2);
    const initialStageSrc = await stageImage.getAttribute("src");
    await publicPage.locator(".simple-thumb").nth(0).click();
    await expect(publicPage.locator(".simple-thumb").nth(0)).toHaveClass(/is-active/);
    await expect(stageImage).not.toHaveAttribute("src", initialStageSrc);
    const activeStageSrc = await stageImage.getAttribute("src");

    // Visionneuse plein écran : ouverture, navigation synchronisée, fermeture.
    await publicPage.locator(".simple-stage-zoom").click();
    const lightbox = publicPage.locator(".lightbox");
    const lightboxMedia = lightbox.locator(".lightbox-media");
    await expect(lightbox).toBeVisible();
    await expect(lightboxMedia).toHaveAttribute("src", activeStageSrc);
    await expect(lightbox.locator(".lightbox-count")).toHaveText("1 / 2");
    await lightbox.locator(".lightbox-next").click();
    await expect(lightbox.locator(".lightbox-count")).toHaveText("2 / 2");
    await expect(lightboxMedia).not.toHaveAttribute("src", activeStageSrc);
    await expect(publicPage.locator(".simple-thumb").nth(1)).toHaveClass(/is-active/);
    await expect(stageImage).toHaveAttribute("src", await lightboxMedia.getAttribute("src"));
    await publicPage.keyboard.press("Escape");
    await expect(lightbox).toBeHidden();
    await stageImage.click();
    await expect(lightbox).toBeVisible();
    await lightbox.click({ position: { x: 5, y: 5 } });
    await expect(lightbox).toBeHidden();

    await publicPage.fill("#simple-qty", "2");
    await expect(publicPage.locator("#simple-qty-echo")).toHaveText("2");
    await expect(publicPage.locator("#simple-total")).toContainText(/360\s*MGA/);
    await publicPage.fill("#simple-name", "Client Simple E2E");
    await publicPage.fill("#simple-email", customerEmail);
    await publicPage.fill("#simple-message", "Commande de test E2E.");

    const orderPromise = publicPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/orders/simple") &&
        response.request().method() === "POST"
    );
    await publicPage.click("#simple-submit");
    const orderResponse = await orderPromise;
    expect(orderResponse.status()).toBe(201);
    const order = await orderResponse.json();
    expect(order.product_type).toBe("simple");
    expect(order.total_price).toBe(360);

    const confirmation = publicPage.locator(".simple-confirmation");
    await expect(confirmation).toBeVisible();
    await expect(confirmation.locator("h3")).toHaveText("Demande envoyée");
    await expect(confirmation).toContainText(productName);
    await expect(confirmation).toContainText("× 2");
    await expect(confirmation).toContainText(/360\s*MGA/);
    const trackingHref = await confirmation
      .getByRole("link", { name: "Suivre ma demande" })
      .getAttribute("href");
    expect(trackingHref).toContain("mes-demandes.html?token=");
    const pdfHref = await confirmation
      .getByRole("link", { name: "Télécharger le devis PDF" })
      .getAttribute("href");
    expect(pdfHref).toContain("/api/orders/track/");
    const pdfResponse = await publicPage.request.get(new URL(pdfHref, publicPage.url()).toString());
    expect(pdfResponse.status()).toBe(200);
    expect(pdfResponse.headers()["content-type"]).toContain("application/pdf");
    expect((await pdfResponse.body()).subarray(0, 4).toString()).toBe("%PDF");

    // Suivi public : le lien mène vers la fiche produit simple, pas le configurateur.
    await publicPage.goto(trackingHref);
    const clientOrder = publicPage.locator(".client-order-card");
    await expect(clientOrder).toBeVisible();
    await expect(clientOrder).toContainText(productName);
    await expect(clientOrder.getByRole("link", { name: "Voir le produit" })).toHaveAttribute(
      "href",
      "produit.html?id=" + productId
    );

    // Espace commerçant : la demande est visible et son lien pointe vers produit.html.
    await merchantPage.click("#tab-orders");
    await merchantPage.fill("#orders-search", customerEmail);
    const merchantOrder = merchantPage.locator("#orders-list .order-card", {
      hasText: productName,
    });
    await expect(merchantOrder).toBeVisible();
    await expect(merchantOrder.getByRole("link", { name: "Voir le produit" })).toHaveAttribute(
      "href",
      "produit.html?id=" + productId
    );
  } finally {
    if (productId) {
      const origin = merchantPage.url().startsWith("http")
        ? new URL(merchantPage.url()).origin
        : process.env.E2E_BASE_URL || "http://127.0.0.1:8000";
      await merchantContext.request.delete(origin + "/api/products/" + productId).catch(() => {});
    }
    await publicContext.close().catch(() => {});
    await merchantContext.close().catch(() => {});
  }
});
