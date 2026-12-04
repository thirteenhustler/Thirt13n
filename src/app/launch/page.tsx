"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import { buildCreateToken, buildCreateTokenWithMint, validateCreate, LIMITS, toRaw, fromRaw } from "@/lib/token";
import * as R from "@/lib/raydium";
import { estimateCost, LAMPORTS } from "@/lib/tx";
import { saveLaunch, savePool, savePoolRecord, savePendingPool, clearPendingPool, loadPendingPool, liquidityResumeHref, updatePoolRecord } from "@/lib/history";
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

type Done = {
  mint: string;
  sig: string;
  poolId?: string;
  poolSig?: string;
  burnSig?: string;
  pendingPool?: boolean;
  poolError?: string;
  solAmount?: string;
  tokenAmount?: string;
  tierIndex?: number;
  burnLp?: boolean;
};

function depositRaw(supply: string, decimals: number, mode: "pct" | "amt", pct: string, amount: string): bigint {
  const total = toRaw(supply || "0", decimals);
  if (mode === "amt") return toRaw(amount || "0", decimals);
  const p = Number(pct);
  if (!Number.isFinite(p) || p <= 0 || p > 100) throw new Error("Percent must be between 0 and 100");
  return (total * BigInt(Math.round(p * 100))) / 10000n;
}

export default function LaunchPage() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run, runFlow } = useTx();
  const [f, setF] = useState<Form>(initial);
  const [mode, setMode] = useState<"upload" | "uri">("upload");
  const [uploadEnabled, setUploadEnabled] = useState<boolean | null>(null);
  const [logo, setLogo] = useState<File | null>(null);
  const [logoUrl, setLogoUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [liqOn, setLiqOn] = useState(true);
  const [liqSol, setLiqSol] = useState("1");
  const [liqMode, setLiqMode] = useState<"pct" | "amt">("pct");
  const [liqPct, setLiqPct] = useState("80");
  const [liqAmt, setLiqAmt] = useState("");
  const [tiers, setTiers] = useState<R.FeeTier[]>([]);
  const [tierIndex, setTierIndex] = useState<number | null>(null);
  const [burnLp, setBurnLp] = useState(false);
  const [pending, setPending] = useState<ReturnType<typeof loadPendingPool>>(null);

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
  useEffect(() => {
    R.fetchFeeTiers(connection).then((t) => {
      setTiers(t);
      setTierIndex((cur) => cur ?? (t.find((x) => x.feePct === 0.25) || t[0])?.index ?? null);
    }).catch(() => {});
  }, [connection]);
  useEffect(() => { setPending(loadPendingPool()); }, [done]);

  const set = (k: keyof Form) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const params = useMemo(() => ({
    name: f.name, symbol: f.symbol.toUpperCase(), uri: f.uri, decimals: Number(f.decimals), supply: f.supply,
    revokeMint: f.revokeMint, revokeFreeze: f.revokeFreeze, immutableMetadata: f.immutable,
  }), [f]);
  const v = validateCreate(params);
  const selTier = tiers.find((t) => t.index === tierIndex);

  let depDisplay = "—";
  let depError = "";
  let depRaw = 0n;
  if (liqOn) {
    try {
      depRaw = depositRaw(f.supply || "0", Number(f.decimals), liqMode, liqPct, liqAmt);
      depDisplay = fromRaw(depRaw, Number(f.decimals));
      const total = toRaw(f.supply || "0", Number(f.decimals));
      if (depRaw <= 0n) depError = "Deposit must be greater than 0";
      else if (depRaw > total) depError = "Deposit cannot exceed total supply";
    } catch (e: any) {
      depError = e.message;
    }
  }
  const solNum = Number(String(liqSol).replace(/,/g, ""));
  const liqValid = !liqOn || (!depError && solNum > 0 && !!selTier);
  const openPrice = liqOn && solNum > 0 && depRaw > 0n
    ? solNum / (Number(depRaw) / 10 ** Number(f.decimals))
    : 0;

  const tokenCostEst = 0.01862648 * LAMPORTS;
  const poolOverhead = (selTier ? selTier.createFeeSol * LAMPORTS : 0.15 * LAMPORTS) + R.CPMM_CREATE_OVERHEAD_LAMPORTS;
  const depositLamports = liqOn && solNum > 0 ? Math.round(solNum * LAMPORTS) : 0;
  const burnLamports = liqOn && burnLp ? 5000 : 0;
  const previewTotal = tokenCostEst + (liqOn ? poolOverhead + depositLamports + burnLamports : 0);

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
    if (liqOn && !liqValid) return setErr(depError || "Fill in the liquidity section or turn it off.");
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

    const p = { ...params, uri };
    const tokenActs = [
      `Create the mint for ${p.name} (${p.symbol}) with ${p.decimals} decimals`,
      `Mint ${Number(p.supply.replace(/,/g, "")).toLocaleString("en-US")} ${p.symbol} to your wallet`,
      `Write on-chain metadata (Metaplex)${uri ? "" : " without a metadata URI"}`,
      p.revokeMint ? "Revoke the mint authority — supply fixed forever" : "Keep the mint authority (you can mint more later)",
      p.revokeFreeze ? "Revoke the freeze authority" : "Keep the freeze authority",
      p.immutableMetadata ? "Make metadata immutable" : "Keep metadata editable (you remain update authority)",
    ];
    const irrevParts = [p.revokeMint && "mint authority", p.revokeFreeze && "freeze authority", p.immutableMetadata && "metadata update authority"].filter(Boolean) as string[];
    if (liqOn && burnLp) irrevParts.push("LP tokens (liquidity locked forever)");

    if (!liqOn) {
      setBusy("");
      let mintAddr = "";
      run({
        title: `Launch ${p.symbol}`,
        actions: tokenActs,
        irreversible: irrevParts.length ? `You are permanently giving up the ${irrevParts.join(", ")}. Nobody — including you — will ever be able to get them back.` : undefined,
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
      return;
    }

    setBusy("Simulating token creation…");
    let mintKp: Awaited<ReturnType<typeof buildCreateToken>>["mint"];
    let tokenCost = tokenCostEst;
    try {
      const built = await buildCreateToken(connection, publicKey!, p);
      mintKp = built.mint;
      const est = await estimateCost(connection, publicKey!, built.tx);
      if (est.error) throw new Error("Token simulation failed: " + est.error);
      tokenCost = est.totalDebit;
    } catch (e: any) {
      setBusy("");
      return setErr(e.message);
    }
    setBusy("");

    const tokenAmount = fromRaw(depRaw, p.decimals);
    const poolFeeLamports = Math.round((selTier?.createFeeSol ?? 0.15) * LAMPORTS);
    const costLines = [
      { label: "Create token (simulated)", lamports: tokenCost },
      { label: "Raydium pool-creation fee", lamports: poolFeeLamports },
      { label: "Pool rent & network fee", lamports: R.CPMM_CREATE_OVERHEAD_LAMPORTS, estimated: true },
      { label: `SOL deposited in the pool`, lamports: depositLamports },
      ...(burnLp ? [{ label: "Burn LP (network fee)", lamports: 5000, estimated: true }] : []),
    ];
    const totalLamports = costLines.reduce((a, l) => a + l.lamports, 0);
    const flow: { mint: string; poolId: string; lpMint: string; tokenSig: string; poolSig?: string; burnSig?: string } = {
      mint: mintKp.publicKey.toBase58(),
      poolId: "",
      lpMint: "",
      tokenSig: "",
    };

    const recovery = { href: "/liquidity", label: "Resume on Liquidity →" };
    runFlow({
      title: `Launch ${p.symbol} + pool`,
      actions: [
        ...tokenActs,
        `Open a ${p.symbol}/SOL Raydium CPMM pool at a ${selTier!.feePct}% swap fee`,
        `Deposit ${tokenAmount} ${p.symbol} (${liqMode === "pct" ? `${liqPct}% of supply` : "fixed amount"}) + ${liqSol} SOL`,
        openPrice ? `Opening price ≈ ${openPrice.toPrecision(4)} SOL per ${p.symbol}` : "",
        `Pay Raydium's ${selTier!.createFeeSol} SOL pool-creation fee (non-refundable)`,
        burnLp ? "Burn the LP tokens immediately — liquidity locked forever (third signature)" : "Keep the LP tokens (withdrawable later)",
      ].filter(Boolean),
      irreversible: irrevParts.length
        ? `You are permanently giving up the ${irrevParts.join(", ")}. Nobody — including you — will ever be able to get them back.`
        : undefined,
      costNote: `Includes the ${liqSol} SOL you deposit (withdrawable later unless you burn LP). Token + pool cannot fit in one transaction, so your wallet will prompt ${burnLp ? "three" : "two"} times in a row.`,
      costLines,
      totalLamports,
      steps: [
        {
          id: "token",
          label: `Create ${p.symbol}`,
          build: async () => {
            const r = await buildCreateTokenWithMint(connection, publicKey!, p, mintKp);
            flow.mint = r.mint.publicKey.toBase58();
            return { tx: r.tx, signers: [r.mint] };
          },
        },
        {
          id: "pool",
          label: "Create Raydium pool",
          build: async () => {
            const r = await R.buildCreatePool(connection, publicKey!, {
              mint: new PublicKey(flow.mint),
              tokenAmount,
              solAmount: String(liqSol),
              tierIndex: selTier!.index,
            });
            flow.poolId = r.poolId.toBase58();
            flow.lpMint = r.lpMint.toBase58();
            return { tx: r.tx, signers: r.signers };
          },
        },
        ...(burnLp
          ? [{
              id: "burn",
              label: "Burn LP tokens",
              build: async () => {
                const pos = (await R.listPositions(connection, publicKey!, [flow.poolId])).find((x) => x.id.toBase58() === flow.poolId);
                if (!pos) throw new Error("Pool is created but the LP position was not found. You can burn LP from the Liquidity or Portfolio page.");
                return { tx: await R.buildBurnLp(connection, publicKey!, pos, pos.lpBalance) };
              },
            }]
          : []),
      ],
      recovery,
      onStepDone: async (id, sig) => {
        if (id === "token") {
          flow.tokenSig = sig;
          saveLaunch({ mint: flow.mint, name: p.name, symbol: p.symbol, sig, at: Date.now() });
          const pending = {
            mint: flow.mint, name: p.name, symbol: p.symbol,
            solAmount: String(liqSol), tokenAmount, tierIndex: selTier!.index, burnLp, tokenSig: sig, at: Date.now(),
          };
          savePendingPool(pending);
          recovery.href = liquidityResumeHref(pending);
        }
        if (id === "pool") {
          flow.poolSig = sig;
          savePool(flow.poolId);
          savePoolRecord({
            id: flow.poolId, mint: flow.mint, initialSol: String(liqSol), initialTokens: tokenAmount,
            lpMint: flow.lpMint, feePct: selTier!.feePct, status: "active", at: Date.now(),
          });
          clearPendingPool(flow.mint);
        }
        if (id === "burn") {
          flow.burnSig = sig;
          updatePoolRecord(flow.poolId, { status: "burned" });
        }
      },
      onDone: () => {
        setDone({
          mint: flow.mint, sig: flow.tokenSig, poolId: flow.poolId, poolSig: flow.poolSig, burnSig: flow.burnSig,
          solAmount: String(liqSol), tokenAmount,
        });
      },
      onPartialFail: (finished, failedId, error) => {
        const tokenDone = finished.find((s) => s.id === "token");
        if (!tokenDone) return;
        const rec = {
          mint: flow.mint, name: p.name, symbol: p.symbol,
          solAmount: String(liqSol), tokenAmount, tierIndex: selTier!.index, burnLp, tokenSig: tokenDone.sig, at: Date.now(),
        };
        savePendingPool(rec);
        setDone({
          ...rec,
          mint: flow.mint,
          sig: tokenDone.sig,
          poolId: flow.poolId || undefined,
          poolSig: flow.poolSig,
          pendingPool: failedId !== "token",
          poolError: error,
        });
      },
    });
  };

  const reset = () => {
    setDone(null);
    setF(initial);
    setLogo(null);
    setLiqOn(true);
    setLiqSol("1");
    setLiqMode("pct");
    setLiqPct("80");
    setLiqAmt("");
    setBurnLp(false);
  };

  if (done)
    return (
      <div className="card" style={{ maxWidth: 640, margin: "40px auto" }} data-testid="launch-done">
        <span className="kicker"><i /> {done.pendingPool ? "Token is live" : "Live on-chain"}</span>
        <h2 style={{ fontSize: "1.8rem", margin: "12px 0 6px" }}>
          {params.symbol} is minted{done.poolId && !done.pendingPool ? done.burnSig ? " · pool locked" : " · pool live" : ""} {done.pendingPool ? "" : "🎉"}
        </h2>
        {done.pendingPool ? (
          <p className="sub" data-testid="launch-partial">The token landed in your wallet, but the pool step did not finish{done.poolError ? `: ${done.poolError}` : "."} Resume on the Liquidity page — amounts are prefilled.</p>
        ) : (
          <p className="sub">
            {done.poolId
              ? `The supply is in your wallet and a Raydium ${params.symbol}/SOL pool is open${done.burnSig ? ", with LP burned (locked forever)" : ""}.`
              : "The full supply is in your wallet. Next: open a pool or adjust authorities."}
          </p>
        )}
        <ul className="sum">
          <li><span>Mint address</span><b className="mono small" data-testid="mint-address">{done.mint}</b></li>
          <li><span>Mint signature</span><b className="mono small">{done.sig.slice(0, 20)}…</b></li>
          {done.poolId && <li><span>Pool</span><b className="mono small" data-testid="pool-address">{done.poolId}</b></li>}
        </ul>
        <div className="inline">
          {done.pendingPool && (
            <Link className="btn primary" href={liquidityResumeHref(done as any)} data-testid="resume-pool-link">Resume pool →</Link>
          )}
          {!done.pendingPool && done.poolId && (
            <Link className="btn primary" href="/portfolio">Open portfolio →</Link>
          )}
          {!done.pendingPool && !done.poolId && (
            <Link className="btn primary" href={`/liquidity?mint=${done.mint}`}>Create a pool →</Link>
          )}
          <Link className="btn" href={`/manage?mint=${done.mint}`}>Manage token</Link>
          <a className="btn ghost" href={explorerUrl("address", done.mint)} target="_blank" rel="noreferrer">Explorer ↗</a>
          <button className="btn ghost" onClick={reset}>Launch another</button>
        </div>
      </div>
    );

  return (
    <>
      <div className="page-head">
        <h1>Launch a token</h1>
        <p>Mint to your wallet, optionally open a Raydium pool in the same flow, and review the exact cost before any signature.</p>
      </div>
      {pending && (
        <div className="note warn resume-banner" data-testid="pending-banner">
          <b>Unfinished pool for {pending.symbol}</b>
          <p>Token <span className="mono">{pending.mint.slice(0, 8)}…</span> is already minted. The pool was not created.</p>
          <Link className="btn tiny primary" href={liquidityResumeHref(pending)}>Resume on Liquidity →</Link>
        </div>
      )}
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

          <div className="card" data-testid="liq-section">
            <div className="pos-head" style={{ marginBottom: 8 }}>
              <div>
                <h2 style={{ margin: 0 }}>Liquidity</h2>
                <p className="sub" style={{ margin: "6px 0 0" }}>Optional, on by default. Opens a Raydium CPMM token/SOL pool right after the mint, as a second signature.</p>
              </div>
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" checked={liqOn} onChange={(e) => setLiqOn(e.target.checked)} data-testid="liq-toggle" />
                <b>{liqOn ? "On" : "Off"}</b>
              </label>
            </div>
            {liqOn && (
              <>
                <div className="field">
                  <label>SOL to deposit</label>
                  <input className="input mono" value={liqSol} onChange={(e) => setLiqSol(e.target.value)} inputMode="decimal" data-testid="liq-sol" placeholder="e.g. 1" />
                </div>
                <div className="field">
                  <label>Token deposit</label>
                  <div className="seg">
                    <button type="button" className={liqMode === "pct" ? "on" : ""} onClick={() => setLiqMode("pct")} data-testid="liq-mode-pct">Percent of supply</button>
                    <button type="button" className={liqMode === "amt" ? "on" : ""} onClick={() => setLiqMode("amt")} data-testid="liq-mode-amt">Exact amount</button>
                  </div>
                  {liqMode === "pct" ? (
                    <div className="inline" style={{ alignItems: "center" }}>
                      <input className="input mono" value={liqPct} onChange={(e) => setLiqPct(e.target.value)} inputMode="decimal" data-testid="liq-pct" />
                      <span className="muted">%</span>
                      <button type="button" className="btn tiny" onClick={() => setLiqPct("50")}>50%</button>
                      <button type="button" className="btn tiny" onClick={() => setLiqPct("80")}>80%</button>
                      <button type="button" className="btn tiny" onClick={() => setLiqPct("100")}>100%</button>
                    </div>
                  ) : (
                    <input className="input mono" value={liqAmt} onChange={(e) => setLiqAmt(e.target.value)} inputMode="decimal" data-testid="liq-token-amount" placeholder="Token amount" />
                  )}
                  <p className="hint">Depositing {depError ? "—" : depDisplay} {f.symbol || "tokens"}{openPrice ? ` · opening price ≈ ${openPrice.toPrecision(4)} SOL` : ""}</p>
                  {depError && f.supply && <p className="err">{depError}</p>}
                </div>
                <div className="field">
                  <label>Swap fee tier</label>
                  <select className="input" value={tierIndex ?? ""} onChange={(e) => setTierIndex(Number(e.target.value))} data-testid="liq-tier">
                    {tiers.map((t) => <option key={t.index} value={t.index}>{t.feePct}% (config #{t.index})</option>)}
                  </select>
                </div>
                <label className={`opt ${burnLp ? "on" : ""}`}>
                  <input type="checkbox" checked={burnLp} onChange={(e) => setBurnLp(e.target.checked)} data-testid="liq-burn" />
                  <div>
                    <b>Burn LP after creation</b>
                    <span>Locks the initial liquidity forever (a third signature). You can still sell tokens that remain in your wallet. This cannot be undone.</span>
                  </div>
                </label>
              </>
            )}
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
            {liqOn && (
              <>
                <li><span>Pool deposit</span><b className="mono">{depError ? "—" : depDisplay} + {liqSol || "—"} SOL</b></li>
                <li><span>Fee tier</span><b className="mono">{selTier ? `${selTier.feePct}%` : "—"}</b></li>
                <li><span>LP</span><b>{burnLp ? <span className="tag bad">burn after create</span> : <span className="tag ok">withdrawable</span>}</b></li>
              </>
            )}
            <li><span>Create token</span><b className="mono">≈ 0.0186 SOL</b></li>
            {liqOn && <li><span>Create pool</span><b className="mono">≈ 0.192 SOL</b></li>}
            {liqOn && <li><span>SOL deposited</span><b className="mono">{solNum > 0 ? solNum : "—"} SOL</b></li>}
            <li><span>Est. total</span><b className="mono" data-testid="preview-total">{(previewTotal / LAMPORTS).toFixed(4)} SOL</b></li>
            <li><span>Service fee</span><b className="mono">0</b></li>
            <li><span>Signatures</span><b className="mono">{liqOn ? (burnLp ? "3" : "2") : "1"}</b></li>
          </ul>
          {IS_MAINNET && <p className="note warn" style={{ marginTop: 0 }}>You are on <b>mainnet</b>: this costs real SOL.</p>}
          {err && <p className="err" data-testid="launch-error">{err}</p>}
          <button className="btn primary block lg" onClick={launch} disabled={!!busy || !publicKey} data-testid="launch-btn">
            {busy || (publicKey ? (liqOn ? "Review & launch with pool" : "Review & launch") : "Connect a wallet first")}
          </button>
          {v && f.name && <p className="hint">{v}</p>}
        </aside>
      </div>
    </>
  );
}
