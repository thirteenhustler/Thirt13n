import Link from "next/link";
import { Connection, PublicKey } from "@solana/web3.js";
import { NETWORK_LABEL, NETWORK, RPC_URL } from "@/lib/config";
import { readCloneSource } from "@/lib/token";
import LaunchForm from "./LaunchForm";

export default async function LaunchPage({ searchParams }: {
  searchParams: Promise<{ clone?: string | string[] }>;
}) {
  const { clone } = await searchParams;
  if (clone === undefined) return <LaunchForm key="new" />;

  try {
    let mint: PublicKey;
    try {
      mint = new PublicKey(typeof clone === "string" ? clone.trim() : "");
    } catch {
      throw new Error("Enter a valid Solana mint address.");
    }
    const source = await readCloneSource(new Connection(RPC_URL, "confirmed"), mint);
    return <LaunchForm key={source.mint} source={source} />;
  } catch (error) {
    return (
      <section className="card">
        <h1>Couldn’t import this token</h1>
        <p role="alert">{error instanceof Error && !/https?:\/\//i.test(error.message) ? error.message : "The network request failed. Please try again."}</p>
        <p className="hint">Use the token’s mint address on {NETWORK_LABEL[NETWORK]}.</p>
        <Link className="btn" href="/#clone-token">Try another address</Link>
      </section>
    );
  }
}
