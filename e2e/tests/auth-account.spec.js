const { test, expect } = require("@playwright/test");

test("inscription client, changement de mot de passe et demande de réinitialisation", async ({
  page,
}) => {
  const email = `e2e.${Date.now()}@example.com`;
  const oldPassword = "AncienPass123!";
  const newPassword = "NouveauPass456!";

  await page.goto("/register.html");
  await page.fill("#register-nom", "Client E2E");
  await page.fill("#register-email", email);
  await page.fill("#register-password", oldPassword);
  await Promise.all([
    page.waitForURL(/index\.html/),
    page.click("#register-submit"),
  ]);
  await expect(page.locator(".user-name")).toHaveText("Client E2E");

  await page.goto("/compte.html");
  await expect(page.locator("#account-info")).toContainText(email);
  await page.fill("#account-current", oldPassword);
  await page.fill("#account-new", newPassword);
  await page.fill("#account-confirm", newPassword);
  await page.click("#account-submit");
  await expect(page.locator("#account-success")).toContainText("Mot de passe mis à jour");

  await Promise.all([
    page.waitForURL(/index\.html/),
    page.click("#account-logout-btn"),
  ]);
  await expect(page.locator('a[href="login.html"]').first()).toBeVisible();

  await loginWithNewPassword(page, email, newPassword);
  await expect(page.locator(".user-name")).toHaveText("Client E2E");

  await page.goto("/mot-de-passe-oublie.html");
  await page.fill("#forgot-email", email);
  await page.click("#forgot-submit");
  await expect(page.locator("#forgot-success")).toBeVisible();
});

async function loginWithNewPassword(page, email, password) {
  await page.goto("/login.html");
  await page.fill("#login-email", email);
  await page.fill("#login-password", password);
  await Promise.all([
    page.waitForURL(/index\.html/),
    page.click("#login-submit"),
  ]);
}
