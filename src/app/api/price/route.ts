import { NextResponse } from "next/server";
export const revalidate = 60;
export async function GET() {
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true", { next: { revalidate: 60 } });
    const j = await r.json();
    return NextResponse.json({ usd: j?.solana?.usd ?? null, change24h: j?.solana?.usd_24h_change ?? null });
  } catch {
    return NextResponse.json({ usd: null, change24h: null });
  }
}
