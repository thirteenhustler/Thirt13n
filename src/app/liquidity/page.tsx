"use client";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import * as T from "@/lib/token";
import * as L from "@/lib/liquidity";
import { loadLaunches } from "@/lib/history";
import { explorerUrl, NETWORK } from "@/lib/config";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const fmt = (b: BN, d: number) => T.fromRaw(BigInt(b.toString()), d);
const FEES = [25, 100, 200, 500];

function PositionCard({ v, names, reload }: { v: L.PositionView; names: Record<string, string>; reload: () => Promise<void> }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const [addSol, setAddSol] = useState("");
  const [addTok, setAddTok] = useState<string>("");
  const [pct, setPct] = useState(50);
  const [swapIn, setSwapIn] = useState<"sol" | "token">("sol");
  const [swapAmt, setSwapAmt] = useState("");
  const sym = names[v.tokenMint.toBase58()] || short(v.tokenMint.toBase58());
  const locked = !v.lockedLiquidity.isZero();
  const unlocked = !v.unlockedLiquidity.isZero();

  useEffect(() => {
    if (!addSol || !(Number(addSol) > 0)) return setAddTok("");
    L.quoteAdd(connection, v, addSol).then((q) => setAddTok(fmt(q.tokenIn, v.tokenDecimals))).catch(() => setAddTok(""));
  }, [addSol, v, connection]);

  return (
    <div className="pos" data-testid="position">
      <div className="pos-head">
        <div>
          <b style={{ fontSize: "1.05rem" }}>{sym} / SOL</b>{" "}
          <span className="tag">{(v.feeBps / 100).toFixed(2)}% fee</span>{" "}
          {locked && <span className="tag ok">{unlocked ? "partly locked" : "locked forever"}</span>}
          <div className="mono muted small">pool {short(v.pool.toBase58())} · position {short(v.position.toBase58())}</div>
        </div>
        <a className="btn tiny ghost" href={explorerUrl("address", v.pool.toBase58())} target="_blank" rel="noreferrer">Pool ↗</a>
      </div>
      <div className="kv">
        <div><span>Withdrawable {sym}</span><b>{fmt(v.tokenAmount, v.tokenDecimals)}</b></div>
        <div><span>Withdrawable SOL</span><b data-testid="pos-sol">{fmt(v.solAmount, 9)}</b></div>
        <div><span>Locked value</span><b>{locked ? `${fmt(v.lockedSolAmount, 9)} SOL` : "—"}</b></div>
        <div><span>Unclaimed fees</span><b>{fmt(v.feeSol, 9)} SOL{v.feeToken.isZero() ? "" : ` + ${fmt(v.feeToken, v.tokenDecimals)}`}</b></div>
        <div><span>Price</span><b>{v.priceSolPerToken.toPrecision(4)} SOL</b></div>
        <div><span>Pool {sym}</span><b>{fmt(v.poolTokenReserve, v.tokenDecimals)}</b></div>
        <div><span>Pool SOL</span><b>{fmt(v.poolSolReserve, 9)}</b></div>
        <div><span>Status</span><b>{unlocked ? "active" : "locked"}</b></div>
      </div>
      <div className="auth">
        <div className="auth-row">
          <div className="top"><b>Add liquidity</b><span className="muted small">{addTok && `needs ≈ ${addTok} ${sym}`}</span></div>
          <div className="inline">
            <input className="input mono" placeholder="SOL amount" value={addSol} onChange={(e) => setAddSol(e.target.value)} data-testid="add-sol" />
            <button className="btn" disabled={!(Number(addSol) > 0)} data-testid="add-btn" onClick={() => run({
              title: "Add liquidity",
              actions: [`Deposit ${addSol} SOL + ≈${addTok} ${sym} into the pool (1% slippage max)`],
              costNote: `Includes the ${addSol} SOL you deposit (withdrawable later).`,
              build: async () => ({ tx: (await L.buildAddLiquidity(connection, publicKey!, v, addSol)).tx }),
              onDone: reload,
            })}>Add</button>
          </div>
        </div>
        <div className="auth-row">
          <div className="top"><b>Remove liquidity</b><span className="mono small">{pct}%</span></div>
          <div className="inline" style={{ alignItems: "center" }}>
            {[25, 50, 75, 100].map((p) => <button key={p} className={`btn tiny ${pct === p ? "primary" : ""}`} onClick={() => setPct(p)}>{p}%</button>)}
            <button className="btn" disabled={!unlocked} data-testid="remove-btn" onClick={() => run({
              title: `Remove ${pct}% liquidity`,
              actions: [
                `Withdraw ${pct}% of your unlocked liquidity (≈ ${fmt(v.solAmount.muln(pct).divn(100), 9)} SOL + ${fmt(v.tokenAmount.muln(pct).divn(100), v.tokenDecimals)} ${sym})`,
                ...(pct === 100 && !locked ? ["Claim pending fees and close the position (rent refunded)"] : []),
              ],
              build: async () => ({ tx: await L.buildRemoveLiquidity(connection, publicKey!, v, pct) }),
              onDone: reload,
            })}>Remove</button>
          </div>
        </div>
        <div className="auth-row">
          <div className="top"><b>Fees & lock</b></div>
          <div className="inline">
            <button className="btn" disabled={v.feeSol.isZero() && v.feeToken.isZero()} data-testid="claim-btn" onClick={() => run({
              title: "Claim LP fees", actions: [`Claim ${fmt(v.feeSol, 9)} SOL${v.feeToken.isZero() ? "" : ` + ${fmt(v.feeToken, v.tokenDecimals)} ${sym}`} of trading fees`],
              build: async () => ({ tx: await L.buildClaimFees(connection, publicKey!, v) }), onDone: reload,
            })}>Claim fees</button>
            <button className="btn danger" disabled={!unlocked} data-testid="lock-btn" onClick={() => run({
              title: "Lock liquidity forever",
              actions: [`Permanently lock all unlocked liquidity of this position (≈ ${fmt(v.solAmount, 9)} SOL + ${fmt(v.tokenAmount, v.tokenDecimals)} ${sym})`, "You keep the position NFT and can still claim trading fees"],
              irreversible: "The locked SOL and tokens can NEVER be withdrawn again, by anyone. This is the equivalent of burning LP tokens on other AMMs.",
              build: async () => ({ tx: await L.buildPermanentLock(connection, publicKey!, v) }), onDone: reload,
            })}>Lock forever</button>
          </div>
        </div>
        <div className="auth-row">
          <div className="top"><b>Swap</b><span className="muted small">buy or sell against this pool</span></div>
          <div className="inline">
            <select className="input" style={{ flex: "0 0 150px" }} value={swapIn} onChange={(e) => setSwapIn(e.target.value as any)}>
              <option value="sol">SOL → {sym}</option>
              <option value="token">{sym} → SOL</option>
            </select>
            <input className="input mono" placeholder={`Amount in ${swapIn === "sol" ? "SOL" : sym}`} value={swapAmt} onChange={(e) => setSwapAmt(e.target.value)} />
            <button className="btn" disabled={!(Number(swapAmt) > 0)} onClick={() => run({
              title: "Swap", actions: [`Swap ${swapAmt} ${swapIn === "sol" ? "SOL" : sym} for ${swapIn === "sol" ? sym : "SOL"} (3% max slippage)`],
              build: async () => ({ tx: (await L.buildSwap(connection, publicKey!, v, swapIn, swapAmt)).tx }), onDone: reload,
            })}>Swap</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Liquidity() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const q = useSearchParams();
  const [tokens, setTokens] = useState<{ mint: string; label: string; amount: string }[]>([]);
  const [mint, setMint] = useState(q.get("mint") || "");
  const [tokAmt, setTokAmt] = useState("");
  const [solAmt, setSolAmt] = useState("");
  const [fee, setFee] = useState(100);
  const [lock, setLock] = useState(false);
  const [exists, setExists] = useState<string | null>(null);
  const [positions, setPositions] = useState<L.PositionView[] | null>(null);
  const [posErr, setPosErr] = useState("");
  const names = useMemo(() => Object.fromEntries(loadLaunches().map((l) => [l.mint, l.symbol])), [tokens]);

  const reload = useCallback(async () => {
    if (!publicKey) return;
    try {
      setPosErr("");
      setPositions(await L.listPositions(connection, publicKey));
    } catch (e: any) {
      setPosErr(e.message);
      setPositions([]);
    }
    try {
      const held = await T.listWalletMints(connection, publicKey);
      setTokens(held.map((h) => ({ mint: h.mint, amount: h.amount, label: names[h.mint] || short(h.mint) })));
    } catch {}
  }, [publicKey, connection]); // eslint-disable-line

  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    setExists(null);
    try {
      const pk = new PublicKey(mint);
      const pool = L.poolAddressFor(pk);
      L.amm(connection).isPoolExist(pool).then((e) => setExists(e ? pool.toBase58() : null)).catch(() => {});
    } catch {}
  }, [mint, connection]);

  const sel = tokens.find((t) => t.mint === mint);
  const price = Number(solAmt) > 0 && Number(tokAmt.replace(/,/g, "")) > 0 ? Number(solAmt) / Number(tokAmt.replace(/,/g, "")) : 0;

  const create = () => {
    let pk: PublicKey;
    try { pk = new PublicKey(mint); } catch { return alert("Pick a token"); }
    const symb = names[mint] || short(mint);
    run({
      title: "Create pool on Meteora DAMM v2",
      actions: [
        `Create a ${symb}/SOL constant-product pool (full range) with a ${(fee / 100).toFixed(2)}% swap fee`,
        `Deposit ${tokAmt} ${symb} + ${solAmt} SOL — opening price ${price ? price.toPrecision(4) : "?"} SOL per ${symb}`,
        "Mint a position NFT to your wallet (it represents your liquidity)",
        lock ? "Permanently lock the initial liquidity" : "Keep liquidity withdrawable",
      ],
      irreversible: lock ? "The initial liquidity will be locked forever: you will never be able to withdraw these tokens and SOL. You can still claim trading fees." : undefined,
      costNote: `Includes the ${solAmt} SOL you deposit into the pool. Meteora charges no pool-creation fee; the rest is account rent.`,
      build: async () => {
        const r = await L.buildCreatePool(connection, publicKey!, { mint: pk, tokenAmount: tokAmt, solAmount: solAmt, feeBps: fee, lockLiquidity: lock });
        return { tx: r.tx, signers: [r.positionNft] };
      },
      onDone: async () => { setTokAmt(""); setSolAmt(""); await reload(); },
    });
  };

  return (
    <>
      <div className="page-head">
        <h1>Liquidity</h1>
        <p>Token/SOL pools on <b>Meteora DAMM v2</b> — the cheapest way to open a real on-chain pool (no protocol creation fee). Your liquidity is a position NFT in your wallet.</p>
      </div>
      <div className="two-col">
        <div>
          <div className="card">
            <h2>Your positions</h2>
            <p className="sub">Positions held by the connected wallet in token/SOL pools.</p>
            {!publicKey && <div className="empty">Connect a wallet to see your positions.</div>}
            {publicKey && positions === null && <div className="empty">Loading positions…</div>}
            {posErr && <p className="err">{posErr}</p>}
            {positions?.length === 0 && <div className="empty">No positions yet. Create a pool →</div>}
            {positions?.map((v) => <PositionCard key={v.position.toBase58()} v={v} names={names} reload={reload} />)}
          </div>
          <div className="card">
            <h3>Why Meteora DAMM v2?</h3>
            <div className="table-wrap">
              <table className="costs">
                <thead><tr><th>AMM</th><th>Pool creation (mainnet)</th><th>Notes</th></tr></thead>
                <tbody>
                  <tr><td>Meteora DAMM v2</td><td className="n">≈ 0.025 SOL</td><td>Rent only (measured). Permanent lock built in. Same program on devnet.</td></tr>
                  <tr><td>Raydium CPMM</td><td className="n">≈ 0.19 SOL</td><td>0.15 SOL protocol create-pool fee + ≈0.04 SOL rent (Raydium docs).</td></tr>
                  <tr><td>Raydium AMM v4</td><td className="n">≈ 0.30 SOL</td><td>Legacy; 0.15 SOL fee + ≈0.15 SOL rent.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <aside className="card sticky">
          <h2>Create a pool</h2>
          <p className="sub">Your amounts set the opening price.</p>
          <div className="field">
            <label>Token</label>
            <select className="input" value={mint} onChange={(e) => setMint(e.target.value)} data-testid="pool-token">
              <option value="">Select a token…</option>
              {mint && !sel && <option value={mint}>{short(mint)}</option>}
              {tokens.map((t) => <option key={t.mint} value={t.mint}>{t.label} — {t.amount}</option>)}
            </select>
          </div>
          {exists && <p className="note warn">A DAMM v2 customizable pool for this token already exists ({short(exists)}). Add liquidity to it from your positions instead.</p>}
          <div className="field">
            <label>Token amount {sel && <small>balance {sel.amount}</small>}</label>
            <input className="input mono" value={tokAmt} onChange={(e) => setTokAmt(e.target.value)} placeholder="e.g. 800000000" data-testid="pool-token-amount" />
          </div>
          <div className="field">
            <label>SOL amount</label>
            <input className="input mono" value={solAmt} onChange={(e) => setSolAmt(e.target.value)} placeholder="e.g. 5" data-testid="pool-sol-amount" />
          </div>
          <div className="field">
            <label>Swap fee</label>
            <div className="inline">
              {FEES.map((x) => <button key={x} className={`btn tiny ${fee === x ? "primary" : ""}`} onClick={() => setFee(x)}>{(x / 100).toFixed(2)}%</button>)}
            </div>
          </div>
          <label className={`opt ${lock ? "on" : ""}`}>
            <input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} />
            <div><b>Lock liquidity forever</b><span>Builds trust; you can still claim fees. Irreversible.</span></div>
          </label>
          <ul className="sum">
            <li><span>Opening price</span><b className="mono">{price ? `${price.toPrecision(4)} SOL` : "—"}</b></li>
            <li><span>Pool creation cost</span><b className="mono">≈ 0.0247 SOL</b></li>
            <li><span>Network</span><b className="mono">{NETWORK}</b></li>
          </ul>
          <button className="btn primary block lg" disabled={!publicKey || !mint || !(Number(solAmt) > 0) || !(Number(tokAmt.replace(/,/g, "")) > 0) || !!exists} onClick={create} data-testid="create-pool-btn">
            {publicKey ? "Review & create pool" : "Connect a wallet first"}
          </button>
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <Suspense><Liquidity /></Suspense>;
}
