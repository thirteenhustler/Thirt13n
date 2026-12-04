import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import { PRIORITY_MICROLAMPORTS } from "./config";

export const LAMPORTS = 1_000_000_000;

export type CostEstimate = {
  /** Net lamports leaving the wallet (fees + rent + protocol fees + deposits). Negative = you receive SOL. */
  totalDebit: number;
  /** Network transaction fee (signatures + priority). */
  networkFee: number;
  /** Everything else: rent deposits, protocol fees, SOL deposited into pools. */
  otherDebit: number;
  computeUnits?: number;
  error?: string;
  logs?: string[];
};

/** Prepend optional priority fee instruction. */
export function withPriority(ixs: TransactionInstruction[]): TransactionInstruction[] {
  if (!PRIORITY_MICROLAMPORTS) return ixs;
  if (ixs.some((ix) => ix.programId.equals(ComputeBudgetProgram.programId))) return ixs;
  return [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }), ...ixs];
}

export async function buildTx(
  connection: Connection,
  payer: PublicKey,
  ixs: TransactionInstruction[],
): Promise<Transaction> {
  const tx = new Transaction();
  tx.add(...withPriority(ixs));
  tx.feePayer = payer;
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.lastValidBlockHeight = lastValidBlockHeight;
  return tx;
}

/** Normalise an SDK-built legacy tx (priority, payer, fresh blockhash). */
export async function finalizeTx(connection: Connection, payer: PublicKey, tx: Transaction): Promise<Transaction> {
  return buildTx(connection, payer, tx.instructions);
}

/**
 * Simulate a tx and measure exactly how many lamports leave the payer:
 * pre-balance minus simulated post-balance, plus the network fee.
 */
export async function estimateCost(connection: Connection, payer: PublicKey, tx: Transaction): Promise<CostEstimate> {
  const message = tx.compileMessage();
  const vtx = new VersionedTransaction(message);
  const feeRes = await connection.getFeeForMessage(message, "confirmed");
  const networkFee = feeRes.value ?? 5000 * message.header.numRequiredSignatures;
  const pre = await connection.getBalance(payer, "confirmed");
  const sim = await connection.simulateTransaction(vtx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [payer.toBase58()] },
  });
  const post = sim.value.accounts?.[0]?.lamports;
  if (sim.value.err || post == null) {
    return {
      totalDebit: networkFee,
      networkFee,
      otherDebit: 0,
      error: sim.value.err ? JSON.stringify(sim.value.err) : "simulation returned no account",
      logs: sim.value.logs ?? undefined,
    };
  }
  // The simulated post-balance already includes the network fee.
  // Can be negative when the tx pays you (remove liquidity, swap out...).
  const total = pre - post;
  return {
    totalDebit: total,
    networkFee,
    otherDebit: total - networkFee,
    computeUnits: sim.value.unitsConsumed ?? undefined,
  };
}

export function sol(lamports: number, digits = 6): string {
  return (lamports / LAMPORTS).toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** Signer abstraction: browser wallet or Node keypair. */
export type TxSigner = {
  publicKey: PublicKey;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
};

export function keypairSigner(kp: Keypair): TxSigner {
  return {
    publicKey: kp.publicKey,
    signTransaction: async (tx) => {
      tx.partialSign(kp);
      return tx;
    },
  };
}

/** Sign (extra keypairs first, then wallet) and send; waits for confirmation. */
export async function signAndSend(
  connection: Connection,
  signer: TxSigner,
  tx: Transaction,
  extraSigners: Keypair[] = [],
): Promise<string> {
  if (extraSigners.length) tx.partialSign(...extraSigners);
  const signed = await signer.signTransaction(tx);
  const sig = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false, maxRetries: 3 });
  const res = await connection.confirmTransaction(
    { signature: sig, blockhash: tx.recentBlockhash!, lastValidBlockHeight: tx.lastValidBlockHeight! },
    "confirmed",
  );
  if (res.value.err) throw new Error(`Transaction failed: ${JSON.stringify(res.value.err)} (${sig})`);
  return sig;
}
