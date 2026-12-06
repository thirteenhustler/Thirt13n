import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

test("Navigateur : du mint fictif au reçu de clôture", async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH });
  try {
    const page = await browser.newPage({ locale: "fr-FR" });
    page.setDefaultTimeout(20_000);
    const response = await page.goto(new URL("/farm", process.env.TEST_URL || "http://127.0.0.1:3000").href,
      { timeout: 180_000, waitUntil: "domcontentloaded" });
    assert.equal(response?.status(), 200);
    const deposit = page.getByRole("button", { name: "Simuler le dépôt" });
    assert.ok(await deposit.isDisabled());
    await page.getByRole("button", { name: "Charger le mint de test" }).click();
    await deposit.click();
    const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "Soldes simulés après dépôt" }) });
    await section.waitFor();
    assert.equal(await section.getByText("0,03 SOL", { exact: true }).count(), 5);
    const close = page.getByRole("button", { name: "Revoir la clôture" });
    await close.click();
    await page.getByRole("button", { name: "Annuler" }).click();
    assert.ok(await section.isVisible());
    await close.click();
    await page.getByRole("button", { name: "Confirmer" }).click();
    const receipt = page.locator("section").filter({ has: page.getByRole("heading", { name: "Reçu de clôture simulée" }) });
    await receipt.waitFor();
    const balance = name => receipt.getByText(name, { exact: true }).locator("..").locator("b").innerText();
    assert.equal(await balance("Principal"), "1,24 SOL");
    assert.equal(await balance("Créateur"), "0,01 SOL");
    for (let i = 1; i <= 5; i++) assert.equal(await balance(`Secondaire ${i}`), "0 SOL");
    assert.equal(await balance("Réserve SOL du pool"), "0 SOL");
    assert.equal(await balance("Position LP restante"), "0 %");
  } finally {
    await browser.close();
  }
});
