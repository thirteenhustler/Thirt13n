"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import { buildCreateToken, buildCreateTokenWithMint, validateCreate, LIMITS, toRaw, fromRaw, type CloneSource } from "@/lib/token";
import { useMetaImage } from "@/components/useMetaImage";
import { buildLaunchBuy, buildMeteoraPool, minimumLaunchBuy, POOL_OVERHEAD_ESTIMATE, SWAP_FEES_BPS } from "@/lib/meteora";
import { estimateCost, LAMPORTS } from "@/lib/tx";
import { saveLaunch, savePoolRecord, savePendingPool, clearPendingPool, loadPendingPool, liquidityResumeHref, type PendingPool } from "@/lib/history";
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
  symbol: string;
  locked?: boolean;
  pendingPool?: boolean;
  poolError?: string;
  buySig?: string;
  buyError?: string;
};

function depositRaw(supply: string, decimals: number, mode: "pct" | "amt", pct: string, amount: string): bigint {
  const total = toRaw(supply || "0", decimals);
  if (mode === "amt") return toRaw(amount || "0", decimals);
  const p = Number(pct);
  if (!Number.isFinite(p) || p <= 0 || p > 100) throw new Error("Percent must be between 0 and 100");
  return (total * BigInt(Math.round(p * 100))) / 10000n;
}

export default function LaunchForm({ source }: { source?: CloneSource }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run, runFlow } = useTx();
  const [f, setF] = useState<Form>(() => source ? { ...initial, name: source.name, symbol: source.symbol,
    decimals: String(source.decimals), supply: source.supply, uri: source.uri } : initial);
  const [imported, setImported] = useState(source);
  const [mode, setMode] = useState<"upload" | "uri">(source ? "uri" : "upload");
  const [uploadEnabled, setUploadEnabled] = useState<boolean | null>(null);
  const [logo, setLogo] = useState<File | null>(null);
  const [logoUrl, setLogoUrl] = useState("");
  const uriLogo = useMetaImage(mode === "uri" ? f.uri : null);
  const previewLogo = mode === "uri" ? uriLogo : logoUrl;
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [liqOn, setLiqOn] = useState(true);
  const [liqSol, setLiqSol] = useState("1");
  const [liqMode, setLiqMode] = useState<"pct" | "amt">("pct");
  const [liqPct, setLiqPct] = useState("80");
  const [liqAmt, setLiqAmt] = useState("");
  const [feeBps, setFeeBps] = useState(SWAP_FEES_BPS[0]);
  const [lockLiquidity, setLockLiquidity] = useState(false);
  const [devBuy, setDevBuy] = useState("");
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
  useEffect(() => { setPending(loadPendingPool()); }, [done]);

  const set = (k: keyof Form) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const params = useMemo(() => ({
    name: f.name, symbol: f.symbol, uri: f.uri, decimals: Number(f.decimals), supply: f.supply,
    sourceData: imported?.sourceData,
    revokeMint: f.revokeMint, revokeFreeze: f.revokeFreeze, immutableMetadata: f.immutable,
  }), [f, imported]);
  const v = validateCreate(params);
  const feePct = feeBps / 100;

  let depDisplay = "—";
  let depError = "";
  let depRaw = 0n;
  let depositLamports = 0;
  let buyLamports = 0n;
  let minTokens = 0n;
  if (liqOn) {
    try {
      depositLamports = Number(toRaw(liqSol || "0", 9));
      if (!Number.isSafeInteger(depositLamports) || depositLamports <= 0) throw new Error("Enter a positive SOL deposit");
      depRaw = depositRaw(f.supply || "0", Number(f.decimals), liqMode, liqPct, liqAmt);
      depDisplay = fromRaw(depRaw, Number(f.decimals));
      const total = toRaw(f.supply || "0", Number(f.decimals));
      if (depRaw <= 0n) depError = "Deposit must be greater than 0";
      else if (depRaw > total) depError = "Deposit cannot exceed total supply";
      if (devBuy.trim()) {
        buyLamports = toRaw(devBuy, 9);
        if (buyLamports > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Dev buy exceeds the supported SOL amount");
        if (buyLamports > 0n) {
          minTokens = minimumLaunchBuy(depRaw, BigInt(depositLamports), buyLamports, feeBps);
          if (!minTokens) throw new Error("Dev buy is too small for this pool");
        }
      }
    } catch (e: any) {
      depError = e.message;
    }
  }
  const solNum = depositLamports / LAMPORTS;
  const liqValid = !liqOn || (!depError && solNum > 0);
  const openPrice = liqOn && solNum > 0 && depRaw > 0n
    ? solNum / (Number(depRaw) / 10 ** Number(f.decimals))
    : 0;

  const tokenCostEst = 0.01862648 * LAMPORTS;
  const buyDebit = buyLamports > 0n ? Number(buyLamports) + 5000 : 0;
  const previewTotal = tokenCostEst + (liqOn ? POOL_OVERHEAD_ESTIMATE + depositLamports + buyDebit : 0);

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

  function poolStep(plan: Extract<PendingPool, { provider: "meteora" }>) {
    let poolId = "";
    return {
      build: async () => {
        const pool = await buildMeteoraPool(connection, publicKey!, { ...plan, mint: new PublicKey(plan.mint) });
        poolId = pool.poolId.toBase58();
        return pool;
      },
      getId: () => new PublicKey(poolId),
      finish: (sig: string) => {
        savePoolRecord({ provider: "meteora", id: poolId, mint: plan.mint, initialSol: plan.solAmount,
          initialTokens: plan.tokenAmount, feePct: plan.feeBps / 100, status: plan.lockLiquidity ? "locked" : "active", at: Date.now() });
        clearPendingPool(plan.mint);
        setDone({ mint: plan.mint, symbol: plan.symbol, sig: plan.tokenSig, poolId, poolSig: sig, locked: plan.lockLiquidity });
      },
    };
  }

  const resumePool = () => {
    if (pending?.provider !== "meteora") return;
    const step = poolStep(pending);
    run({
      title: "Resume Meteora DAMM v2 pool",
      actions: [`Deposit ${pending.tokenAmount} ${pending.symbol} + ${pending.solAmount} SOL at a ${pending.feeBps / 100}% swap fee`],
      irreversible: pending.lockLiquidity ? "Your initial liquidity will be permanently locked." : undefined,
      build: step.build,
      onDone: step.finish,
    });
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
    if (liqOn && lockLiquidity) irrevParts.push("the ability to withdraw the initial liquidity");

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
          setDone({ mint: mintAddr, symbol: p.symbol, sig });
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
    const costLines = [
      { label: "Create token (simulated)", lamports: tokenCost },
      { label: "Meteora pool accounts & network fee", lamports: POOL_OVERHEAD_ESTIMATE, estimated: true },
      { label: "SOL deposited in the pool", lamports: depositLamports },
      ...(buyDebit ? [{ label: "Dev buy and network fee", lamports: buyDebit, estimated: true }] : []),
    ];
    const totalLamports = costLines.reduce((a, l) => a + l.lamports, 0);
    const plan: Extract<PendingPool, { provider: "meteora" }> = {
      provider: "meteora", mint: mintKp.publicKey.toBase58(), name: p.name, symbol: p.symbol,
      tokenAmount, solAmount: liqSol, feeBps, lockLiquidity, tokenSig: "", at: Date.now(),
    };
    const pool = poolStep(plan);
    const recovery = { href: "/launch", label: "Resume Meteora pool →" };
    runFlow({
      title: `Launch ${p.symbol} + pool`,
      actions: [
        ...tokenActs,
        `Open a ${p.symbol}/SOL Meteora DAMM v2 pool at a ${feePct}% swap fee`,
        `Deposit ${tokenAmount} ${p.symbol} (${liqMode === "pct" ? `${liqPct}% of supply` : "fixed amount"}) + ${liqSol} SOL`,
        openPrice ? `Opening price ≈ ${openPrice.toPrecision(4)} SOL per ${p.symbol}` : "",
        lockLiquidity ? "Permanently lock the initial liquidity" : "Receive a withdrawable Meteora position NFT",
        buyDebit ? `Buy with ${devBuy} SOL from your connected wallet. Minimum received: ${fromRaw(minTokens, p.decimals)} ${p.symbol}.` : "",
      ].filter(Boolean),
      irreversible: irrevParts.length
        ? `You are permanently giving up the ${irrevParts.join(", ")}. Nobody — including you — will ever be able to get them back.`
        : undefined,
      costNote: `Includes your ${liqSol} SOL deposit. Your wallet confirms the mint and pool separately.`,
      costLines,
      totalLamports,
      steps: [
        {
          id: "token",
          label: `Create ${p.symbol}`,
          build: async () => {
            const r = await buildCreateTokenWithMint(connection, publicKey!, p, mintKp);
            return { tx: r.tx, signers: [r.mint] };
          },
        },
        {
          id: "pool",
          label: "Create Meteora DAMM v2 pool",
          build: pool.build,
        },
        ...(buyDebit ? [{ id: "buy", label: "Dev buy from connected wallet",
          build: () => buildLaunchBuy(connection, publicKey!, pool.getId(), mintKp.publicKey, buyLamports, minTokens) }] : []),
      ],
      recovery,
      onStepDone: (id, sig) => {
        if (id === "token") {
          plan.tokenSig = sig;
          saveLaunch({ mint: plan.mint, name: p.name, symbol: p.symbol, sig, at: plan.at });
          savePendingPool(plan);
        } else if (id === "pool") {
          pool.finish(sig);
          recovery.href = `/liquidity?mint=${plan.mint}`;
          recovery.label = "View confirmed pool →";
        } else if (id === "buy") setDone(d => d && ({ ...d, buySig: sig }));
      },
      onPartialFail: (_finished, failedId, error) => {
        if (failedId === "pool" && plan.tokenSig) {
          setDone({ mint: plan.mint, symbol: p.symbol, sig: plan.tokenSig, pendingPool: true, poolError: error });
        }
        if (failedId === "buy") setDone(d => d && ({ ...d, buyError: error }));
      },
    });
  };

  const reset = () => {
    setDone(null);
    setF(initial);
    setImported(undefined);
    setLogo(null);
    setLiqOn(true);
    setLiqSol("1");
    setLiqMode("pct");
    setLiqPct("80");
    setLiqAmt("");
    setLockLiquidity(false);
    setDevBuy("");
  };

  if (done)
    return (
      <div className="card" style={{ maxWidth: 640, margin: "40px auto" }} data-testid="launch-done">
        <span className="kicker"><i /> {done.pendingPool ? "Token is live" : "Live on-chain"}</span>
        <h2 style={{ fontSize: "1.8rem", margin: "12px 0 6px" }}>
          {done.symbol} is minted{done.poolId && !done.pendingPool ? done.locked ? " · pool locked" : " · pool live" : ""} {done.pendingPool ? "" : "🎉"}
        </h2>
        {done.pendingPool ? (
          <p className="sub" data-testid="launch-partial">The token landed in your wallet, but the pool step did not finish{done.poolError ? `: ${done.poolError}` : "."} Resume below with your original deposit and swap fee.</p>
        ) : (
          <p className="sub">
            {done.poolId
              ? `Your Meteora DAMM v2 ${done.symbol}/SOL pool is open${done.locked ? ", with initial liquidity permanently locked" : ""}.`
              : "The full supply is in your wallet. Next: open a pool or adjust authorities."}
          </p>
        )}
        <ul className="sum">
          <li><span>Mint address</span><b className="mono small" data-testid="mint-address">{done.mint}</b></li>
          <li><span>Mint signature</span><b className="mono small">{done.sig.slice(0, 20)}…</b></li>
          {done.poolId && <li><span>Pool</span><b className="mono small" data-testid="pool-address">{done.poolId}</b></li>}
          {done.buySig && <li><span>Dev buy</span><a href={explorerUrl("tx", done.buySig)}>Confirmed ↗</a></li>}
        </ul>
        {done.buyError && <p className="err">Dev buy did not confirm: {done.buyError}</p>}
        <div className="inline">
          {done.pendingPool && (
            <button className="btn primary" onClick={resumePool} disabled={!pending} data-testid="resume-pool-link">Resume Meteora pool →</button>
          )}
          {!done.pendingPool && done.poolId && (
            <Link className="btn primary" href={`/liquidity?mint=${done.mint}`}>Manage liquidity →</Link>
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
        <p>Mint to your wallet, optionally open a Meteora DAMM v2 pool in the same flow, and review the exact cost before any signature.</p>
      </div>
      {pending && (
        <div className="note warn resume-banner" data-testid="pending-banner">
          <b>Unfinished pool for {pending.symbol}</b>
          <p>Token <span className="mono">{pending.mint.slice(0, 8)}…</span> is already minted. The pool was not created.</p>
          {pending.provider === "meteora" ? (
            <button className="btn tiny primary" onClick={resumePool}>Resume Meteora pool →</button>
          ) : <Link className="btn tiny primary" href={liquidityResumeHref(pending)}>Resume on Liquidity →</Link>}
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
            {imported && mode === "uri" && f.uri === imported.uri && (
              <p className="note">Imported from <a className="mono" href={explorerUrl("address", imported.mint)} target="_blank" rel="noreferrer">{imported.mint.slice(0, 8)}…</a>. {imported.uri ? "The new mint references the original metadata file, including any logo and attributes." : "This mint has no metadata file linked on-chain."}</p>
            )}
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
                <p className="sub" style={{ margin: "6px 0 0" }}>Optional, on by default. Opens a Meteora DAMM v2 token/SOL pool right after the mint, as a second signature.</p>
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
                  <label htmlFor="launch-fee">Swap fee tier</label>
                  <select id="launch-fee" className="input" value={feeBps} onChange={(e) => setFeeBps(Number(e.target.value))} data-testid="liq-tier">
                    {SWAP_FEES_BPS.map((bps) => <option key={bps} value={bps}>{bps / 100}%</option>)}
                  </select>
                </div>
                <label className="field">Dev buy (SOL, optional)
                  <input className="input mono" inputMode="decimal" placeholder="0" value={devBuy} onChange={e => setDevBuy(e.target.value)} />
                </label>
                <label className={`opt ${lockLiquidity ? "on" : ""}`}>
                  <input type="checkbox" checked={lockLiquidity} onChange={(e) => setLockLiquidity(e.target.checked)} data-testid="liq-burn" />
                  <div>
                    <b>Permanently lock liquidity</b>
                    <span>Locks the initial liquidity in the pool creation transaction. You can still sell tokens that remain in your wallet. This cannot be undone.</span>
                  </div>
                </label>
              </>
            )}
          </div>
        </div>

        <aside className="card sticky">
          <p className="label">Preview</p>
          <div className="preview-token">
            <div className="av">{previewLogo ? <img src={previewLogo} alt="Token logo" /> : (f.symbol || "?").slice(0, 3)}</div>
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
                <li><span>Fee tier</span><b className="mono">{feePct}%</b></li>
                <li><span>LP</span><b>{lockLiquidity ? <span className="tag bad">lock at creation</span> : <span className="tag ok">withdrawable</span>}</b></li>
              </>
            )}
            <li><span>Create token</span><b className="mono">≈ 0.0186 SOL</b></li>
            {liqOn && <li><span>Create pool</span><b className="mono">≈ {(POOL_OVERHEAD_ESTIMATE / LAMPORTS).toFixed(4)} SOL</b></li>}
            {liqOn && <li><span>SOL deposited</span><b className="mono">{solNum > 0 ? solNum : "—"} SOL</b></li>}
            <li><span>Est. total</span><b className="mono" data-testid="preview-total">{(previewTotal / LAMPORTS).toFixed(4)} SOL</b></li>
            <li><span>Service fee</span><b className="mono">0</b></li>
            {buyDebit > 0 && <li><span>Dev buy</span><b className="mono">{devBuy} SOL</b></li>}
            <li><span>Signatures</span><b className="mono">{liqOn ? (buyDebit ? "3" : "2") : "1"}</b></li>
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
