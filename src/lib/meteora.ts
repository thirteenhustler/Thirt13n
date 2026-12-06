import BN from "bn.js";
import {
  ActivationType, BaseFeeMode, CollectFeeMode, CpAmm, getBaseFeeParams,
  MAX_SQRT_PRICE, MIN_FEE_BPS, MIN_SQRT_PRICE, type PoolState,
} from "@meteora-ag/cp-amm-sdk";
import { getMint, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { toRaw } from "./token";
import { finalizeTx } from "./tx";

// Fixed base fees for customizable DAMM v2 pools, in basis points.
export const SWAP_FEES_BPS = [MIN_FEE_BPS, 5, 25, 30, 100, 400];
// Pool creation debit minus the SOL deposit in test-results/damm-localnet.json.
export const POOL_OVERHEAD_ESTIMATE = 24_655_360;

/** Lower bound shown at review, based on the opening reserves and a 1% tolerance. */
export function minimumLaunchBuy(tokens: bigint, sol: bigint, input: bigint, feeBps: number) {
  const net = input * BigInt(10_000 - feeBps) / 10_000n;
  return tokens * net / (sol + net) * 99n / 100n;
}

export async function buildLaunchBuy(connection: Connection, payer: PublicKey, poolId: PublicKey,
  mint: PublicKey, lamports: bigint, minimumTokens: bigint) {
  if (lamports <= 0n || minimumTokens <= 0n) throw new Error("Buy amount is too small");
  const amm = new CpAmm(connection);
  const pool = await amm.fetchPoolState(poolId);
  if (!pool.tokenAMint.equals(mint) || !pool.tokenBMint.equals(NATIVE_MINT)) throw new Error("Unexpected launch pool pair");
  const tx = await amm.swap({ payer, pool: poolId, poolState: pool, inputTokenMint: NATIVE_MINT, outputTokenMint: mint,
    tokenAMint: mint, tokenBMint: NATIVE_MINT, tokenAVault: pool.tokenAVault, tokenBVault: pool.tokenBVault,
    tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID, referralTokenAccount: null,
    amountIn: new BN(lamports.toString()), minimumAmountOut: new BN(minimumTokens.toString()) });
  return { tx: await finalizeTx(connection, payer, tx) };
}

type WalletPosition = Awaited<ReturnType<CpAmm["getPositionsByUser"]>>[number];
export type MeteoraPosition = WalletPosition & { pool: PoolState; tokenMint: PublicKey; decimals: number };

/** Discover the position NFTs held now, including fully locked positions and zero token balances. */
export async function listMeteoraPositions(connection: Connection, owner: PublicKey): Promise<MeteoraPosition[]> {
  const amm = new CpAmm(connection);
  const positions = await amm.getPositionsByUser(owner);
  if (!positions.length) return [];
  const ids = [...new Set(positions.map(p => p.positionState.pool.toBase58()))];
  const states = await amm.getMultiplePools(ids.map(id => new PublicKey(id)));
  const pools = new Map(ids.map((id, i) => [id, states[i]]));
  const supported = positions.flatMap(position => {
    const pool = pools.get(position.positionState.pool.toBase58());
    if (!pool || pool.tokenAFlag !== 0 || pool.tokenBFlag !== 0) return [];
    if (!pool.tokenAMint.equals(NATIVE_MINT) && !pool.tokenBMint.equals(NATIVE_MINT)) return [];
    const tokenMint = pool.tokenAMint.equals(NATIVE_MINT) ? pool.tokenBMint : pool.tokenAMint;
    return [{ ...position, pool, tokenMint }];
  });
  const mints = [...new Set(supported.map(p => p.tokenMint.toBase58()))];
  const decimals = new Map(await Promise.all(mints.map(async id => [
    id, (await getMint(connection, new PublicKey(id), "confirmed")).decimals,
  ] as const)));
  return supported.map(p => ({ ...p, decimals: decimals.get(p.tokenMint.toBase58())! }));
}

export async function buildMeteoraPool(connection: Connection, owner: PublicKey, params: {
  mint: PublicKey; tokenAmount: string; solAmount: string; feeBps: number; lockLiquidity: boolean;
}) {
  if (!SWAP_FEES_BPS.includes(params.feeBps)) throw new Error("Unsupported Meteora swap fee");
  const { decimals } = await getMint(connection, params.mint, "confirmed");
  const tokenAAmount = new BN(toRaw(params.tokenAmount, decimals).toString());
  const tokenBAmount = new BN(toRaw(params.solAmount, 9).toString());
  const nft = Keypair.generate();
  const amm = new CpAmm(connection);
  const collectFeeMode = CollectFeeMode.BothToken;
  const baseFee = getBaseFeeParams({
    baseFeeMode: BaseFeeMode.FeeTimeSchedulerLinear,
    feeTimeSchedulerParam: { startingFeeBps: params.feeBps, endingFeeBps: params.feeBps, numberOfPeriod: 0, totalDuration: 0 },
  });
  const { tx, pool } = await amm.createCustomPool({
    payer: owner, creator: owner, positionNft: nft.publicKey,
    tokenAMint: params.mint, tokenBMint: NATIVE_MINT, tokenAAmount, tokenBAmount,
    tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID,
    sqrtMinPrice: MIN_SQRT_PRICE, sqrtMaxPrice: MAX_SQRT_PRICE,
    collectFeeMode, hasAlphaVault: false, activationPoint: null, activationType: ActivationType.Slot,
    poolFees: { baseFee, compoundingFeeBps: 0, padding: 0, dynamicFee: null },
    isLockLiquidity: params.lockLiquidity,
    ...amm.preparePoolCreationParams({ tokenAAmount, tokenBAmount, minSqrtPrice: MIN_SQRT_PRICE, maxSqrtPrice: MAX_SQRT_PRICE, collectFeeMode }),
  });
  return { tx: await finalizeTx(connection, owner, tx), signers: [nft], poolId: pool };
}
