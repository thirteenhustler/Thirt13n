"use client";
import { NETWORK } from "./config";

export type Launch = { mint: string; name: string; symbol: string; logo?: string; sig: string; at: number };
const KEY = () => `t13-launches-${NETWORK}`;
export function loadLaunches(): Launch[] {
  try {
    return JSON.parse(localStorage.getItem(KEY()) || "[]");
  } catch {
    return [];
  }
}
export function saveLaunch(l: Launch) {
  const all = loadLaunches().filter((x) => x.mint !== l.mint);
  all.unshift(l);
  localStorage.setItem(KEY(), JSON.stringify(all.slice(0, 200)));
}

const PKEY = () => `t13-pools-${NETWORK}`;
export function loadPools(): string[] {
  try {
    return JSON.parse(localStorage.getItem(PKEY()) || "[]");
  } catch {
    return [];
  }
}
export function savePool(id: string) {
  const all = [id, ...loadPools().filter((x) => x !== id)];
  localStorage.setItem(PKEY(), JSON.stringify(all.slice(0, 200)));
}

export type LpStatus = "active" | "withdrawn" | "burned" | "locked";
export type PoolRecord = {
  provider?: "meteora" | "raydium";
  id: string;
  mint: string;
  initialSol: string;
  initialTokens: string;
  lpMint?: string;
  feePct?: number;
  status: LpStatus;
  at: number;
};
const RKEY = () => `t13-pool-records-${NETWORK}`;
export function loadPoolRecords(): PoolRecord[] {
  try {
    return JSON.parse(localStorage.getItem(RKEY()) || "[]");
  } catch {
    return [];
  }
}
export function savePoolRecord(r: PoolRecord) {
  const all = [r, ...loadPoolRecords().filter((x) => x.id !== r.id)];
  localStorage.setItem(RKEY(), JSON.stringify(all.slice(0, 200)));
}
export function updatePoolRecord(id: string, patch: Partial<PoolRecord>) {
  const all = loadPoolRecords();
  const i = all.findIndex((x) => x.id === id);
  if (i < 0) return;
  all[i] = { ...all[i], ...patch };
  localStorage.setItem(RKEY(), JSON.stringify(all));
}

/** Token minted but the follow-up pool tx failed or was interrupted. */
export type PendingPool = {
  mint: string;
  name: string;
  symbol: string;
  solAmount: string;
  tokenAmount: string;
  tokenSig: string;
  at: number;
} & ({ provider?: "raydium"; tierIndex: number; burnLp: boolean }
  | { provider: "meteora"; feeBps: number; lockLiquidity: boolean });
const PENDING = () => `t13-pending-pool-${NETWORK}`;
export function loadPendingPool(): PendingPool | null {
  try {
    return JSON.parse(localStorage.getItem(PENDING()) || "null");
  } catch {
    return null;
  }
}
export function savePendingPool(p: PendingPool) {
  localStorage.setItem(PENDING(), JSON.stringify(p));
}
export function clearPendingPool(mint?: string) {
  const cur = loadPendingPool();
  if (mint && cur && cur.mint !== mint) return;
  localStorage.removeItem(PENDING());
}

export function liquidityResumeHref(p: { mint: string; solAmount: string; tokenAmount: string; tierIndex: number; burnLp?: boolean }) {
  const q = new URLSearchParams({
    mint: p.mint,
    sol: p.solAmount,
    tokens: p.tokenAmount,
    tier: String(p.tierIndex),
  });
  if (p.burnLp) q.set("burn", "1");
  return `/liquidity?${q.toString()}`;
}
