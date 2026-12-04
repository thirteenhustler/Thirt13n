"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import { buildCreateToken, validateCreate, LIMITS } from "@/lib/token";
import { saveLaunch } from "@/lib/history";
import { explorerUrl, IS_MAINNET } from "@/lib/config";

type Form = {
  name: string; symbol: string; decimals: string; supply: string; description: string;
  website: string; twitter: string; telegram: string; discord: string; uri: string;
  revokeMint: boolean; revokeFreeze: boolean; immutable: boolean;
};

const initial: Form = {
  name: "", symbol: "", decimals: "6", supply: "1000000000", description: "",
  website: "", twitter: "", telegram: "", discord: "", uri: "",
  revokeMint: true, revokeFreeze: true, immutable: false,
};

export default function LaunchPage() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const [f, setF] = useState<Form>(initial);
  const [mode, setMode] = useState<"upload" | "uri">("upload");
  const [uploadEnabled, setUploadEnabled] = useState<boolean | null>(null);
  const [logo, setLogo] = useState<File | null>(null);
  const [logoUrl, setLogoUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ mint: string; sig: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/upload").then((r) => r.json()).then((j) => {
      setUploadEnabled(!!j.enabled);
      if (!j.enabled) setMode("uri");
    }).catch(() => { setUploadEnabled(false); setMode("uri"); });
  }, []);
  useEffect(() => {
    if (!logo) return setLogoUrl("");
    const u = URL.createObjectURL(logo);
    setLogoUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [logo]);

  const set = (k: keyof Form) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const params = useMemo(() => ({
    name: f.name, symbol: f.symbol.toUpperCase(), uri: f.uri, decimals: Number(f.decimals), supply: f.supply,
    revokeMint: f.revokeMint, revokeFreeze: f.revokeFreeze, immutableMetadata: f.immutable,
  }), [f]);
  const v = validateCreate(params);

  const uploadMetadata = async (): Promise<string> => {
    const fd = new FormData();
    for (const k of ["name", "description", "website", "twitter", "telegram", "discord"] as const) fd.append(k, (f as any)[k]);
    fd.append("symbol", params.symbol);
    if (logo) fd.append("image", logo);
    const r = await fetch("/api/upload", { method: "POST", body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Upload failed");
    return j.uri;
  };

  const launch = async () => {
    setErr("");
    if (v) return setErr(v);
    let uri = f.uri.trim();
    try {
      if (mode === "upload") {
        setBusy("Uploading logo & metadata to IPFS…");
        uri = await uploadMetadata();
        setF((o) => ({ ...o, uri }));
      }
    } catch (e: any) {
      setBusy("");
      return setErr(e.message);
    }
    setBusy("");
    const p = { ...params, uri };
    const acts = [
      `Create the mint for ${p.name} (${p.symbol}) with ${p.decimals} decimals`,
      `Mint ${Number(p.supply.replace(/,/g, "")).toLocaleString("en-US")} ${p.symbol} to your wallet`,
      `Write on-chain metadata (Metaplex)${uri ? "" : " without a metadata URI"}`,
      p.revokeMint ? "Revoke the mint authority — supply fixed forever" : "Keep the mint authority (you can mint more later)",
      p.revokeFreeze ? "Revoke the freeze authority" : "Keep the freeze authority",
      p.immutableMetadata ? "Make metadata immutable" : "Keep metadata editable (you remain update authority)",
    ];
    const irrev = [p.revokeMint && "mint authority", p.revokeFreeze && "freeze authority", p.immutableMetadata && "metadata update authority"].filter(Boolean);
    let mintAddr = "";
    run({
      title: `Launch ${p.symbol}`,
      actions: acts,
      irreversible: irrev.length ? `You are permanently giving up the ${irrev.join(", ")}. Nobody — including you — will ever be able to get ${irrev.length > 1 ? "them" : "it"} back.` : undefined,
      costNote: "Includes ≈0.01 SOL Metaplex protocol fee for the metadata account, plus account rent.",
      build: async () => {
        const r = await buildCreateToken(connection, publicKey!, p);
        mintAddr = r.mint.publicKey.toBase58();
        return { tx: r.tx, signers: [r.mint] };
      },
      onDone: (sig) => {
        saveLaunch({ mint: mintAddr, name: p.name, symbol: p.symbol, sig, at: Date.now() });
        setDone({ mint: mintAddr, sig });
      },
    });
  };

  if (done)
    return (
      <div className="card" style={{ maxWidth: 640, margin: "40px auto" }} data-testid="launch-done">
        <span className="kicker"><i /> Live on-chain</span>
        <h2 style={{ fontSize: "1.8rem", margin: "12px 0 6px" }}>{params.symbol} is minted 🎉</h2>
        <p className="sub">The full supply is in your wallet. Next: open a pool or adjust authorities.</p>
        <ul className="sum">
          <li><span>Mint address</span><b className="mono small" data-testid="mint-address">{done.mint}</b></li>
          <li><span>Signature</span><b className="mono small">{done.sig.slice(0, 20)}…</b></li>
        </ul>
        <div className="inline">
          <Link className="btn primary" href={`/liquidity?mint=${done.mint}`}>Create a pool →</Link>
          <Link className="btn" href={`/manage?mint=${done.mint}`}>Manage token</Link>
          <a className="btn ghost" href={explorerUrl("address", done.mint)} target="_blank" rel="noreferrer">Explorer ↗</a>
          <button className="btn ghost" onClick={() => { setDone(null); setF(initial); setLogo(null); }}>Launch another</button>
        </div>
      </div>
    );

  return (
    <>
      <div className="page-head">
        <h1>Launch a token</h1>
        <p>Everything below ends up in one transaction. You will see the exact cost before your wallet opens.</p>
      </div>
      <div className="two-col">
        <div>
          <div className="card">
            <h2>Identity</h2>
            <p className="sub">Shown in wallets, explorers and DEX screeners.</p>
            <div className="row2">
              <div className="field">
                <label>Name <small>{new TextEncoder().encode(f.name).length}/{LIMITS.name}</small></label>
                <input className="input" value={f.name} onChange={set("name")} placeholder="e.g. Midnight Pigeon" maxLength={32} data-testid="name" />
              </div>
              <div className="field">
                <label>Symbol <small>{f.symbol.length}/{LIMITS.symbol}</small></label>
                <input className="input mono" value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value.toUpperCase().replace(/\s/g, "") })} placeholder="PIGEON" maxLength={10} data-testid="symbol" />
              </div>
            </div>
            <div className="row2">
              <div className="field">
                <label>Decimals <small>0–9 · 6 is standard</small></label>
                <select className="input" value={f.decimals} onChange={set("decimals")} data-testid="decimals">
                  {Array.from({ length: 10 }, (_, i) => <option key={i} value={i}>{i}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Total supply</label>
                <input className="input mono" value={f.supply} onChange={set("supply")} inputMode="decimal" data-testid="supply" />
              </div>
            </div>
          </div>

          <div className="card">
            <h2>Metadata</h2>
            <p className="sub">Logo, description and socials live in a JSON file referenced on-chain by URI.</p>
            <div className="seg">
              <button className={mode === "upload" ? "on" : ""} onClick={() => setMode("upload")} disabled={uploadEnabled === false}>Upload to IPFS</button>
              <button className={mode === "uri" ? "on" : ""} onClick={() => setMode("uri")} data-testid="mode-uri">Paste metadata URI</button>
            </div>
            {uploadEnabled === false && <p className="note warn" style={{ marginTop: 0 }}>IPFS upload is off (no <span className="mono">PINATA_JWT</span> configured). Paste an existing metadata JSON URI, or leave it empty.</p>}
            {mode === "upload" ? (
              <>
                <div className="drop" onClick={() => fileRef.current?.click()}>
                  <div className="thumb">{logoUrl ? <img src={logoUrl} alt="logo" /> : "+"}</div>
                  <div>
                    <b>{logo ? logo.name : "Upload logo"}</b>
                    <div className="muted small">PNG, JPG, GIF or WEBP · square · max 2 MB</div>
                  </div>
                  <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => setLogo(e.target.files?.[0] || null)} />
                </div>
                <div className="field" style={{ marginTop: 14 }}>
                  <label>Description</label>
                  <textarea className="input" value={f.description} onChange={set("description")} placeholder="What is this token about?" maxLength={1000} />
                </div>
                <div className="row2">
                  <div className="field"><label>Website</label><input className="input" value={f.website} onChange={set("website")} placeholder="https://" /></div>
                  <div className="field"><label>X / Twitter</label><input className="input" value={f.twitter} onChange={set("twitter")} placeholder="https://x.com/…" /></div>
                </div>
                <div className="row2">
                  <div className="field"><label>Telegram</label><input className="input" value={f.telegram} onChange={set("telegram")} placeholder="https://t.me/…" /></div>
                  <div className="field"><label>Discord</label><input className="input" value={f.discord} onChange={set("discord")} placeholder="https://discord.gg/…" /></div>
                </div>
              </>
            ) : (
              <div className="field">
                <label>Metadata URI <small>{f.uri.length}/{LIMITS.uri}</small></label>
                <input className="input mono" value={f.uri} onChange={set("uri")} placeholder="https://…/metadata.json or ipfs gateway link" data-testid="uri" />
              </div>
            )}
          </div>

          <div className="card">
            <h2>Authorities</h2>
            <p className="sub">Traders check these first. Revoked = permanent. Kept = you can change it later on the Manage page.</p>
            <label className={`opt ${f.revokeMint ? "on" : ""}`}>
              <input type="checkbox" checked={f.revokeMint} onChange={set("revokeMint")} data-testid="revoke-mint" />
              <div><b>Revoke mint authority</b><span>Supply becomes fixed forever. Keep it only if you plan to mint more.</span></div>
            </label>
            <label className={`opt ${f.revokeFreeze ? "on" : ""}`}>
              <input type="checkbox" checked={f.revokeFreeze} onChange={set("revokeFreeze")} data-testid="revoke-freeze" />
              <div><b>Revoke freeze authority</b><span>Nobody can freeze holders&apos; tokens. Most DEX scanners flag tokens that keep it.</span></div>
            </label>
            <label className={`opt ${f.immutable ? "on" : ""}`}>
              <input type="checkbox" checked={f.immutable} onChange={set("immutable")} data-testid="immutable" />
              <div><b>Make metadata immutable</b><span>Name, symbol and logo can never change. You can also do this later.</span></div>
            </label>
          </div>
        </div>

        <aside className="card sticky">
          <p className="label">Preview</p>
          <div className="preview-token">
            <div className="av">{logoUrl ? <img src={logoUrl} alt="" /> : (f.symbol || "?").slice(0, 3)}</div>
            <div>
              <b style={{ fontSize: "1.1rem" }}>{f.name || "Token name"}</b>
              <div className="mono muted small">${f.symbol || "SYMBOL"}</div>
            </div>
          </div>
          <ul className="sum">
            <li><span>Supply</span><b className="mono">{f.supply || "—"}</b></li>
            <li><span>Decimals</span><b className="mono">{f.decimals}</b></li>
            <li><span>Mint authority</span><b>{f.revokeMint ? <span className="tag ok">revoked</span> : <span className="tag warn">you</span>}</b></li>
            <li><span>Freeze authority</span><b>{f.revokeFreeze ? <span className="tag ok">revoked</span> : <span className="tag warn">you</span>}</b></li>
            <li><span>Metadata</span><b>{f.immutable ? <span className="tag ok">immutable</span> : <span className="tag warn">editable</span>}</b></li>
            <li><span>Est. network cost</span><b className="mono">≈ 0.0186 SOL</b></li>
            <li><span>Service fee</span><b className="mono">0</b></li>
          </ul>
          {IS_MAINNET && <p className="note warn" style={{ marginTop: 0 }}>You are on <b>mainnet</b>: this costs real SOL.</p>}
          {err && <p className="err" data-testid="launch-error">{err}</p>}
          <button className="btn primary block lg" onClick={launch} disabled={!!busy || !publicKey} data-testid="launch-btn">
            {busy || (publicKey ? "Review & launch" : "Connect a wallet first")}
          </button>
          {v && f.name && <p className="hint">{v}</p>}
        </aside>
      </div>
    </>
  );
}
