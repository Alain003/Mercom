const { test, expect } = require("@playwright/test");
const { DEMO_MERCHANT, DEMO_CUSTOMER, login } = require("./helpers");

test("catalogue public, recherche et accès selon le rôle", async ({ page, browser }) => {
  await page.goto("/index.html");
  const cards = page.locator("#catalog-grid .product-card");
  await expect(cards).toHaveCount(2);
  await expect(page.locator("#catalog-count")).toContainText("2 produits disponibles");

  await page.fill("#catalog-search", "LUMEN");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Console LUMEN");
  await page.fill("#catalog-search", "");
  await expect(cards).toHaveCount(2);

  await page.goto("/dashboard.html");
  await expect(page).toHaveURL(/login\.html\?next=dashboard\.html/);

  await login(page, DEMO_CUSTOMER.email, DEMO_CUSTOMER.password);
  await expect(page.locator(".user-name")).toHaveText("Client Démo");
  await expect(page.locator('.nav-link[href="mes-demandes.html"]')).toBeVisible();
  await expect(page.locator("#notif-toggle")).toBeVisible();

  const merchantContext = await browser.newContext();
  const merchantPage = await merchantContext.newPage();
  await login(merchantPage, DEMO_MERCHANT.email, DEMO_MERCHANT.password);
  await expect(merchantPage).toHaveURL(/dashboard\.html/);
  await expect(merchantPage.locator("#product-list .product-item")).toHaveCount(2);
  await expect(merchantPage.locator("#product-list")).toContainText("Console LUMEN");
  await merchantPage.click("#tab-orders");
  await expect(merchantPage.locator("#orders-view")).toBeVisible();
  await merchantContext.close();
});
