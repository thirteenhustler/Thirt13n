import { clusterApiUrl } from "@solana/web3.js";

export type Network = "devnet" | "mainnet-beta" | "localnet";

const raw = (process.env.NEXT_PUBLIC_SOLANA_NETWORK || "devnet").trim();
export const NETWORK: Network =
  raw === "mainnet" || raw === "mainnet-beta" ? "mainnet-beta" : raw === "localnet" ? "localnet" : "devnet";

export const IS_MAINNET = NETWORK === "mainnet-beta";

export const RPC_URL: string =
  (process.env.NEXT_PUBLIC_RPC_URL || "").trim() ||
  (NETWORK === "localnet" ? "http://127.0.0.1:8899" : clusterApiUrl(NETWORK));

/** Optional priority fee in micro-lamports per compute unit (0 = none). */
export const PRIORITY_MICROLAMPORTS = Number(process.env.NEXT_PUBLIC_PRIORITY_MICROLAMPORTS || 0) || 0;

/** Dev-only burner wallet for automated tests. Never enabled on mainnet. */
export const ENABLE_BURNER = !IS_MAINNET && process.env.NEXT_PUBLIC_ENABLE_BURNER === "1";

export const NETWORK_LABEL: Record<Network, string> = {
  devnet: "Devnet",
  "mainnet-beta": "Mainnet",
  localnet: "Localnet",
};

export function explorerUrl(kind: "tx" | "address", id: string): string {
  const base = `https://explorer.solana.com/${kind}/${id}`;
  if (NETWORK === "mainnet-beta") return base;
  if (NETWORK === "devnet") return `${base}?cluster=devnet`;
  return `${base}?cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}`;
}
