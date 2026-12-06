import { Connection, PublicKey } from "@solana/web3.js";
import { RPC_URL } from "@/lib/config";
import { readCloneSource } from "@/lib/token";

export async function GET(req: Request) {
  let mint: PublicKey;
  try {
    mint = new PublicKey(new URL(req.url).searchParams.get("mint") || "");
  } catch {
    return Response.json({ error: "Invalid mint address" }, { status: 400 });
  }
  try {
    const { name, symbol, uri } = await readCloneSource(new Connection(RPC_URL, "confirmed"), mint);
    return Response.json({ name, symbol, uri }, { headers: { "Cache-Control": "public, max-age=30" } });
  } catch {
    return Response.json({ error: "Token metadata unavailable" }, { status: 422 });
  }
}
