const { expect } = require("@playwright/test");

const DEMO_MERCHANT = { email: "demo@forma3d.fr", password: "demo1234" };
const DEMO_CUSTOMER = { email: "client@forma3d.fr", password: "client1234" };

const TEST_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGO8o6HxnwEPYMInOXwUAABAHgI7sr1V0gAAAABJRU5ErkJggg==",
  "base64"
);

async function login(page, email, password) {
  await page.goto("/login.html");
  await page.fill("#login-email", email);
  await page.fill("#login-password", password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.endsWith("/login.html")),
    page.click("#login-submit"),
  ]);
}

module.exports = { DEMO_MERCHANT, DEMO_CUSTOMER, TEST_PNG, login, expect };
