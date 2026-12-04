/* End-to-end test of every flow using the same library the UI uses.
 * Usage: RPC=http://127.0.0.1:8899 KEYPAIR=../keys/devnet-test.json npx tsx scripts/e2e.ts */
import fs from "fs";
import { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { keypairSigner, signAndSend, estimateCost, sol, TxSigner } from "../src/lib/tx";
import * as T from "../src/lib/token";
import * as R from "../src/lib/raydium";
import BN from "bn.js";

const RPC = process.env.RPC || "http://127.0.0.1:8899";
const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.KEYPAIR || "../keys/devnet-test.json", "utf8"))));
const c = new Connection(RPC, "confirmed");
const me: TxSigner = keypairSigner(kp);
const results: any[] = [];

async function step(name: string, build: () => Promise<{ tx: any; extra?: Keypair[] }>, extra: Record<string, any> = {}) {
  const { tx, extra: ex = [] } = await build();
  const est = await estimateCost(c, kp.publicKey, tx);
  if (est.error) throw new Error(`${name}: simulation failed ${est.error}\n${(est.logs || []).slice(-15).join("\n")}`);
  const pre = await c.getBalance(kp.publicKey);
  const sig = await signAndSend(c, me, tx, ex);
  const post = await c.getBalance(kp.publicKey);
  const r = { step: name, sig, estimatedDebitSol: sol(est.totalDebit, 9), actualDebitSol: sol(pre - post, 9), networkFeeSol: sol(est.networkFee, 9), ...extra };
  results.push(r);
  console.log("✔", name, sig, `est ${r.estimatedDebitSol} / actual ${r.actualDebitSol} SOL`);
  return sig;
}

(async () => {
  console.log("RPC", RPC, "wallet", kp.publicKey.toBase58(), "balance", (await c.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL);
  const other = Keypair.generate().publicKey;

  // 1. Create token with metadata, keep authorities (to test management afterwards)
  let mintA!: Keypair;
  await step("create token A (keep authorities)", async () => {
    const r = await T.buildCreateToken(c, kp.publicKey, {
      name: "Thirt13n Test", symbol: "T13", uri: "https://example.com/t13.json", decimals: 6, supply: "1000000000",
      revokeMint: false, revokeFreeze: false, immutableMetadata: false,
    });
    mintA = r.mint;
    return { tx: r.tx, extra: [r.mint] };
  });
  let info = await T.fetchTokenInfo(c, mintA.publicKey, kp.publicKey);
  console.log("  mint A", info.mint, "supply", T.fromRaw(info.supplyRaw, info.decimals), "meta", info.metadata?.name, info.metadata?.symbol);
  if (info.walletBalanceRaw !== T.toRaw("1000000000", 6)) throw new Error("supply not minted to payer");

  // 2. Create token B with everything revoked at creation
  let mintB!: Keypair;
  await step("create token B (revoke mint+freeze, immutable metadata)", async () => {
    const r = await T.buildCreateToken(c, kp.publicKey, {
      name: "Locked Down", symbol: "LOCK", uri: "https://example.com/lock.json", decimals: 9, supply: "21000000",
      revokeMint: true, revokeFreeze: true, immutableMetadata: true,
    });
    mintB = r.mint;
    return { tx: r.tx, extra: [r.mint] };
  });
  const infoB = await T.fetchTokenInfo(c, mintB.publicKey, kp.publicKey);
  if (infoB.mintAuthority || infoB.freezeAuthority || !infoB.metadata || infoB.metadata.isMutable) throw new Error("token B authorities not revoked");
  console.log("  mint B", infoB.mint, "authorities revoked, metadata immutable ✔");

  // 3. Management on token A
  await step("mint additional 5,000,000 A", async () => ({ tx: await T.buildMintMore(c, kp.publicKey, mintA.publicKey, "5000000", 6) }));
  await step("burn 1,000,000 A", async () => ({ tx: await T.buildBurn(c, kp.publicKey, mintA.publicKey, "1000000", 6) }));
  await step("mint 10 A to another wallet", async () => ({ tx: await T.buildMintMore(c, kp.publicKey, mintA.publicKey, "10", 6, other) }));
  await step("freeze holder account", async () => ({ tx: await T.buildFreezeHolder(c, kp.publicKey, mintA.publicKey, other, false) }));
  await step("thaw holder account", async () => ({ tx: await T.buildFreezeHolder(c, kp.publicKey, mintA.publicKey, other, true) }));
  await step("update metadata (name/uri)", async () => ({ tx: await T.buildUpdateMetadata(c, kp.publicKey, mintA.publicKey, { name: "Thirt13n Token", uri: "https://example.com/t13-v2.json" }) }));
  info = await T.fetchTokenInfo(c, mintA.publicKey, kp.publicKey);
  if (info.metadata?.name !== "Thirt13n Token") throw new Error("metadata not updated");
  console.log("  supply now", T.fromRaw(info.supplyRaw, 6));

  // 4. Liquidity on token A (Raydium CPMM)
  const tiers = await R.fetchFeeTiers(c);
  console.log("  fee tiers", tiers.map((t) => `#${t.index} ${t.feePct}% create ${t.createFeeSol} SOL`).join(", "));
  const tier = tiers.find((t) => t.feePct === 0.25) || tiers[0];
  let created: any;
  await step(`create Raydium CPMM pool A/SOL (100,000,000 A + 2 SOL, ${tier.feePct}% tier)`, async () => {
    created = await R.buildCreatePool(c, kp.publicKey, { mint: mintA.publicKey, tokenAmount: "100000000", solAmount: "2", tierIndex: tier.index });
    return { tx: created.tx, extra: created.signers };
  });
  results[results.length - 1].pool = created.poolId.toBase58();
  results[results.length - 1].note = `debit includes 2 SOL deposited + ${tier.createFeeSol} SOL Raydium create fee`;
  const getPos = async (pid: PublicKey) => (await R.listPositions(c, kp.publicKey, [pid.toBase58()])).find((p) => p.id.equals(pid));
  let pos = (await getPos(created.poolId))!;
  if (!pos) throw new Error("LP position not found");
  console.log("  pool", created.poolId.toBase58(), "LP", R.fmtBn(pos.lpBalance, pos.lpDecimals), "≈", R.fmtBn(pos.shareSol, 9), "SOL; price", pos.priceSol);

  // CPMM pools open at (creation block time + 1s): wait until the cluster clock passes it.
  await new Promise((r) => setTimeout(r, 3000));
  // buy (generates fees + gives a second balance to sell)
  const buy = await R.quoteSwap(c, kp.publicKey, mintA.publicKey, "buy", new BN(100_000_000), 1);
  console.log("  quote buy 0.1 SOL ->", R.fmtBn(buy.quote.outRaw, 6), "A, impact", buy.quote.priceImpactPct.toFixed(3), "%");
  await step("swap buy 0.1 SOL -> A", async () => ({ tx: await buy.build() }));
  const qa = await R.quoteAdd(c, kp.publicKey, created.poolId, "0.5");
  console.log("  add 0.5 SOL needs", R.fmtBn(qa.tokenNeeded, qa.decimals), "A");
  await step("add liquidity 0.5 SOL", async () => ({ tx: await R.buildAddLiquidity(c, kp.publicKey, created.poolId, "0.5") }));
  pos = (await getPos(created.poolId))!;
  await step("remove 50% liquidity", async () => ({ tx: await R.buildWithdraw(c, kp.publicKey, created.poolId, pos.lpBalance.divn(2)) }));
  pos = (await getPos(created.poolId))!;
  await step("burn 10% of LP (lock forever)", async () => ({ tx: await R.buildBurnLp(c, kp.publicKey, pos, pos.lpBalance.divn(10)) }));
  pos = (await getPos(created.poolId))!;
  await step("remove ALL remaining liquidity", async () => ({ tx: await R.buildWithdraw(c, kp.publicKey, created.poolId, pos.lpBalance) }));
  if (await getPos(created.poolId)) throw new Error("LP still held after remove-all");

  // 5. Pool on token B, then SELL ALL wallet balance of B
  let created2: any;
  await step(`create Raydium CPMM pool B/SOL (1,000,000 B + 1 SOL)`, async () => {
    created2 = await R.buildCreatePool(c, kp.publicKey, { mint: mintB.publicKey, tokenAmount: "1000000", solAmount: "1", tierIndex: tier.index });
    return { tx: created2.tx, extra: created2.signers };
  });
  results[results.length - 1].pool = created2.poolId.toBase58();
  await new Promise((r) => setTimeout(r, 3000));
  const balB = await R.tokenBalanceRaw(c, kp.publicKey, mintB.publicKey);
  const sell = await R.quoteSwap(c, kp.publicKey, mintB.publicKey, "sell", balB.raw, 5);
  console.log("  sell all", R.fmtBn(balB.raw, 9), "B -> expected", R.fmtBn(sell.quote.outRaw, 9), "SOL, min", R.fmtBn(sell.quote.minOutRaw, 9), "impact", sell.quote.priceImpactPct.toFixed(2), "%");
  await step("SELL ALL token B -> SOL", async () => ({ tx: await sell.build() }), { expectedSol: R.fmtBn(sell.quote.outRaw, 9) });
  const after = await R.tokenBalanceRaw(c, kp.publicKey, mintB.publicKey);
  if (!after.raw.isZero()) throw new Error("sell all left a balance");
  pos = (await getPos(created2.poolId))!;
  await step("remove all liquidity B pool", async () => ({ tx: await R.buildWithdraw(c, kp.publicKey, created2.poolId, pos.lpBalance) }));

  // 6. Authority transfers / revokes afterwards on token A
  await step("transfer update authority to another wallet? (skipped: we make immutable instead)", async () => ({ tx: await T.buildUpdateMetadata(c, kp.publicKey, mintA.publicKey, { makeImmutable: true }) }));
  results[results.length - 1].step = "make metadata immutable (afterwards)";
  await step("transfer freeze authority to another wallet", async () => ({ tx: await T.buildSetFreezeAuthority(c, kp.publicKey, mintA.publicKey, other) }));
  await step("revoke mint authority (afterwards)", async () => ({ tx: await T.buildSetMintAuthority(c, kp.publicKey, mintA.publicKey, null) }));
  info = await T.fetchTokenInfo(c, mintA.publicKey, kp.publicKey);
  if (info.mintAuthority !== null || info.freezeAuthority !== other.toBase58() || !info.metadata || info.metadata.isMutable) throw new Error("final authority state wrong");

  // 7. Token C: test update-authority transfer
  let mintC!: Keypair;
  await step("create token C (minimal)", async () => {
    const r = await T.buildCreateToken(c, kp.publicKey, { name: "Cee", symbol: "C", uri: "", decimals: 0, supply: "1000", revokeMint: false, revokeFreeze: true, immutableMetadata: false });
    mintC = r.mint;
    return { tx: r.tx, extra: [r.mint] };
  });
  await step("transfer update authority (metadata) to another wallet", async () => ({ tx: await T.buildUpdateMetadata(c, kp.publicKey, mintC.publicKey, { newUpdateAuthority: other }) }));
  await step("transfer mint authority to another wallet", async () => ({ tx: await T.buildSetMintAuthority(c, kp.publicKey, mintC.publicKey, other) }));
  const infoC = await T.fetchTokenInfo(c, mintC.publicKey);
  if (infoC.metadata?.updateAuthority !== other.toBase58() || infoC.mintAuthority !== other.toBase58()) throw new Error("C transfers failed");

  // 8. Launch package: token D then pool (80% supply + 0.5 SOL) then burn LP — the same sequence the Launch form runs.
  let mintD!: Keypair;
  await step("create token D (launch package)", async () => {
    const r = await T.buildCreateToken(c, kp.publicKey, {
      name: "Packaged", symbol: "PKG", uri: "https://example.com/pkg.json", decimals: 6, supply: "1000000",
      revokeMint: true, revokeFreeze: true, immutableMetadata: false,
    });
    mintD = r.mint;
    return { tx: r.tx, extra: [r.mint] };
  });
  let createdD: any;
  await step("create Raydium CPMM pool D/SOL (800,000 D + 0.5 SOL) [step 2 of launch flow]", async () => {
    createdD = await R.buildCreatePool(c, kp.publicKey, { mint: mintD.publicKey, tokenAmount: "800000", solAmount: "0.5", tierIndex: tier.index });
    return { tx: createdD.tx, extra: createdD.signers };
  });
  results[results.length - 1].pool = createdD.poolId.toBase58();
  let posD = (await getPos(createdD.poolId))!;
  if (!posD) throw new Error("launch-package pool position missing");
  await step("burn all LP for token D [step 3 of launch flow]", async () => ({ tx: await R.buildBurnLp(c, kp.publicKey, posD, posD.lpBalance) }));
  if (await getPos(createdD.poolId)) throw new Error("LP still held after launch-package burn");
  const stillD = await R.tokenBalanceRaw(c, kp.publicKey, mintD.publicKey);
  if (stillD.raw.isZero()) throw new Error("the 20% of D left in the wallet should still be there");
  console.log("  launch package complete: mint", mintD.publicKey.toBase58(), "pool", createdD.poolId.toBase58(), "wallet leftover", R.fmtBn(stillD.raw, 6));

  const summary = { rpc: RPC, wallet: kp.publicKey.toBase58(), date: new Date().toISOString(), mints: { A: mintA.publicKey.toBase58(), B: mintB.publicKey.toBase58(), C: mintC.publicKey.toBase58(), D: mintD.publicKey.toBase58() }, pools: { A: created.poolId.toBase58(), B: created2.poolId.toBase58(), D: createdD.poolId.toBase58() }, results };
  fs.mkdirSync("test-results", { recursive: true });
  const out = `test-results/e2e-${new URL(RPC).hostname.replace(/\W/g, "_")}.json`;
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log("ALL FLOWS PASSED →", out);
})().catch((e) => {
  console.error("FAILED:", e?.message || e);
  if (e?.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
