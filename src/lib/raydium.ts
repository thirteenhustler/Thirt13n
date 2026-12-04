/**
 * Liquidity via Raydium CPMM (constant-product, no OpenBook market needed).
 * Mainnet program CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C, devnet DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb.
 * Pool creation costs a 0.15 SOL Raydium protocol fee (read live from the fee-tier config) + account rent.
 * LP = an SPL token in your wallet: withdraw it, or burn it to lock liquidity forever.
 */
import BN from "bn.js";
import Decimal from "decimal.js";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getMint, createBurnCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  Raydium,
  TxVersion,
  Percent,
  CurveCalculator,
  FeeOn,
  CREATE_CPMM_POOL_PROGRAM,
  CREATE_CPMM_POOL_FEE_ACC,
  DEVNET_PROGRAM_ID,
  getCpmmPdaAmmConfigId,
  getCpmmPdaPoolId,
  CpmmConfigInfoLayout,
  CpmmPoolInfoLayout,
  ApiCpmmConfigInfo,
} from "@raydium-io/raydium-sdk-v2";
import { IS_MAINNET } from "./config";
import { buildTx, finalizeTx } from "./tx";
import { toRaw, fromRaw } from "./token";

/** Measured pool-creation overhead (rent + network fee) on top of the 0.15 SOL Raydium protocol fee. */
export const CPMM_CREATE_OVERHEAD_LAMPORTS = 42_161_720;

export const CPMM_PROGRAM: PublicKey = IS_MAINNET ? CREATE_CPMM_POOL_PROGRAM : DEVNET_PROGRAM_ID.CREATE_CPMM_POOL_PROGRAM;
export const CPMM_FEE_ACC: PublicKey = IS_MAINNET ? CREATE_CPMM_POOL_FEE_ACC : DEVNET_PROGRAM_ID.CREATE_CPMM_POOL_FEE_ACC;
const MAX_CONFIGS = 16;

async function sdk(c: Connection, owner: PublicKey): Promise<Raydium> {
  return Raydium.load({
    connection: c,
    owner,
    cluster: IS_MAINNET ? "mainnet" : "devnet",
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "confirmed",
  });
}

export type FeeTier = ApiCpmmConfigInfo & { pubkey: PublicKey; feePct: number; createFeeSol: number };
let tierCache: { ep: string; tiers: FeeTier[] } | null = null;

/** Fee tiers read directly from the on-chain AmmConfig accounts (no API needed). */
export async function fetchFeeTiers(c: Connection): Promise<FeeTier[]> {
  if (tierCache?.ep === c.rpcEndpoint) return tierCache.tiers;
  const ids = Array.from({ length: MAX_CONFIGS }, (_, i) => getCpmmPdaAmmConfigId(CPMM_PROGRAM, i).publicKey);
  const accs = await c.getMultipleAccountsInfo(ids, "confirmed");
  const tiers: FeeTier[] = [];
  accs.forEach((a, i) => {
    if (!a) return;
    const d: any = CpmmConfigInfoLayout.decode(a.data);
    if (d.disableCreatePool) return;
    tiers.push({
      id: ids[i].toBase58(),
      pubkey: ids[i],
      index: d.index,
      protocolFeeRate: d.protocolFeeRate.toNumber(),
      tradeFeeRate: d.tradeFeeRate.toNumber(),
      fundFeeRate: d.fundFeeRate.toNumber(),
      createPoolFee: d.createPoolFee.toString(),
      creatorFeeRate: d.creatorFeeRate?.toNumber?.() ?? 0,
      feePct: d.tradeFeeRate.toNumber() / 10_000,
      createFeeSol: d.createPoolFee.toNumber() / 1e9,
    });
  });
  // one entry per distinct trade fee, lowest index first
  const seen = new Set<number>();
  const uniq = tiers.filter((t) => (seen.has(t.tradeFeeRate) ? false : (seen.add(t.tradeFeeRate), true))).sort((a, b) => a.tradeFeeRate - b.tradeFeeRate);
  tierCache = { ep: c.rpcEndpoint, tiers: uniq };
  return uniq;
}

async function tokenProgramOf(c: Connection, mint: PublicKey): Promise<PublicKey> {
  const info = await c.getAccountInfo(mint);
  if (!info) throw new Error("Mint not found");
  return info.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

const sortMints = (a: PublicKey, b: PublicKey) => (Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a]);

/** Every possible CPMM token/SOL pool address for this mint (one per fee tier). */
export async function candidatePools(c: Connection, mint: PublicKey): Promise<PublicKey[]> {
  const ids = Array.from({ length: MAX_CONFIGS }, (_, i) => getCpmmPdaAmmConfigId(CPMM_PROGRAM, i).publicKey);
  const [m0, m1] = sortMints(mint, NATIVE_MINT);
  return ids.map((cfg) => getCpmmPdaPoolId(CPMM_PROGRAM, cfg, m0, m1).publicKey);
}

export type PoolView = {
  id: PublicKey;
  tokenMint: PublicKey;
  tokenIsA: boolean;
  tokenDecimals: number;
  lpMint: PublicKey;
  lpDecimals: number;
  lpSupply: BN;
  tokenReserve: BN;
  solReserve: BN;
  feePct: number;
  priceSol: number;
  /** wallet data */
  lpBalance: BN;
  shareTokens: BN;
  shareSol: BN;
};

async function decodePools(c: Connection, ids: PublicKey[]): Promise<{ id: PublicKey; data: any }[]> {
  const out: { id: PublicKey; data: any }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const accs = await c.getMultipleAccountsInfo(chunk, "confirmed");
    accs.forEach((a, j) => {
      if (a && a.owner.equals(CPMM_PROGRAM)) out.push({ id: chunk[j], data: CpmmPoolInfoLayout.decode(a.data) });
    });
  }
  return out;
}

async function toView(c: Connection, owner: PublicKey | null, id: PublicKey, d: any, tiers: FeeTier[]): Promise<PoolView | null> {
  const aIsSol = d.mintA.equals(NATIVE_MINT);
  const bIsSol = d.mintB.equals(NATIVE_MINT);
  if (!aIsSol && !bIsSol) return null;
  const tokenIsA = !aIsSol;
  const [va, vb] = await Promise.all([c.getTokenAccountBalance(d.vaultA, "confirmed"), c.getTokenAccountBalance(d.vaultB, "confirmed")]);
  // reserves exclude protocol/fund/creator fees still sitting in the vaults
  const resA = new BN(va.value.amount).sub(d.protocolFeesMintA).sub(d.fundFeesMintA).sub(d.creatorFeesMintA ?? new BN(0));
  const resB = new BN(vb.value.amount).sub(d.protocolFeesMintB).sub(d.fundFeesMintB).sub(d.creatorFeesMintB ?? new BN(0));
  const tokenReserve = tokenIsA ? resA : resB;
  const solReserve = tokenIsA ? resB : resA;
  const tokenDecimals = tokenIsA ? d.mintDecimalA : d.mintDecimalB;
  let lpBalance = new BN(0);
  if (owner) {
    try {
      const b = await c.getTokenAccountBalance(getAssociatedTokenAddressSync(d.mintLp, owner), "confirmed");
      lpBalance = new BN(b.value.amount);
    } catch {}
  }
  const lpSupply: BN = d.lpAmount;
  const share = (x: BN) => (lpSupply.isZero() ? new BN(0) : x.mul(lpBalance).div(lpSupply));
  const tier = tiers.find((t) => t.pubkey.equals(d.configId));
  const priceSol = Number(solReserve.toString()) / 1e9 / (Number(tokenReserve.toString()) / 10 ** tokenDecimals || 1);
  return {
    id,
    tokenMint: tokenIsA ? d.mintA : d.mintB,
    tokenIsA,
    tokenDecimals,
    lpMint: d.mintLp,
    lpDecimals: d.lpDecimals,
    lpSupply,
    tokenReserve,
    solReserve,
    feePct: tier?.feePct ?? 0,
    priceSol,
    lpBalance,
    shareTokens: share(tokenReserve),
    shareSol: share(solReserve),
  };
}

/** Existing token/SOL CPMM pools for a mint (all fee tiers). */
export async function findPools(c: Connection, mint: PublicKey, owner: PublicKey | null = null): Promise<PoolView[]> {
  const tiers = await fetchFeeTiers(c);
  const pools = await decodePools(c, await candidatePools(c, mint));
  const views = await Promise.all(pools.map((p) => toView(c, owner, p.id, p.data, tiers)));
  return views.filter(Boolean).sort((a, b) => b!.solReserve.cmp(a!.solReserve)) as PoolView[];
}

/** LP positions of the wallet: pools for every token it holds + pools remembered by the UI. */
export async function listPositions(c: Connection, owner: PublicKey, extraPoolIds: string[] = []): Promise<PoolView[]> {
  const tiers = await fetchFeeTiers(c);
  const held = await c.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  const mints = [...new Set(held.value.map((a) => (a.account.data as any).parsed.info.mint as string))].filter((m) => m !== NATIVE_MINT.toBase58());
  const ids: PublicKey[] = [];
  for (const m of mints) ids.push(...(await candidatePools(c, new PublicKey(m))));
  for (const e of extraPoolIds) {
    try { ids.push(new PublicKey(e)); } catch {}
  }
  const uniq = [...new Map(ids.map((i) => [i.toBase58(), i])).values()];
  const pools = await decodePools(c, uniq);
  const views = (await Promise.all(pools.map((p) => toView(c, owner, p.id, p.data, tiers)))).filter(Boolean) as PoolView[];
  return views.filter((v) => !v.lpBalance.isZero());
}

/* ---------------- transactions ---------------- */

export type CreatePoolParams = { mint: PublicKey; tokenAmount: string; solAmount: string; tierIndex: number };

export async function buildCreatePool(c: Connection, owner: PublicKey, p: CreatePoolParams) {
  const tiers = await fetchFeeTiers(c);
  const tier = tiers.find((t) => t.index === p.tierIndex);
  if (!tier) throw new Error("Unknown fee tier");
  const tokenProgram = await tokenProgramOf(c, p.mint);
  const dec = (await getMint(c, p.mint, "confirmed", tokenProgram)).decimals;
  const tokenRaw = new BN(toRaw(p.tokenAmount, dec).toString());
  const solRaw = new BN(toRaw(p.solAmount, 9).toString());
  if (tokenRaw.isZero() || solRaw.isZero()) throw new Error("Both amounts must be > 0");
  const r = await sdk(c, owner);
  const tokenInfo = { address: p.mint.toBase58(), programId: tokenProgram.toBase58(), decimals: dec };
  const solInfo = { address: NATIVE_MINT.toBase58(), programId: TOKEN_PROGRAM_ID.toBase58(), decimals: 9 };
  const { feePct, createFeeSol, pubkey, ...feeConfig } = tier;
  const res: any = await r.cpmm.createPool({
    programId: CPMM_PROGRAM,
    poolFeeAccount: CPMM_FEE_ACC,
    mintA: tokenInfo,
    mintB: solInfo,
    mintAAmount: tokenRaw,
    mintBAmount: solRaw,
    startTime: new BN(0),
    feeConfig: feeConfig as ApiCpmmConfigInfo,
    associatedOnly: false,
    ownerInfo: { useSOLBalance: true },
    txVersion: TxVersion.LEGACY,
  });
  const tx: Transaction = await finalizeTx(c, owner, res.transaction);
  return { tx, signers: res.signers ?? [], poolId: res.extInfo.address.poolId as PublicKey, lpMint: res.extInfo.address.lpMint as PublicKey, createFeeSol };
}

async function poolCtx(c: Connection, owner: PublicKey, poolId: PublicKey) {
  const r = await sdk(c, owner);
  const data = await r.cpmm.getPoolInfoFromRpc(poolId.toBase58());
  return { r, ...data };
}

/** Add liquidity sized by a SOL amount; matching token amount computed by the pool. */
export async function quoteAdd(c: Connection, owner: PublicKey, poolId: PublicKey, solAmount: string, slippagePct = 1) {
  const { r, poolInfo, rpcData } = await poolCtx(c, owner, poolId);
  const solIsA = poolInfo.mintA.address === NATIVE_MINT.toBase58();
  const res = r.cpmm.computePairAmount({
    poolInfo,
    baseReserve: rpcData.baseReserve,
    quoteReserve: rpcData.quoteReserve,
    amount: solAmount,
    slippage: new Percent(Math.round(slippagePct * 100), 10_000),
    baseIn: solIsA,
    epochInfo: await r.fetchEpochInfo(),
  });
  return { tokenNeeded: res.anotherAmount.amount as BN, maxToken: res.maxAnotherAmount.amount as BN, decimals: solIsA ? poolInfo.mintB.decimals : poolInfo.mintA.decimals };
}

export async function buildAddLiquidity(c: Connection, owner: PublicKey, poolId: PublicKey, solAmount: string, slippagePct = 1) {
  const { r, poolInfo, poolKeys } = await poolCtx(c, owner, poolId);
  const solIsA = poolInfo.mintA.address === NATIVE_MINT.toBase58();
  const res: any = await r.cpmm.addLiquidity({
    poolInfo,
    poolKeys,
    inputAmount: new BN(toRaw(solAmount, 9).toString()),
    slippage: new Percent(Math.round(slippagePct * 100), 10_000),
    baseIn: solIsA,
    txVersion: TxVersion.LEGACY,
  });
  return finalizeTx(c, owner, res.transaction);
}

/** Withdraw `lpRaw` LP tokens (use the full balance for "remove all"). */
export async function buildWithdraw(c: Connection, owner: PublicKey, poolId: PublicKey, lpRaw: BN, slippagePct = 1) {
  if (lpRaw.isZero()) throw new Error("Nothing to withdraw");
  const { r, poolInfo, poolKeys } = await poolCtx(c, owner, poolId);
  const res: any = await r.cpmm.withdrawLiquidity({
    poolInfo,
    poolKeys,
    lpAmount: lpRaw,
    slippage: new Percent(Math.round(slippagePct * 100), 10_000),
    txVersion: TxVersion.LEGACY,
    closeWsol: true,
  });
  return finalizeTx(c, owner, res.transaction);
}

/** IRREVERSIBLE: burn LP tokens = the liquidity they represent is locked in the pool forever. */
export async function buildBurnLp(c: Connection, owner: PublicKey, v: PoolView, lpRaw: BN) {
  const ata = getAssociatedTokenAddressSync(v.lpMint, owner);
  return buildTx(c, owner, [createBurnCheckedInstruction(ata, v.lpMint, owner, BigInt(lpRaw.toString()), v.lpDecimals)]);
}

export type SwapQuote = {
  poolId: PublicKey;
  inRaw: BN;
  outRaw: BN;
  minOutRaw: BN;
  feeRaw: BN;
  priceImpactPct: number;
  inDecimals: number;
  outDecimals: number;
};

/** Quote a swap token->SOL ("sell") or SOL->token ("buy") on the given (or deepest) CPMM pool. */
export async function quoteSwap(c: Connection, owner: PublicKey, mint: PublicKey, side: "sell" | "buy", amountRaw: BN, slippagePct: number, poolId?: PublicKey) {
  if (amountRaw.isZero()) throw new Error("Amount is zero");
  const pid = poolId ?? (await findPools(c, mint))[0]?.id;
  if (!pid) throw new Error("No Raydium CPMM token/SOL pool found for this token");
  const { r, poolInfo, poolKeys, rpcData } = await poolCtx(c, owner, pid);
  const inputMint = side === "sell" ? mint.toBase58() : NATIVE_MINT.toBase58();
  const baseIn = inputMint === poolInfo.mintA.address;
  const cfg: any = rpcData.configInfo!;
  const res: any = CurveCalculator.swapBaseInput(
    amountRaw,
    baseIn ? rpcData.baseReserve : rpcData.quoteReserve,
    baseIn ? rpcData.quoteReserve : rpcData.baseReserve,
    cfg.tradeFeeRate,
    cfg.creatorFeeRate ?? new BN(0),
    cfg.protocolFeeRate,
    cfg.fundFeeRate,
    rpcData.feeOn === FeeOn.BothToken || rpcData.feeOn === FeeOn.OnlyTokenB,
  );
  const out: BN = res.outputAmount;
  const minOut = out.muln(Math.round((100 - slippagePct) * 100)).divn(10_000);
  const inRes = baseIn ? rpcData.baseReserve : rpcData.quoteReserve;
  const outRes = baseIn ? rpcData.quoteReserve : rpcData.baseReserve;
  const spot = new Decimal(outRes.toString()).div(inRes.toString());
  const exec = new Decimal(out.toString()).div(amountRaw.toString());
  const impact = spot.isZero() ? 0 : spot.sub(exec).div(spot).mul(100).toNumber();
  const quote: SwapQuote = {
    poolId: pid,
    inRaw: amountRaw,
    outRaw: out,
    minOutRaw: minOut,
    feeRaw: res.tradeFee ?? new BN(0),
    priceImpactPct: impact,
    inDecimals: side === "sell" ? (baseIn ? poolInfo.mintA.decimals : poolInfo.mintB.decimals) : 9,
    outDecimals: side === "sell" ? 9 : baseIn ? poolInfo.mintB.decimals : poolInfo.mintA.decimals,
  };
  const build = async () => {
    const sw: any = await r.cpmm.swap({
      poolInfo,
      poolKeys,
      inputAmount: amountRaw,
      swapResult: res,
      slippage: slippagePct / 100,
      baseIn,
      txVersion: TxVersion.LEGACY,
    });
    return finalizeTx(c, owner, sw.transaction);
  };
  return { quote, build };
}

/** Full wallet balance of a token (raw). */
export async function tokenBalanceRaw(c: Connection, owner: PublicKey, mint: PublicKey): Promise<{ raw: BN; decimals: number }> {
  // The swap spends from the associated token account, so only that balance counts.
  const prog = await tokenProgramOf(c, mint);
  try {
    const b = await c.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner, true, prog), "confirmed");
    return { raw: new BN(b.value.amount), decimals: b.value.decimals };
  } catch {
    return { raw: new BN(0), decimals: (await getMint(c, mint, "confirmed", prog)).decimals };
  }
}

export const fmtBn = (b: BN, d: number) => fromRaw(BigInt(b.toString()), d);
