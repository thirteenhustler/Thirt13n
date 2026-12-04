/**
 * Uploads the logo + metadata JSON to IPFS through Pinata (server-side, the JWT never reaches the browser).
 * GET  -> { enabled } so the UI knows whether uploads are available.
 * POST multipart: image (file, optional), name, symbol, description, website, twitter, telegram, discord
 */
import { NextResponse } from "next/server";
export const runtime = "nodejs";

const JWT = process.env.PINATA_JWT || "";
const GATEWAY = (process.env.PINATA_GATEWAY || "https://gateway.pinata.cloud").replace(/\/$/, "");
const API = (process.env.PINATA_API_URL || "https://api.pinata.cloud").replace(/\/$/, "");
const MAX_IMG = 2 * 1024 * 1024;

export async function GET() {
  return NextResponse.json({ enabled: !!JWT });
}

async function pin(body: FormData | string, json: boolean): Promise<string> {
  const r = await fetch(`${API}/pinning/${json ? "pinJSONToIPFS" : "pinFileToIPFS"}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${JWT}`, ...(json ? { "Content-Type": "application/json" } : {}) },
    body,
  });
  if (!r.ok) throw new Error(`Pinata ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return `${GATEWAY}/ipfs/${j.IpfsHash}`;
}

export async function POST(req: Request) {
  if (!JWT) return NextResponse.json({ error: "PINATA_JWT is not configured. Paste an existing metadata URI instead." }, { status: 400 });
  try {
    const f = await req.formData();
    const s = (k: string) => String(f.get(k) || "").trim();
    let image = s("imageUrl");
    const file = f.get("image");
    if (file && typeof file !== "string" && file.size > 0) {
      if (file.size > MAX_IMG) throw new Error("Logo must be under 2 MB");
      if (!/^image\//.test(file.type)) throw new Error("Logo must be an image");
      const fd = new FormData();
      fd.append("file", file, file.name || "logo.png");
      fd.append("pinataMetadata", JSON.stringify({ name: `${s("symbol") || "token"}-logo` }));
      image = await pin(fd, false);
    }
    const ext: Record<string, string> = {};
    for (const k of ["website", "twitter", "telegram", "discord"]) if (s(k)) ext[k] = s(k);
    const meta = {
      name: s("name"),
      symbol: s("symbol"),
      description: s("description"),
      image,
      ...(ext.website ? { external_url: ext.website } : {}),
      extensions: ext,
      properties: image ? { files: [{ uri: image, type: file && typeof file !== "string" ? file.type : "image/png" }], category: "image" } : undefined,
    };
    const uri = await pin(JSON.stringify({ pinataContent: meta, pinataMetadata: { name: `${meta.symbol || "token"}-metadata.json` } }), true);
    return NextResponse.json({ uri, image, metadata: meta });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Upload failed" }, { status: 500 });
  }
}
