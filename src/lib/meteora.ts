import BN from "bn.js";
import {
  ActivationType, BaseFeeMode, CollectFeeMode, CpAmm, getBaseFeeParams,
  MAX_SQRT_PRICE, MIN_FEE_BPS, MIN_SQRT_PRICE,
} from "@meteora-ag/cp-amm-sdk";
import { getMint, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { toRaw } from "./token";
import { finalizeTx } from "./tx";

// Fixed base fees for customizable DAMM v2 pools, in basis points.
export const SWAP_FEES_BPS = [MIN_FEE_BPS, 5, 25, 30, 100, 400];
// Pool creation debit minus the SOL deposit in test-results/damm-localnet.json.
export const POOL_OVERHEAD_ESTIMATE = 24_655_360;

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
