import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ActivationType, BaseFeeMode, BASIS_POINT_MAX, CollectFeeMode, CP_AMM_PROGRAM_ID, CpAmm, derivePositionNftAccount, FEE_DENOMINATOR,
  getBaseFeeParams, MIN_FEE_BPS, MIN_SQRT_PRICE, MAX_SQRT_PRICE,
} from "@meteora-ag/cp-amm-sdk";
import {
  createAssociatedTokenAccountIdempotentInstruction, createBurnCheckedInstruction,
  createCloseAccountInstruction, createSyncNativeInstruction, getAccount, getAssociatedTokenAddressSync,
  NATIVE_MINT, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import BN from "bn.js";
import { farm } from "../src/lib/farm";
import { buildCreateToken, fetchTokenInfo, metadataPda } from "../src/lib/token";
import { estimateCost, finalizeTx, keypairSigner, signAndSend } from "../src/lib/tx";

const rpc = new Connection(`http://127.0.0.1:${Number(process.env.LOCALNET_PORT || 8899)}`, "confirmed");
const upstream = new Connection(process.env.CLONE_RPC || "https://api.mainnet-beta.solana.com", "confirmed");
const principal = Keypair.generate();
const creator = Keypair.generate();
const holders = Array.from({ length: farm.secondaryCount }, () => Keypair.generate());
const wallets = [principal, creator, ...holders].map(k => k.publicKey);
const walletNames = ["principal", "créateur", ...holders.map((_, i) => `secondaire ${i + 1}`)];
const metaplex = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

async function binaries(connection: Connection) {
  const programs = [CP_AMM_PROGRAM_ID, metaplex];
  const descriptors = await connection.getMultipleAccountsInfo(programs);
  const addresses = descriptors.map((info, i) => {
    assert.ok(info?.executable && info.data.readUInt32LE() === 2, `Programme non exécutable : ${programs[i]}`);
    return new PublicKey(info.data.subarray(4, 36));
  });
  const accounts = await connection.getMultipleAccountsInfo(addresses);
  return accounts.map((info, i) => {
    assert.ok(info && info.data.readUInt32LE() === 3 && info.data.readUInt32BE(45) === 0x7f454c46);
    return { programme: programs[i].toBase58(), donnees: addresses[i].toBase58(),
      sha256: createHash("sha256").update(info.data.subarray(45)).digest("hex") };
  });
}

async function snapshot() {
  return (await rpc.getMultipleAccountsInfo(wallets)).map(info => info?.lamports ?? 0);
}

type Step = {
  etape: string; slot: number; signature: string; signataires: string[]; frais: number;
  avant: number[]; apres: number[]; delta: number[]; deltaConsolide: number;
};
const steps: Step[] = [];
const accountChanges = new Map<string, number>();

async function step(name: string, payer: Keypair, built: Transaction, extra: Keypair[] = []) {
  const before = await snapshot();
  const tx = await finalizeTx(rpc, payer.publicKey, built);
  const simulated = await estimateCost(rpc, payer.publicKey, tx);
  assert.ifError(simulated.error ? new Error([name, simulated.error, ...(simulated.logs ?? [])].join("\n")) : null);
  const signature = await signAndSend(rpc, keypairSigner(payer), tx, extra);
  let confirmed = await rpc.getTransaction(signature, { commitment: "confirmed" });
  for (let i = 0; !confirmed && i < 20; i++) {
    await delay(250);
    confirmed = await rpc.getTransaction(signature, { commitment: "confirmed" });
  }
  assert.ok(confirmed?.meta, `Reçu manquant : ${signature}`);
  assert.equal(confirmed.meta.err, null);
  const { preBalances, postBalances, fee } = confirmed.meta;
  const { accountKeys, header } = confirmed.transaction.message;
  assert.equal(accountKeys.length, preBalances.length);
  assert.equal(postBalances.length, preBalances.length);
  const after = await snapshot();
  const delta = after.map((v, i) => v - before[i]);
  wallets.forEach((key, i) => {
    const index = accountKeys.findIndex(k => k.equals(key));
    if (index >= 0) {
      assert.equal(preBalances[index], before[i], name);
      assert.equal(postBalances[index], after[i], name);
    } else assert.equal(delta[i], 0, name);
  });
  accountKeys.forEach((key, i) => {
    const address = key.toBase58();
    accountChanges.set(address, (accountChanges.get(address) ?? 0) + postBalances[i] - preBalances[i]);
  });
  const result = { etape: name, signature, slot: confirmed.slot,
    signataires: accountKeys.slice(0, header.numRequiredSignatures).map(k => k.toBase58()),
    frais: fee, avant: before, apres: after, delta, deltaConsolide: sum(delta) };
  steps.push(result);
  console.log(`${name}\t${result.deltaConsolide}\tfrais=${fee}\tslot=${result.slot}`);
  return result;
}

async function checkFeeReserve(wallet: PublicKey) {
  const balance = await rpc.getBalance(wallet);
  assert.ok(balance >= farm.feeReserve,
    `Marge insuffisante pour ${wallet.toBase58()} : ${balance} lamports disponibles, ${farm.feeReserve} requis`);
  return balance;
}

async function fundTestWallet() {
  if (process.env.LEDGER_DIR) {
    const bytes = JSON.parse(readFileSync(join(process.env.LEDGER_DIR, "faucet-keypair.json"), "utf8"));
    const faucet = Keypair.fromSecretKey(Uint8Array.from(bytes));
    const transfer = new Transaction().add(SystemProgram.transfer({ fromPubkey: faucet.publicKey,
      toPubkey: principal.publicKey, lamports: farm.budget }));
    const tx = await finalizeTx(rpc, faucet.publicKey, transfer);
    const estimate = await estimateCost(rpc, faucet.publicKey, tx);
    assert.equal(estimate.error, undefined, estimate.logs?.join("\n"));
    return { methode: "transfert du faucet du ledger local", signature: await signAndSend(rpc, keypairSigner(faucet), tx) };
  }
  const signature = await rpc.requestAirdrop(principal.publicKey, farm.budget);
  const confirmed = await rpc.confirmTransaction(signature, "confirmed");
  assert.equal(confirmed.value.err, null);
  return { methode: "airdrop local", signature };
}

async function run() {
  if (process.argv.includes("--attendre")) {
    const deadline = Date.now() + 60_000;
    while (await rpc.getSlot("confirmed").catch(() => 0) < 3) {
      assert.ok(Date.now() < deadline, "Le validateur local n’a pas produit trois slots en 60 secondes.");
      await delay(400);
    }
  }
  const [version, genesis, cloned, reference] = await Promise.all([
    rpc.getVersion(), rpc.getGenesisHash(), binaries(rpc), binaries(upstream),
  ]);
  assert.deepEqual(cloned, reference, "Le binaire local diffère du programme source.");
  assert.ok(!["5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", "EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY"].includes(genesis), "Un ledger de genèse local est requis.");
  const funding = await fundTestWallet();
  assert.deepEqual(await snapshot(), [farm.budget, 0, ...holders.map(() => 0)]);
  const owner = creator.publicKey;
  await step("Financement du créateur", principal, new Transaction().add(SystemProgram.transfer({
    fromPubkey: principal.publicKey, toPubkey: owner, lamports: farm.deposit + 100_000_000,
  })));
  const token = await buildCreateToken(rpc, owner, {
    name: "Essai local DAMM", symbol: "ESSAI", decimals: 6, supply: "1000000", uri: "",
    revokeMint: true, revokeFreeze: true, immutableMetadata: true,
  });
  const mint = token.mint.publicKey;
  await step("Mint SPL et métadonnées", creator, token.tx, [token.mint]);
  const info = await fetchTokenInfo(rpc, mint, owner);
  assert.equal(info.metadata?.symbol, "ESSAI");
  const amm = new CpAmm(rpc);
  const tokenAAmount = new BN((info.supplyRaw * BigInt(farm.poolPercent) / 100n).toString());
  const tokenBAmount = new BN(farm.deposit);
  const nft = Keypair.generate();
  const collectFeeMode = CollectFeeMode.BothToken;
  const baseFee = getBaseFeeParams({ baseFeeMode: BaseFeeMode.FeeTimeSchedulerLinear,
    feeTimeSchedulerParam: { startingFeeBps: MIN_FEE_BPS, endingFeeBps: MIN_FEE_BPS,
      numberOfPeriod: 0, totalDuration: 0 } });
  const pool = await amm.createCustomPool({
    payer: owner, creator: owner, tokenAMint: mint, tokenBMint: NATIVE_MINT, positionNft: nft.publicKey,
    tokenAAmount, tokenBAmount, tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID,
    sqrtMinPrice: MIN_SQRT_PRICE, sqrtMaxPrice: MAX_SQRT_PRICE, collectFeeMode,
    hasAlphaVault: false, activationPoint: null, activationType: ActivationType.Slot,
    poolFees: { baseFee, compoundingFeeBps: 0, padding: 0, dynamicFee: null },
    ...amm.preparePoolCreationParams({ tokenAAmount, tokenBAmount, minSqrtPrice: MIN_SQRT_PRICE,
      maxSqrtPrice: MAX_SQRT_PRICE, collectFeeMode }),
  });
  await step("Création du pool et dépôt", creator, pool.tx, [nft]);
  const state = await amm.fetchPoolState(pool.pool);
  const feeNumerator = Buffer.from(state.poolFees.baseFee.baseFeeInfo.data).readBigUInt64LE();
  const feeBps = Number(feeNumerator) * BASIS_POINT_MAX / FEE_DENOMINATOR;
  assert.equal(feeBps, MIN_FEE_BPS);
  const position = await amm.fetchPositionState(pool.position);
  assert.ok(position.unlockedLiquidity.gtn(0));
  const currentSlot = await rpc.getSlot();
  const amountIn = new BN(10 ** info.decimals);
  const quote = amm.getQuote({ inAmount: amountIn, inputTokenMint: mint, poolState: state,
    slippage: 0, currentSlot, currentTime: (await rpc.getBlockTime(currentSlot)) ?? 0,
    tokenADecimal: info.decimals, tokenBDecimal: 9 });
  assert.ok(quote.swapOutAmount.gtn(0));
  const testSwap = async (minimumAmountOut: BN) => {
    const balance = await checkFeeReserve(owner);
    const swap = await amm.swap({ payer: owner, pool: pool.pool, inputTokenMint: mint,
      outputTokenMint: NATIVE_MINT, tokenAMint: mint, tokenBMint: NATIVE_MINT,
      tokenAVault: state.tokenAVault, tokenBVault: state.tokenBVault, tokenAProgram: TOKEN_PROGRAM_ID,
      tokenBProgram: TOKEN_PROGRAM_ID, amountIn, minimumAmountOut, poolState: state, referralTokenAccount: null });
    return { balance, simulation: await estimateCost(rpc, owner, await finalizeTx(rpc, owner, swap)) };
  };
  let insufficient = "";
  await assert.rejects(checkFeeReserve(holders[0].publicKey), (error: Error) => {
    insufficient = error.message;
    return insufficient.includes(holders[0].publicKey.toBase58()) && insufficient.includes(String(farm.feeReserve));
  });
  const allowed = await testSwap(quote.swapOutAmount);
  assert.equal(allowed.simulation.error, undefined, allowed.simulation.logs?.join("\n"));
  const rejected = await testSwap(quote.swapOutAmount.addn(1));
  assert.match(rejected.simulation.logs?.join("\n") ?? "", /ExceededSlippage/);
  const withdrawn = amm.getWithdrawQuote({ liquidityDelta: position.unlockedLiquidity, sqrtPrice: state.sqrtPrice,
    minSqrtPrice: state.sqrtMinPrice, maxSqrtPrice: state.sqrtMaxPrice, collectFeeMode,
    tokenAAmount: state.tokenAAmount, tokenBAmount: state.tokenBAmount, liquidity: state.liquidity });
  const positionNftAccount = derivePositionNftAccount(nft.publicKey);
  const creatorWsol = getAssociatedTokenAddressSync(NATIVE_MINT, owner);
  const closedByWithdrawal = [pool.position, positionNftAccount, nft.publicKey, creatorWsol];
  const positionBalances = (await rpc.getMultipleAccountsInfo(closedByWithdrawal)).map(info => {
    assert.ok(info);
    return info.lamports;
  });
  const creatorWrapped = await getAccount(rpc, creatorWsol);
  assert.equal(creatorWrapped.amount, 0n);
  assert.equal(creatorWrapped.rentExemptReserve, BigInt(positionBalances[3]));
  const vaultBefore = await getAccount(rpc, state.tokenBVault);
  const withdrawal = await step("Retrait de la position et clôture du NFT", creator, await amm.removeAllLiquidityAndClosePosition({
    owner, position: pool.position, positionNftAccount, positionState: position, poolState: state,
    currentPoint: new BN(await rpc.getSlot()), vestings: [], tokenAAmountThreshold: withdrawn.outAmountA,
    tokenBAmountThreshold: withdrawn.outAmountB,
  }));
  assert.deepEqual(await rpc.getMultipleAccountsInfo(closedByWithdrawal), [null, null, null, null]);
  const vaultAfter = await getAccount(rpc, state.tokenBVault);
  const recoveredDeposit = Number(vaultBefore.amount - vaultAfter.amount);
  assert.equal(recoveredDeposit, withdrawn.outAmountB.toNumber());
  assert.equal(withdrawal.delta[1] + withdrawal.frais, recoveredDeposit + sum(positionBalances));
  const remaining = await amm.fetchPoolState(pool.pool);
  assert.ok(remaining.liquidity.isZero(), "Le pool conserve de la liquidité.");
  const inventory = await getAccount(rpc, token.ata);
  const ataRent = await rpc.getBalance(token.ata);
  const closeMintAta = await step("Destruction des jetons de test et clôture ATA", creator, new Transaction().add(
    createBurnCheckedInstruction(token.ata, mint, owner, inventory.amount, info.decimals),
    createCloseAccountInstruction(token.ata, owner, owner),
  ));
  assert.equal(closeMintAta.delta[1] + closeMintAta.frais, ataRent);
  assert.equal(await rpc.getAccountInfo(token.ata), null);
  const creatorChange = await rpc.getBalance(owner) - farm.creatorReserve;
  await step("Restitution des fonds de test du créateur", principal, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: principal.publicKey, lamports: creatorChange }),
  ), [creator]);

  const wsol = holders.map(k => getAssociatedTokenAddressSync(NATIVE_MINT, k.publicKey));
  const provision = new Transaction();
  holders.forEach((holder, i) => provision.add(
    createAssociatedTokenAccountIdempotentInstruction(principal.publicKey, wsol[i], holder.publicKey, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: principal.publicKey, toPubkey: holder.publicKey, lamports: farm.secondaryBalance }),
  ));
  const provisioned = await step("Provisionnement des cinq titulaires et de leurs ATA", principal, provision);
  assert.deepEqual(provisioned.apres.slice(2), holders.map(() => farm.secondaryBalance));
  const wrap = new Transaction();
  holders.forEach((holder, i) => wrap.add(
    SystemProgram.transfer({ fromPubkey: holder.publicKey, toPubkey: wsol[i], lamports: farm.secondaryBalance }),
    createSyncNativeInstruction(wsol[i]),
  ));
  const wrapped = await step("Conversion des cinq soldes de test en WSOL", principal, wrap, holders);
  assert.deepEqual(wrapped.apres.slice(2), holders.map(() => 0));
  const rentProof = await Promise.all(wsol.map(async (address, i) => {
    const account = await getAccount(rpc, address);
    const total = await rpc.getBalance(address);
    assert.equal(account.amount, BigInt(farm.secondaryBalance));
    assert.ok(account.owner.equals(holders[i].publicKey));
    assert.ok(account.rentExemptReserve && account.rentExemptReserve + account.amount === BigInt(total));
    return { ata: address.toBase58(), avant: total, wsol: Number(account.amount), rent: Number(account.rentExemptReserve) };
  }));
  const refund = await step("Clôture des cinq comptes WSOL", principal, new Transaction().add(
    ...wsol.map((address, i) => createCloseAccountInstruction(address, principal.publicKey, holders[i].publicKey)),
  ), holders);
  assert.equal(refund.delta[0] + refund.frais, sum(rentProof.map(x => x.avant)));
  assert.deepEqual(await rpc.getMultipleAccountsInfo([...wsol, getAssociatedTokenAddressSync(NATIVE_MINT, owner)]),
    Array(wsol.length + 1).fill(null));

  const final = await snapshot();
  assert.deepEqual(final.slice(1), [farm.creatorReserve, ...holders.map(() => 0)]);
  const net = farm.budget - sum(final);
  const dust = Number(vaultAfter.amount);
  const fixed = net - dust;
  const fees = sum(steps.map(s => s.frais));
  const names = new Map([[mint.toBase58(), "mint SPL"], [metadataPda(rpc, mint).toBase58(), "métadonnées"],
    [pool.pool.toBase58(), "pool DAMM"], [state.tokenAVault.toBase58(), "coffre du jeton"],
    [state.tokenBVault.toBase58(), "coffre WSOL"]]);
  const persistent = [...accountChanges].filter(([key, net]) => net !== 0 && !wallets.some(w => w.toBase58() === key))
    .map(([address, lamports]) => ({ adresse: address, poste: names.get(address) ?? "autre compte", lamports }));
  assert.equal(net, fees + sum(persistent.map(p => p.lamports)));
  assert.equal(net, -sum(steps.map(s => s.deltaConsolide)));
  const fundingTx = await rpc.getTransaction(funding.signature, { commitment: "confirmed" });
  assert.ok(fundingTx?.meta && fundingTx.meta.err === null);
  const landed = await Promise.all(steps.map(async s => {
    const block = await rpc.getBlockSignatures(s.slot, "confirmed");
    const indexDansBloc = block.signatures.indexOf(s.signature);
    assert.ok(indexDansBloc >= 0, `Signature absente du bloc ${s.slot} : ${s.signature}`);
    return { ...s, indexDansBloc };
  }));
  for (let i = 1; i < landed.length; i++) {
    const previous = landed[i - 1];
    const current = landed[i];
    assert.ok(current.slot > previous.slot || (current.slot === previous.slot && current.indexDansBloc > previous.indexDansBloc),
      `Ordre des confirmations incorrect : ${previous.etape}, ${current.etape}`);
  }
  const report = { dateUTC: new Date().toISOString(), rpc: rpc.rpcEndpoint, version, genesis,
    source: upstream.rpcEndpoint.split("?")[0], programmes: cloned, fraisPoolBps: feeBps,
    financementInitial: { ...funding, fraisHorsBudgetPayesParFaucet: fundingTx.meta.fee }, budget: farm.budget,
    wallets: wallets.map((w, i) => ({ role: walletNames[i], adresse: w.toBase58(), soldeFinal: final[i] })),
    pas: landed, fraisReseau: fees, postesPersistants: persistent, coutNetLamports: net,
    coutFixeLamports: fixed, coutFixeSOL: (fixed / 1e9).toFixed(9), debitNetSOL: (net / 1e9).toFixed(9),
    reliquatWsolDansLeCoffreLamports: dust, depotRecupereLamports: recoveredDeposit,
    signaturesHorsFinancementInitial: sum(steps.map(s => s.signataires.length)),
    signatairesDistincts: new Set(steps.flatMap(s => s.signataires)).size,
    seuilLamports: 50_000_000, liquiditeFinale: remaining.liquidity.toString(), positionFermee: true,
    observationSlippage: { quantiteEntreeBrute: amountIn.toString(), minimumAccepteLamports: quote.swapOutAmount.toString(),
      minimumRefuseLamports: quote.swapOutAmount.addn(1).toString(), erreur: rejected.simulation.error,
      soldeAvantSimulation: allowed.balance, minimumFrais: farm.feeReserve, temoinInsuffisant: insufficient },
    transactionsVenteEnvoyees: 0, bundlesJito: 0, rentAtaJetonRembourse: ataRent,
    rentWsolCreateurRembourse: positionBalances[3], rentPositionEtNftRembourse: sum(positionBalances.slice(0, 3)),
    rentWsol: rentProof.map(p => ({ ...p, apres: 0 })) };
  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/damm-localnet.json", JSON.stringify(report, null, 2) + "\n");
  console.log(`Coût fixe : ${report.coutFixeSOL} SOL (${fixed} lamports). Débit net : ${report.debitNetSOL} SOL. Frais réseau : ${fees} lamports.`);
  assert.ok(fixed >= 0 && net < report.seuilLamports, JSON.stringify(persistent));
}

run().catch(error => { console.error(error); process.exitCode = 1; });
