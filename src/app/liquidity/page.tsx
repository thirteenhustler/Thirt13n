"use client";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import * as T from "@/lib/token";
import * as R from "@/lib/raydium";
import { loadLaunches, loadPools, savePool } from "@/lib/history";
import { explorerUrl, NETWORK } from "@/lib/config";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const f = R.fmtBn;
const SLIPS = [0.5, 1, 3, 5, 10];

function useNames(dep: unknown) {
  return useMemo(() => Object.fromEntries(loadLaunches().map((l) => [l.mint, l.symbol])), [dep]); // eslint-disable-line
}

/* ---------------- Sell all ---------------- */
function SellAll({ tokens, names, reload }: { tokens: { mint: string; amount: string }[]; names: Record<string, string>; reload: () => Promise<void> }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const [mint, setMint] = useState("");
  const [slip, setSlip] = useState(3);
  const [q, setQ] = useState<R.SwapQuote | null>(null);
  const [qErr, setQErr] = useState("");
  const [loading, setLoading] = useState(false);
  const sym = names[mint] || (mint ? short(mint) : "");

  const refresh = useCallback(async () => {
    setQ(null);
    setQErr("");
    if (!publicKey || !mint) return;
    setLoading(true);
    try {
      const pk = new PublicKey(mint);
      const bal = await R.tokenBalanceRaw(connection, publicKey, pk);
      if (bal.raw.isZero()) throw new Error("Your wallet holds none of this token.");
      setQ((await R.quoteSwap(connection, publicKey, pk, "sell", bal.raw, slip)).quote);
    } catch (e: any) {
      setQErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [publicKey, mint, slip, connection]);
  useEffect(() => { refresh(); }, [refresh]);

  const sell = () => {
    if (!q || !publicKey) return;
    const pk = new PublicKey(mint);
    const big = q.priceImpactPct > 15;
    run({
      title: `Sell all ${sym}`,
      actions: [
        `Swap your entire balance — ${f(q.inRaw, q.inDecimals)} ${sym} — for SOL on Raydium CPMM pool ${short(q.poolId.toBase58())}`,
        `Expected ≈ ${f(q.outRaw, 9)} SOL, minimum ${f(q.minOutRaw, 9)} SOL (${slip}% slippage) or the transaction reverts`,
        `Price impact ≈ ${q.priceImpactPct.toFixed(2)}%`,
      ],
      irreversible: big ? `Price impact is ${q.priceImpactPct.toFixed(1)}%: the pool is too small for this amount and you will receive far less than the spot value. Consider selling in parts.` : undefined,
      costNote: "Negative = SOL arriving in your wallet (net of the network fee).",
      build: async () => {
        // re-quote with the freshest pool state and the full balance at signing time
        const bal = await R.tokenBalanceRaw(connection, publicKey, pk);
        const fresh = await R.quoteSwap(connection, publicKey, pk, "sell", bal.raw, slip, q.poolId);
        return { tx: await fresh.build() };
      },
      onDone: async () => { await reload(); await refresh(); },
    });
  };

  return (
    <div className="card" data-testid="sell-all">
      <h2>Sell all</h2>
      <p className="sub">Swap the full balance of a token in your wallet to SOL through its deepest Raydium CPMM pool. Quote first, you sign.</p>
      <div className="row2">
        <div className="field">
          <label>Token</label>
          <select className="input" value={mint} onChange={(e) => setMint(e.target.value)} data-testid="sell-token">
            <option value="">Select…</option>
            {tokens.map((t) => <option key={t.mint} value={t.mint}>{names[t.mint] || short(t.mint)} — {t.amount}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Max slippage</label>
          <div className="inline">
            {SLIPS.map((s) => <button key={s} className={`btn tiny ${slip === s ? "primary" : ""}`} onClick={() => setSlip(s)}>{s}%</button>)}
          </div>
        </div>
      </div>
      {loading && <p className="muted small">Fetching quote…</p>}
      {qErr && <p className="err">{qErr}</p>}
      {q && (
        <ul className="sum" data-testid="sell-quote">
          <li><span>You sell</span><b className="mono">{f(q.inRaw, q.inDecimals)} {sym}</b></li>
          <li><span>Expected</span><b className="mono" style={{ color: "var(--amber)" }}>{f(q.outRaw, 9)} SOL</b></li>
          <li><span>Minimum received</span><b className="mono">{f(q.minOutRaw, 9)} SOL</b></li>
          <li><span>Price impact</span><b className="mono" style={{ color: q.priceImpactPct > 15 ? "var(--red)" : q.priceImpactPct > 5 ? "var(--amber)" : "var(--teal)" }}>{q.priceImpactPct.toFixed(2)}%</b></li>
          <li><span>Pool</span><b className="mono">{short(q.poolId.toBase58())}</b></li>
        </ul>
      )}
      <div className="inline">
        <button className="btn ghost" onClick={refresh} disabled={!mint}>Refresh quote</button>
        <button className="btn danger" onClick={sell} disabled={!q} data-testid="sell-btn">Sell all {sym}</button>
      </div>
    </div>
  );
}

/* ---------------- Position ---------------- */
function Position({ v, names, reload }: { v: R.PoolView; names: Record<string, string>; reload: () => Promise<void> }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const [addSol, setAddSol] = useState("");
  const [need, setNeed] = useState("");
  const [pct, setPct] = useState(50);
  const sym = names[v.tokenMint.toBase58()] || short(v.tokenMint.toBase58());
  const share = v.lpSupply.isZero() ? 0 : (Number(v.lpBalance.toString()) / Number(v.lpSupply.toString())) * 100;

  useEffect(() => {
    if (!(Number(addSol) > 0) || !publicKey) return setNeed("");
    R.quoteAdd(connection, publicKey, v.id, addSol).then((q) => setNeed(f(q.tokenNeeded, q.decimals))).catch(() => setNeed(""));
  }, [addSol, v, publicKey, connection]);

  const withdraw = (lp: BN, label: string) =>
    run({
      title: label,
      actions: [`Return ${f(lp, v.lpDecimals)} LP tokens to the pool`, `Receive ≈ ${f(v.shareSol.mul(lp).div(v.lpBalance), 9)} SOL + ${f(v.shareTokens.mul(lp).div(v.lpBalance), v.tokenDecimals)} ${sym} (1% slippage max)`],
      costNote: "Negative = SOL arriving in your wallet.",
      build: async () => ({ tx: await R.buildWithdraw(connection, publicKey!, v.id, lp) }),
      onDone: reload,
    });

  return (
    <div className="pos" data-testid="position">
      <div className="pos-head">
        <div>
          <b style={{ fontSize: "1.05rem" }}>{sym} / SOL</b> <span className="tag">{v.feePct}% fee</span> <span className="tag ok">Raydium CPMM</span>
          <div className="mono muted small">pool {short(v.id.toBase58())} · LP mint {short(v.lpMint.toBase58())}</div>
        </div>
        <a className="btn tiny ghost" href={explorerUrl("address", v.id.toBase58())} target="_blank" rel="noreferrer">Pool ↗</a>
      </div>
      <div className="kv">
        <div><span>Your {sym}</span><b>{f(v.shareTokens, v.tokenDecimals)}</b></div>
        <div><span>Your SOL</span><b data-testid="pos-sol">{f(v.shareSol, 9)}</b></div>
        <div><span>LP tokens</span><b>{f(v.lpBalance, v.lpDecimals)}</b></div>
        <div><span>Pool share</span><b>{share.toFixed(2)}%</b></div>
        <div><span>Price</span><b>{v.priceSol.toPrecision(4)} SOL</b></div>
        <div><span>Pool {sym}</span><b>{f(v.tokenReserve, v.tokenDecimals)}</b></div>
        <div><span>Pool SOL</span><b>{f(v.solReserve, 9)}</b></div>
        <div><span>Fees</span><b>auto-compounded</b></div>
      </div>
      <div className="auth">
        <div className="auth-row">
          <div className="top"><b>Add liquidity</b><span className="muted small">{need && `needs ≈ ${need} ${sym}`}</span></div>
          <div className="inline">
            <input className="input mono" placeholder="SOL amount" value={addSol} onChange={(e) => setAddSol(e.target.value)} data-testid="add-sol" />
            <button className="btn" disabled={!(Number(addSol) > 0)} data-testid="add-btn" onClick={() => run({
              title: "Add liquidity",
              actions: [`Deposit ${addSol} SOL + ≈${need} ${sym} (1% slippage max)`, "Receive LP tokens"],
              costNote: `Includes the ${addSol} SOL you deposit (withdrawable later).`,
              build: async () => ({ tx: await R.buildAddLiquidity(connection, publicKey!, v.id, addSol) }),
              onDone: reload,
            })}>Add</button>
          </div>
        </div>
        <div className="auth-row">
          <div className="top"><b>Remove liquidity</b><span className="mono small">{pct}%</span></div>
          <div className="inline">
            {[25, 50, 75].map((p) => <button key={p} className={`btn tiny ${pct === p ? "primary" : ""}`} onClick={() => setPct(p)}>{p}%</button>)}
            <button className="btn" data-testid="remove-btn" onClick={() => withdraw(v.lpBalance.muln(pct).divn(100), `Remove ${pct}% liquidity`)}>Remove {pct}%</button>
            <button className="btn primary" data-testid="remove-all-btn" onClick={() => withdraw(v.lpBalance, "Remove all liquidity")}>Remove all</button>
          </div>
        </div>
        <div className="auth-row">
          <div className="top"><b>Burn LP (lock forever)</b></div>
          <p className="muted small" style={{ margin: "0 0 10px" }}>Burning LP tokens leaves their share of SOL and tokens in the pool permanently — the standard &quot;liquidity locked&quot; signal.</p>
          <button className="btn danger" data-testid="burn-lp-btn" onClick={() => run({
            title: "Burn all LP tokens",
            actions: [`Burn ${f(v.lpBalance, v.lpDecimals)} LP tokens (≈ ${f(v.shareSol, 9)} SOL + ${f(v.shareTokens, v.tokenDecimals)} ${sym} stay in the pool forever)`],
            irreversible: "You will never be able to withdraw this liquidity again. Nobody can.",
            build: async () => ({ tx: await R.buildBurnLp(connection, publicKey!, v, v.lpBalance) }),
            onDone: reload,
          })}>Burn all LP</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Page ---------------- */
function Liquidity() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const q = useSearchParams();
  const [tokens, setTokens] = useState<{ mint: string; amount: string }[]>([]);
  const [positions, setPositions] = useState<R.PoolView[] | null>(null);
  const [posErr, setPosErr] = useState("");
  const [tiers, setTiers] = useState<R.FeeTier[]>([]);
  const [mint, setMint] = useState(q.get("mint") || "");
  const [tokAmt, setTokAmt] = useState("");
  const [solAmt, setSolAmt] = useState("");
  const [tier, setTier] = useState<number | null>(null);
  const [existing, setExisting] = useState<R.PoolView[]>([]);
  const [tick, setTick] = useState(0);
  const names = useNames(tick);

  const reload = useCallback(async () => {
    if (!publicKey) return;
    setTick((t) => t + 1);
    try {
      const held = await T.listWalletMints(connection, publicKey);
      setTokens(held.filter((h) => Number(h.amount.replace(/,/g, "")) > 0));
    } catch {}
    try {
      setPosErr("");
      setPositions(await R.listPositions(connection, publicKey, loadPools()));
    } catch (e: any) {
      setPosErr(e.message);
      setPositions([]);
    }
  }, [publicKey, connection]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    R.fetchFeeTiers(connection).then((t) => {
      setTiers(t);
      setTier((cur) => cur ?? (t.find((x) => x.feePct === 0.25) || t[0])?.index ?? null);
    }).catch(() => {});
  }, [connection]);
  useEffect(() => {
    setExisting([]);
    try {
      const pk = new PublicKey(mint);
      R.findPools(connection, pk).then(setExisting).catch(() => {});
    } catch {}
  }, [mint, connection, tick]);

  const lpMints = new Set((positions || []).map((p) => p.lpMint.toBase58()));
  const sellable = tokens.filter((t) => !lpMints.has(t.mint));
  const selTier = tiers.find((t) => t.index === tier);
  const price = Number(solAmt) > 0 && Number(tokAmt.replace(/,/g, "")) > 0 ? Number(solAmt) / Number(tokAmt.replace(/,/g, "")) : 0;
  const sameTier = existing.find((p) => selTier && Math.abs(p.feePct - selTier.feePct) < 1e-9);

  const create = () => {
    if (!selTier) return;
    let pk: PublicKey;
    try { pk = new PublicKey(mint); } catch { return alert("Pick a token"); }
    const symb = names[mint] || short(mint);
    let poolId = "";
    run({
      title: "Create Raydium CPMM pool",
      actions: [
        `Create a ${symb}/SOL constant-product pool with a ${selTier.feePct}% swap fee`,
        `Deposit ${tokAmt} ${symb} + ${solAmt} SOL — opening price ${price ? price.toPrecision(4) : "?"} SOL per ${symb}`,
        `Pay Raydium's ${selTier.createFeeSol} SOL pool-creation fee (protocol fee, non-refundable)`,
        "Receive LP tokens representing your liquidity",
      ],
      costNote: `Includes your ${solAmt} SOL deposit + ${selTier.createFeeSol} SOL Raydium fee; the rest is account rent (≈0.042 SOL).`,
      build: async () => {
        const r = await R.buildCreatePool(connection, publicKey!, { mint: pk, tokenAmount: tokAmt, solAmount: solAmt, tierIndex: selTier.index });
        poolId = r.poolId.toBase58();
        return { tx: r.tx, signers: r.signers };
      },
      onDone: async () => { savePool(poolId); setTokAmt(""); setSolAmt(""); await reload(); },
    });
  };

  return (
    <>
      <div className="page-head">
        <h1>Liquidity</h1>
        <p>Pools on <b>Raydium CPMM</b> — Raydium&apos;s constant-product AMM, no OpenBook market needed. Your liquidity is an LP token in your wallet; trading fees compound into it automatically.</p>
      </div>
      <div className="two-col">
        <div>
          <div className="card">
            <h2>Your positions</h2>
            <p className="sub">LP tokens held by the connected wallet in token/SOL CPMM pools.</p>
            {!publicKey && <div className="empty">Connect a wallet to see your positions.</div>}
            {publicKey && positions === null && <div className="empty">Loading positions…</div>}
            {posErr && <p className="err">{posErr}</p>}
            {positions?.length === 0 && <div className="empty">No LP positions yet. Create a pool →</div>}
            {positions?.map((v) => <Position key={v.id.toBase58()} v={v} names={names} reload={reload} />)}
          </div>
          {publicKey && <SellAll tokens={sellable} names={names} reload={reload} />}
          <div className="card">
            <h3>Pool creation cost (mainnet)</h3>
            <div className="table-wrap">
              <table className="costs">
                <thead><tr><th>Item</th><th>SOL</th><th>Refundable?</th></tr></thead>
                <tbody>
                  <tr><td>Raydium CPMM create-pool fee</td><td className="n">0.15</td><td>No (protocol fee, read live from the fee tier)</td></tr>
                  <tr><td>Rent: pool state, vaults, LP mint, observation, your LP account</td><td className="n">≈ 0.042</td><td>No (pool accounts stay open)</td></tr>
                  <tr><td>Network fee</td><td className="n">0.000005+</td><td>No</td></tr>
                  <tr><td><b>Total measured</b></td><td className="n">0.19216</td><td>+ your deposit, withdrawable via LP</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <aside className="card sticky">
          <h2>Create a pool</h2>
          <p className="sub">Your two amounts set the opening price.</p>
          <div className="field">
            <label>Token</label>
            <select className="input" value={mint} onChange={(e) => setMint(e.target.value)} data-testid="pool-token">
              <option value="">Select a token…</option>
              {mint && !sellable.find((t) => t.mint === mint) && <option value={mint}>{names[mint] || short(mint)}</option>}
              {sellable.map((t) => <option key={t.mint} value={t.mint}>{names[t.mint] || short(t.mint)} — {t.amount}</option>)}
            </select>
          </div>
          {existing.length > 0 && <p className="note">Existing pools for this token: {existing.map((p) => `${p.feePct}% (${f(p.solReserve, 9)} SOL)`).join(", ")}</p>}
          <div className="field">
            <label>Token amount</label>
            <input className="input mono" value={tokAmt} onChange={(e) => setTokAmt(e.target.value)} placeholder="e.g. 800000000" data-testid="pool-token-amount" />
          </div>
          <div className="field">
            <label>SOL amount</label>
            <input className="input mono" value={solAmt} onChange={(e) => setSolAmt(e.target.value)} placeholder="e.g. 5" data-testid="pool-sol-amount" />
          </div>
          <div className="field">
            <label>Swap fee tier</label>
            <select className="input" value={tier ?? ""} onChange={(e) => setTier(Number(e.target.value))} data-testid="pool-tier">
              {tiers.map((t) => <option key={t.index} value={t.index}>{t.feePct}% (config #{t.index})</option>)}
            </select>
          </div>
          {sameTier && <p className="note warn">A pool with this fee tier already exists — add liquidity to it instead, or pick another tier.</p>}
          <ul className="sum">
            <li><span>Opening price</span><b className="mono">{price ? `${price.toPrecision(4)} SOL` : "—"}</b></li>
            <li><span>Raydium fee</span><b className="mono">{selTier ? `${selTier.createFeeSol} SOL` : "—"}</b></li>
            <li><span>Rent (approx.)</span><b className="mono">0.042 SOL</b></li>
            <li><span>Network</span><b className="mono">{NETWORK}</b></li>
          </ul>
          <button className="btn primary block lg" disabled={!publicKey || !mint || !selTier || !(Number(solAmt) > 0) || !(Number(tokAmt.replace(/,/g, "")) > 0) || !!sameTier} onClick={create} data-testid="create-pool-btn">
            {publicKey ? "Review & create pool" : "Connect a wallet first"}
          </button>
          <p className="hint">New pools open for trading ~1 second after creation.</p>
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <Suspense><Liquidity /></Suspense>;
}
