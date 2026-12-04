"use client";
import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import * as R from "@/lib/raydium";
import { updatePoolRecord } from "@/lib/history";
import { explorerUrl } from "@/lib/config";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const f = R.fmtBn;
const SLIPS = [0.5, 1, 3, 5, 10];

export function PositionActions({ v, names, reload, compact }: { v: R.PoolView; names: Record<string, string>; reload: () => Promise<void>; compact?: boolean }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const [addSol, setAddSol] = useState("");
  const [need, setNeed] = useState("");
  const [pct, setPct] = useState(50);
  const sym = names[v.tokenMint.toBase58()] || short(v.tokenMint.toBase58());
  const share = v.lpSupply.isZero() ? 0 : (Number(v.lpBalance.toString()) / Number(v.lpSupply.toString())) * 100;
  const hasLp = !v.lpBalance.isZero();

  useEffect(() => {
    if (!(Number(addSol) > 0) || !publicKey) return setNeed("");
    R.quoteAdd(connection, publicKey, v.id, addSol).then((q) => setNeed(f(q.tokenNeeded, q.decimals))).catch(() => setNeed(""));
  }, [addSol, v, publicKey, connection]);

  const withdraw = (lp: BN, label: string, all: boolean) =>
    run({
      title: label,
      actions: [`Return ${f(lp, v.lpDecimals)} LP tokens to the pool`, `Receive ≈ ${f(v.shareSol.mul(lp).div(v.lpBalance), 9)} SOL + ${f(v.shareTokens.mul(lp).div(v.lpBalance), v.tokenDecimals)} ${sym} (1% slippage max)`],
      costNote: "Amount shown is net of the network fee.",
      build: async () => ({ tx: await R.buildWithdraw(connection, publicKey!, v.id, lp) }),
      onDone: async () => {
        if (all) updatePoolRecord(v.id.toBase58(), { status: "withdrawn" });
        await reload();
      },
    });

  return (
    <div className="pos" data-testid="position">
      {!compact && (
        <>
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
        </>
      )}
      {compact && hasLp && (
        <div className="kv" style={{ marginBottom: 12 }}>
          <div><span>Your {sym}</span><b>{f(v.shareTokens, v.tokenDecimals)}</b></div>
          <div><span>Your SOL</span><b data-testid="pos-sol">{f(v.shareSol, 9)}</b></div>
          <div><span>LP tokens</span><b>{f(v.lpBalance, v.lpDecimals)}</b></div>
          <div><span>Pool share</span><b>{share.toFixed(2)}%</b></div>
        </div>
      )}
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
              onDone: async () => { updatePoolRecord(v.id.toBase58(), { status: "active" }); await reload(); },
            })}>Add</button>
          </div>
        </div>
        {hasLp && (
          <>
            <div className="auth-row">
              <div className="top"><b>Remove liquidity</b><span className="mono small">{pct}%</span></div>
              <div className="inline">
                {[25, 50, 75].map((p) => <button key={p} className={`btn tiny ${pct === p ? "primary" : ""}`} onClick={() => setPct(p)}>{p}%</button>)}
                <button className="btn" data-testid="remove-btn" onClick={() => withdraw(v.lpBalance.muln(pct).divn(100), `Remove ${pct}% liquidity`, false)}>Remove {pct}%</button>
                <button className="btn primary" data-testid="remove-all-btn" onClick={() => withdraw(v.lpBalance, "Remove all liquidity", true)}>Remove all</button>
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
                onDone: async () => { updatePoolRecord(v.id.toBase58(), { status: "burned" }); await reload(); },
              })}>Burn all LP</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function SellAllPanel({ tokens, names, reload }: { tokens: { mint: string; amount: string }[]; names: Record<string, string>; reload: () => Promise<void> }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const [mint, setMint] = useState(tokens.length === 1 ? tokens[0].mint : "");
  const [slip, setSlip] = useState(3);
  const [q, setQ] = useState<R.SwapQuote | null>(null);
  const [qErr, setQErr] = useState("");
  const [loading, setLoading] = useState(false);
  const sym = names[mint] || (mint ? short(mint) : "");

  useEffect(() => {
    if (tokens.length === 1 && !mint) setMint(tokens[0].mint);
  }, [tokens, mint]);

  const refresh = async () => {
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
  };
  useEffect(() => { refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [publicKey, mint, slip, connection]);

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
      costNote: "Amount shown is net of the network fee.",
      build: async () => {
        const bal = await R.tokenBalanceRaw(connection, publicKey, pk);
        const fresh = await R.quoteSwap(connection, publicKey, pk, "sell", bal.raw, slip, q.poolId);
        return { tx: await fresh.build() };
      },
      onDone: async () => { await reload(); await refresh(); },
    });
  };

  return (
    <div className="card" data-testid="sell-all" style={tokens.length <= 1 ? { margin: 0, padding: 0, background: "transparent", border: 0, boxShadow: "none" } : undefined}>
      {tokens.length !== 1 && (
        <>
          <h2>Sell all</h2>
          <p className="sub">Swap the full balance of a token in your wallet to SOL through its deepest Raydium CPMM pool. Quote first, you sign.</p>
        </>
      )}
      {tokens.length !== 1 && (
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
      )}
      {tokens.length === 1 && (
        <div className="auth-row">
          <div className="top"><b>Sell all {sym}</b>
            <div className="inline">{SLIPS.map((s) => <button key={s} className={`btn tiny ${slip === s ? "primary" : ""}`} onClick={() => setSlip(s)}>{s}%</button>)}</div>
          </div>
        </div>
      )}
      {loading && <p className="muted small">Fetching quote…</p>}
      {qErr && <p className="err">{qErr}</p>}
      {q && (
        <ul className="sum" data-testid="sell-quote">
          <li><span>You sell</span><b className="mono">{f(q.inRaw, q.inDecimals)} {sym}</b></li>
          <li><span>Expected</span><b className="mono" style={{ color: "var(--cyan)" }}>{f(q.outRaw, 9)} SOL</b></li>
          <li><span>Minimum received</span><b className="mono">{f(q.minOutRaw, 9)} SOL</b></li>
          <li><span>Price impact</span><b className="mono" style={{ color: q.priceImpactPct > 15 ? "var(--red)" : q.priceImpactPct > 5 ? "var(--violet)" : "var(--cyan)" }}>{q.priceImpactPct.toFixed(2)}%</b></li>
        </ul>
      )}
      <div className="inline">
        <button className="btn ghost" onClick={refresh} disabled={!mint}>Refresh quote</button>
        <button className="btn danger" onClick={sell} disabled={!q} data-testid="sell-btn">Sell all {sym}</button>
      </div>
    </div>
  );
}
