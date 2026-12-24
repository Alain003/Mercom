const fs = require("node:fs");
const { test, expect } = require("@playwright/test");
const { DEMO_MERCHANT, TEST_PNG, login } = require("./helpers");

test("configurateur multi-calques, undo/redo, devis, SSE et suivi client", async ({
  page,
  browser,
}) => {
  const merchantContext = await browser.newContext();
  const merchantPage = await merchantContext.newPage();
  const sseResponse = merchantPage.waitForResponse(
    (response) =>
      response.url().includes("/api/notifications/stream") && response.status() === 200,
    { timeout: 15000 }
  );
  await login(merchantPage, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
  await expect(merchantPage).toHaveURL(/dashboard\.html/);
  await sseResponse;
  await expect(merchantPage.locator("#notif-toggle")).toBeVisible();

  await page.goto("/index.html");
  await page
    .locator(".product-card", { hasText: "Console LUMEN" })
    .getByRole("link", { name: "Personnaliser" })
    .click();
  await expect(page).toHaveURL(/configurator\.html\?id=\d+/);
  await expect(page.locator("#product-name")).toHaveText("Console LUMEN");
  await expect(page.locator(".control-group").first()).toBeVisible();
  await expect(page.locator("#total-price")).not.toHaveText("—");

  const initialTotal = await page.locator("#total-price").textContent();
  const colorGroup = page.locator(".control-group").first();
  await colorGroup.locator('.swatch[aria-label^="Rouge brique"]').click();
  await expect(colorGroup.locator(".control-selected")).toContainText("Rouge brique");
  await expect(page.locator("#total-price")).not.toHaveText(initialTotal);
  const updatedTotal = await page.locator("#total-price").textContent();

  await expect(page.locator("#undo-btn")).toBeEnabled();
  await page.click("#undo-btn");
  await expect(page.locator("#total-price")).toHaveText(initialTotal);
  await expect(page.locator("#redo-btn")).toBeEnabled();
  await page.click("#redo-btn");
  await expect(page.locator("#total-price")).toHaveText(updatedTotal);

  const imageGroup = page.locator(".control-group", {
    has: page.locator(".image-import-block"),
  });
  await expect(imageGroup).toBeVisible();

  for (let index = 1; index <= 2; index += 1) {
    const uploadResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/uploads/texture") &&
        response.request().method() === "POST"
    );
    await imageGroup.locator('input[data-action="image-file"]').setInputFiles({
      name: `logo-${index}.png`,
      mimeType: "image/png",
      buffer: TEST_PNG,
    });
    const response = await uploadResponse;
    expect(response.ok()).toBeTruthy();
    await expect(imageGroup.locator(".image-layer-item")).toHaveCount(index);
  }

  const opacity = imageGroup.locator('input[data-action="image-opacity"]');
  await opacity.evaluate((input) => {
    input.value = "50";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(imageGroup.locator(".image-layer-opacity output")).toHaveText("50 %");

  const blendSelect = imageGroup.locator('select[data-action="image-blend"]');
  await expect(blendSelect).toHaveValue("normal");
  await blendSelect.selectOption("multiply");
  await expect(imageGroup.locator(".image-stage .image-layer.active")).toHaveCSS(
    "mix-blend-mode",
    "multiply"
  );

  await imageGroup
    .locator(".image-layer-item")
    .first()
    .locator('[data-action="layer-remove"]')
    .click();
  await expect(imageGroup.locator(".image-layer-item")).toHaveCount(1);
  await page.click("#undo-btn");
  await expect(imageGroup.locator(".image-layer-item")).toHaveCount(2);

  await expect(page.locator("#export-btn")).toBeEnabled({ timeout: 15000 });
  const downloadPromise = page.waitForEvent("download", { timeout: 20000 });
  await page.click("#export-btn");
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.glb$/);
  const downloadPath = await download.path();
  const glb = fs.readFileSync(downloadPath);
  expect(glb.subarray(0, 4).toString()).toBe("glTF");
  expect(glb.length).toBeGreaterThan(1000);

  const email = `client.e2e.${Date.now()}@example.com`;
  await page.click("#quote-btn");
  await expect(page.locator("#quote-form")).toBeVisible();
  await page.fill("#quote-name", "Client E2E");
  await page.fill("#quote-email", email);
  await page.fill("#quote-message", "Demande générée par le test E2E.");
  await page.click("#quote-submit");

  const success = page.locator(".quote-success");
  await expect(success).toBeVisible({ timeout: 15000 });
  await expect(success.locator("h3")).toHaveText("Demande de devis envoyée");

  const trackingHref = await success.getByRole("link", { name: "Suivre ma demande" }).getAttribute("href");
  const pdfHref = await success
    .getByRole("link", { name: "Télécharger le devis PDF" })
    .getAttribute("href");
  expect(trackingHref).toContain("mes-demandes.html?token=");
  expect(pdfHref).toContain("/api/orders/track/");

  const pdfResponse = await page.request.get(new URL(pdfHref, page.url()).toString());
  expect(pdfResponse.status()).toBe(200);
  expect(pdfResponse.headers()["content-type"]).toContain("application/pdf");
  const pdfBody = await pdfResponse.body();
  expect(pdfBody.subarray(0, 4).toString()).toBe("%PDF");

  await expect(merchantPage.locator("#notif-badge")).toBeVisible({ timeout: 15000 });
  await expect(merchantPage.locator("#notif-badge")).not.toHaveText("0");

  await merchantPage.click("#tab-orders");
  await merchantPage.fill("#orders-search", email);
  const merchantOrder = merchantPage.locator("#orders-list .order-card");
  await expect(merchantOrder).toContainText(email, { timeout: 15000 });
  const merchantToggle = merchantOrder.locator("[data-order-toggle]");
  await expect(merchantOrder.locator(".order-details")).toBeVisible();
  await expect(merchantToggle).toHaveAttribute("aria-expanded", "true");
  await merchantToggle.click();
  await expect(merchantOrder.locator(".order-details")).toBeHidden();
  await expect(merchantToggle).toHaveAttribute("aria-expanded", "false");
  await merchantToggle.click();
  await expect(merchantOrder.locator(".order-details")).toBeVisible();

  await page.goto(trackingHref);
  const clientOrder = page.locator(".client-order-card");
  await expect(clientOrder).toBeVisible({ timeout: 15000 });
  await expect(clientOrder).toContainText("Console LUMEN");
  const clientToggle = clientOrder.locator("[data-order-toggle]");
  await expect(clientOrder.locator(".order-details")).toBeVisible();
  await clientToggle.click();
  await expect(clientOrder.locator(".order-details")).toBeHidden();
  await clientToggle.click();
  await expect(clientOrder.locator(".order-details")).toBeVisible();

  await merchantContext.close();
});
