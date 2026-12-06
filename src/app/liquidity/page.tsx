"use client";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import { PositionActions, SellAllPanel } from "@/components/PoolActions";
import * as T from "@/lib/token";
import * as R from "@/lib/raydium";
import { loadLaunches, loadPools, savePool, savePoolRecord, loadPendingPool, clearPendingPool } from "@/lib/history";
import { NETWORK } from "@/lib/config";
import Link from "next/link";
import MeteoraLiquidity from "./MeteoraLiquidity";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const f = R.fmtBn;

function useNames(dep: unknown) {
  return useMemo(() => Object.fromEntries(loadLaunches().map((l) => [l.mint, l.symbol])), [dep]); // eslint-disable-line
}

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
  const [tokAmt, setTokAmt] = useState(q.get("tokens") || "");
  const [solAmt, setSolAmt] = useState(q.get("sol") || "");
  const [tier, setTier] = useState<number | null>(q.get("tier") ? Number(q.get("tier")) : null);
  const [existing, setExisting] = useState<R.PoolView[]>([]);
  const [tick, setTick] = useState(0);
  const [resume, setResume] = useState(false);
  const [wantBurn, setWantBurn] = useState(q.get("burn") === "1");
  const names = useNames(tick);

  useEffect(() => {
    if (q.get("mint")) setResume(true);
    const pending = loadPendingPool();
    if (pending && pending.provider !== "meteora" && !q.get("mint")) {
      setMint(pending.mint);
      setTokAmt(pending.tokenAmount);
      setSolAmt(pending.solAmount);
      setTier(pending.tierIndex);
      setWantBurn(pending.burnLp);
      setResume(true);
    }
  }, [q]);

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
  const resumeName = names[mint] || (mint ? short(mint) : "token");

  const create = () => {
    if (!selTier) return;
    let pk: PublicKey;
    try { pk = new PublicKey(mint); } catch { return alert("Pick a token"); }
    const symb = names[mint] || short(mint);
    let poolId = "";
    let lpMint = "";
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
        lpMint = r.lpMint.toBase58();
        return { tx: r.tx, signers: r.signers };
      },
      onDone: async () => {
        savePool(poolId);
        savePoolRecord({ id: poolId, mint, initialSol: solAmt, initialTokens: tokAmt, lpMint, feePct: selTier.feePct, status: "active", at: Date.now() });
        clearPendingPool(mint);
        setTokAmt("");
        setSolAmt("");
        setResume(false);
        await reload();
        if (wantBurn && publicKey) {
          // User asked to burn LP after a resumed pool create — they confirm in a second dialog.
          try {
            const pos = (await R.listPositions(connection, publicKey, [poolId])).find((p) => p.id.toBase58() === poolId);
            if (pos && !pos.lpBalance.isZero()) {
              run({
                title: "Burn all LP tokens",
                actions: [`Burn ${f(pos.lpBalance, pos.lpDecimals)} LP — lock the initial liquidity forever`],
                irreversible: "You will never be able to withdraw this liquidity again. Nobody can.",
                build: async () => ({ tx: await R.buildBurnLp(connection, publicKey, pos, pos.lpBalance) }),
                onDone: async () => { const { updatePoolRecord } = await import("@/lib/history"); updatePoolRecord(poolId, { status: "burned" }); setWantBurn(false); await reload(); },
              });
            }
          } catch {}
        }
      },
    });
  };

  return (
    <>
      <div className="page-head">
        <h1>Liquidity</h1>
        <p>Pools on <b>Raydium CPMM</b> — Raydium&apos;s constant-product AMM, no OpenBook market needed. Your liquidity is an LP token in your wallet; trading fees compound into it automatically.</p>
      </div>
      {resume && mint && (
        <div className="note warn resume-banner" data-testid="resume-banner">
          <b>Finish the pool for {resumeName}</b>
          <p>The token is already minted. Review the amounts below and create the Raydium pool — this is the step that was left pending.</p>
        </div>
      )}
      <div className="two-col">
        <div>
          <div className="card">
            <h2>Your positions</h2>
            <p className="sub">LP tokens held by the connected wallet in token/SOL CPMM pools.</p>
            {!publicKey && <div className="empty">Connect a wallet to see your positions.</div>}
            {publicKey && positions === null && <div className="empty">Loading positions…</div>}
            {posErr && <p className="err">{posErr}</p>}
            {positions?.length === 0 && <div className="empty">No LP positions yet. Create a pool →</div>}
            {positions?.map((v) => <PositionActions key={v.id.toBase58()} v={v} names={names} reload={reload} />)}
          </div>
          {publicKey && <SellAllPanel tokens={sellable} names={names} reload={reload} />}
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

function LiquidityRouter() {
  const q = useSearchParams();
  // Previously saved Raydium recovery links carry a tier index.
  const legacy = q.get("provider") === "raydium" || q.has("tier");
  return <>
    <nav className="seg" aria-label="Pool protocol">
      <Link className={legacy ? "" : "on"} href="/liquidity" aria-current={legacy ? undefined : "page"}>Meteora DAMM v2</Link>
      <Link className={legacy ? "on" : ""} href="/liquidity?provider=raydium" aria-current={legacy ? "page" : undefined}>Raydium CPMM</Link>
    </nav>
    {legacy ? <Liquidity /> : <MeteoraLiquidity key={q.get("mint") || ""} initialMint={q.get("mint") || ""} />}
  </>;
}

export default function Page() {
  return <Suspense><LiquidityRouter /></Suspense>;
}
