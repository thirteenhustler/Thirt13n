// Clicks through every UI flow with the dev-only burner wallet on localnet/devnet and saves screenshots.
import { chromium } from "playwright";
const BASE = process.env.BASE || "http://localhost:3000";
const OUT = "test-results/screens";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sigs = [];

async function tx(page, name, { ack = false, shot } = {}) {
  const dlg = page.getByTestId("tx-dialog");
  await dlg.waitFor();
  const confirm = page.getByTestId("tx-confirm");
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="tx-confirm"]');
    const e = document.querySelector('[data-testid="tx-error"]');
    return e || (b && (b.textContent || "").includes("Sign"));
  }, null, { timeout: 60000 });
  if (await page.getByTestId("tx-error").count()) throw new Error(`${name}: ${await page.getByTestId("tx-error").textContent()}`);
  const cost = await page.getByTestId("cost-total").textContent().catch(() => "?");
  if (ack) await page.getByTestId("ack").check();
  if (shot) await page.screenshot({ path: `${OUT}/${shot}.png` });
  await confirm.click();
  await page.waitForSelector('[data-testid="tx-done"], [data-testid="tx-error"]', { timeout: 90000 });
  if (await page.getByTestId("tx-error").count()) throw new Error(`${name}: ${await page.getByTestId("tx-error").textContent()}`);
  const all = (await dlg.locator(".mono.small.break").allTextContents()).map((t) => t.trim()).filter(Boolean);
  const sig = all.join(" | ");
  sigs.push({ step: name, sig, cost, sigs: all });
  log("✔", name, cost, (all[all.length - 1] || sig).slice(0, 48) + "…");
  await page.getByTestId("tx-close").click();
  await dlg.waitFor({ state: "detached" });
}

const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome" });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log("pageerror", e.message));
  await page.goto(BASE + "/");
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/01-home-desktop.png`, fullPage: true });

  // connect burner wallet
  await page.locator(".wallet-adapter-button-trigger").first().click();
  const more = page.getByText("More options");
  if (await more.count()) await more.click();
  await page.getByText("Burner Wallet").click();
  await page.getByTestId("airdrop").waitFor();
  await page.getByTestId("airdrop").click();
  await page.waitForTimeout(2500);
  await page.getByTestId("airdrop").click();
  await page.waitForTimeout(2500);
  log("wallet", await page.locator(".bal").textContent());

  // launch + auto pool
  await page.getByRole("link", { name: "Launch", exact: true }).first().click();
  await page.getByTestId("name").fill("Golden Pigeon");
  await page.getByTestId("symbol").fill("GPIG");
  await page.getByTestId("supply").fill("1000000000");
  if (await page.getByTestId("uri").count() === 0) await page.getByTestId("mode-uri").click();
  await page.getByTestId("uri").fill("https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png");
  await page.getByTestId("revoke-mint").uncheck();
  await page.getByTestId("revoke-freeze").uncheck();
  await page.getByTestId("liq-section").waitFor();
  if (!(await page.getByTestId("liq-toggle").isChecked())) await page.getByTestId("liq-toggle").check();
  await page.getByTestId("liq-sol").fill("3");
  await page.getByTestId("liq-mode-pct").click();
  await page.getByTestId("liq-pct").fill("50");
  await page.screenshot({ path: `${OUT}/02-launch-form.png`, fullPage: true });
  await page.getByTestId("launch-btn").click();
  await tx(page, "launch GPIG + Raydium pool (2 signatures)", { shot: "03-launch-review-dialog" });
  await page.getByTestId("launch-done").waitFor();
  const mint = (await page.getByTestId("mint-address").textContent()).trim();
  const pool = await page.getByTestId("pool-address").textContent().then((t) => t.trim()).catch(() => "");
  log("mint", mint, "pool", pool);
  if (!pool) throw new Error("expected pool address on success screen");
  await page.screenshot({ path: `${OUT}/04-launch-success.png` });

  // manage
  await page.getByRole("link", { name: "Manage token" }).click();
  await page.getByTestId("token-card").waitFor({ timeout: 30000 });
  await page.getByTestId("mint-amount").fill("1000");
  await page.getByTestId("mint-btn").click();
  await tx(page, "mint +1000");
  await page.getByTestId("burn-amount").fill("500");
  await page.getByTestId("burn-btn").click();
  await tx(page, "burn 500", { ack: true, shot: "05-burn-irreversible-warning" });
  await page.waitForTimeout(1500);
  const supply = await page.getByTestId("supply-value").textContent();
  log("supply after mint/burn", supply);
  if (supply !== "1,000,000,500") throw new Error("unexpected supply " + supply);
  await page.getByTestId("revoke-freeze-btn").click();
  await tx(page, "revoke freeze authority", { ack: true });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/06-manage.png`, fullPage: true });

  // portfolio: pool already exists from launch
  await page.getByRole("link", { name: "Portfolio", exact: true }).first().click();
  await page.getByTestId("folio-card").waitFor({ timeout: 60000 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${OUT}/07-portfolio.png`, fullPage: true });
  const status = await page.getByTestId("lp-status").first().textContent();
  log("lp status", status);
  if (!/active/i.test(status || "")) throw new Error("expected active LP, got " + status);
  await page.getByTestId("chart-placeholder").waitFor();
  await page.getByTestId("add-sol").fill("0.5");
  await page.waitForTimeout(1500);
  await page.getByTestId("add-btn").click();
  await tx(page, "add liquidity 0.5 SOL");
  await page.waitForTimeout(1500);
  await page.getByTestId("remove-btn").click();
  await tx(page, "remove 50% liquidity");
  await page.waitForTimeout(3000);
  await page.getByTestId("sell-quote").waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/08-portfolio-actions-sellall.png`, fullPage: true });
  await page.getByTestId("sell-btn").click();
  await tx(page, "SELL ALL GPIG -> SOL", { ack: true, shot: "09-sell-all-review" });
  await page.waitForTimeout(2000);
  await page.getByTestId("remove-all-btn").click();
  await tx(page, "remove ALL liquidity");
  await page.waitForTimeout(2500);
  const status2 = await page.getByTestId("lp-status").first().textContent();
  log("lp status after remove-all", status2);
  await page.screenshot({ path: `${OUT}/10-portfolio-after.png`, fullPage: true });

  // mobile
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  for (const [p, n] of [["/", "11-home-mobile"], ["/launch", "12-launch-mobile"], ["/liquidity", "13-liquidity-mobile"], ["/manage", "14-manage-mobile"], ["/portfolio", "15-portfolio-mobile"]]) {
    await mp.goto(BASE + p);
    await mp.waitForTimeout(3000);
    await mp.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
  }
  await mp.goto(BASE + "/");
  await mp.locator(".burger").click();
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: `${OUT}/16-mobile-menu.png` });
  const fs = await import("fs");
  fs.writeFileSync("test-results/ui-e2e.json", JSON.stringify({ base: BASE, date: new Date().toISOString(), mint, pool, steps: sigs }, null, 2));
  log("UI E2E PASSED");
} catch (e) {
  console.error("UI E2E FAILED:", e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
