"use client";
import { useEffect, useMemo, useState } from "react";
import BN from "bn.js";
import { CpAmm, deriveCustomizablePoolAddress, getCurrentPoint } from "@meteora-ag/cp-amm-sdk";
import { NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import { listMeteoraPositions, buildMeteoraPool, SWAP_FEES_BPS, type MeteoraPosition } from "@/lib/meteora";
import { fromRaw, toRaw, listWalletMints } from "@/lib/token";
import { finalizeTx } from "@/lib/tx";
import { loadLaunches, savePoolRecord } from "@/lib/history";
import { explorerUrl } from "@/lib/config";

const short = (s: string) => s.slice(0, 6) + "…" + s.slice(-5);
const format = (n: BN, decimals: number) => fromRaw(BigInt(n.toString()), decimals);
const message = (e: unknown) => e instanceof Error ? e.message : "RPC request failed";

function Position({ view, symbol, owner, reload }: {
  view: MeteoraPosition; symbol: string; owner: PublicKey; reload: () => void;
}) {
  const { connection } = useConnection();
  const amm = useMemo(() => new CpAmm(connection), [connection]);
  const { run } = useTx();
  const [sol, setSol] = useState("");
  const { pool, positionState: state } = view;
  const solIsA = pool.tokenAMint.equals(NATIVE_MINT);
  const params = { owner, position: view.position, pool: state.pool, positionNftAccount: view.positionNftAccount,
    tokenAMint: pool.tokenAMint, tokenBMint: pool.tokenBMint, tokenAVault: pool.tokenAVault, tokenBVault: pool.tokenBVault,
    tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID };
  const quoteParams = { ...pool, minSqrtPrice: pool.sqrtMinPrice, maxSqrtPrice: pool.sqrtMaxPrice };
  const amounts = (a: BN, b: BN) => format(solIsA ? a : b, 9) + " SOL + " + format(solIsA ? b : a, view.decimals) + " " + symbol;
  function liquidityValue(delta: BN) {
    if (delta.isZero()) return "0";
    const q = amm.getWithdrawQuote({ ...quoteParams, liquidityDelta: delta });
    return amounts(q.outAmountA, q.outAmountB);
  }
  let add: ReturnType<CpAmm["getDepositQuote"]> | undefined;
  try {
    const input = new BN(toRaw(sol, 9).toString());
    if (input.gtn(0)) add = amm.getDepositQuote({ ...quoteParams, inAmount: input, isTokenA: solIsA });
  } catch {}
  function review(title: string, actions: string[], build: () => Promise<Transaction>) {
    run({ title, actions, build: async () => ({ tx: await finalizeTx(connection, owner, await build()) }), onDone: reload });
  }
  function deposit() {
    if (!add) return;
    const maxOther = add.outputAmount.muln(101).addn(99).divn(100);
    const maxA = solIsA ? add.consumedInputAmount : maxOther;
    const maxB = solIsA ? maxOther : add.consumedInputAmount;
    const liquidityDelta = add.liquidityDelta;
    review("Add Meteora liquidity", ["Deposit up to " + amounts(maxA, maxB)], () =>
      amm.addLiquidity({ ...params, liquidityDelta, maxAmountTokenA: maxA, maxAmountTokenB: maxB,
        tokenAAmountThreshold: maxA, tokenBAmountThreshold: maxB }));
  }
  function withdraw(percent: number) {
    const liquidityDelta = state.unlockedLiquidity.muln(percent).divn(100);
    const q = amm.getWithdrawQuote({ ...quoteParams, liquidityDelta });
    const minA = q.outAmountA.muln(99).divn(100), minB = q.outAmountB.muln(99).divn(100);
    review("Remove " + percent + "% of unlocked liquidity", ["Receive at least " + amounts(minA, minB)], async () =>
      amm.removeLiquidity({ ...params, liquidityDelta, tokenAAmountThreshold: minA, tokenBAmountThreshold: minB,
        vestings: [], currentPoint: await getCurrentPoint(connection, pool.activationType) }));
  }
  return <article className="card">
    <h3>{symbol} / SOL</h3>
    <a className="mono" href={explorerUrl("address", state.pool.toBase58())} target="_blank" rel="noreferrer">Pool {short(state.pool.toBase58())} ↗</a>
    <ul className="sum"><li><span>Withdrawable liquidity</span><b>{liquidityValue(state.unlockedLiquidity)}</b></li>
      {!state.permanentLockedLiquidity.isZero() && <li><span>Permanently locked</span><b>{liquidityValue(state.permanentLockedLiquidity)}</b></li>}
      {!state.vestedLiquidity.isZero() && <li><span>Vesting</span><b>{liquidityValue(state.vestedLiquidity)}</b></li>}
    </ul>
    <label className="field">SOL to add<input className="input mono" inputMode="decimal" value={sol} onChange={e => setSol(e.target.value)} /></label>
    <div className="inline"><button className="btn" disabled={!add || add.liquidityDelta.isZero()} onClick={deposit}>Add liquidity</button>
      {[25, 50, 100].map(p => <button key={p} className="btn" disabled={state.unlockedLiquidity.muln(p).divn(100).isZero()} onClick={() => withdraw(p)}>Remove {p}%</button>)}
      <button className="btn" onClick={() => review("Claim trading fees", ["Send accrued pool fees to your wallet"], () => amm.claimPositionFee(params))}>Claim fees</button></div>
  </article>;
}

function WalletPools({ owner, initialMint }: { owner: PublicKey; initialMint: string }) {
  const { connection } = useConnection();
  const { run } = useTx();
  const [tick, setTick] = useState(0);
  const reload = () => setTick(n => n + 1);
  const [positions, setPositions] = useState<MeteoraPosition[] | null>(null);
  const [tokens, setTokens] = useState<Awaited<ReturnType<typeof listWalletMints>>>([]);
  const [positionError, setPositionError] = useState("");
  const [tokenError, setTokenError] = useState("");
  const [mint, setMint] = useState(initialMint);
  const [tokenAmount, setTokenAmount] = useState("");
  const [solAmount, setSolAmount] = useState("");
  const [feeBps, setFeeBps] = useState(SWAP_FEES_BPS[0]);
  const [poolExists, setPoolExists] = useState<boolean | null>(null);
  const [lookupError, setLookupError] = useState("");
  const names = useMemo(() => new Map(loadLaunches().map(l => [l.mint, l.symbol])), [tick]);
  useEffect(() => {
    let active = true;
    setPositionError(""); setTokenError("");
    listMeteoraPositions(connection, owner).then(p => { if (active) setPositions(p); })
      .catch(e => { if (active) setPositionError(message(e)); });
    listWalletMints(connection, owner).then(t => { if (active) setTokens(t); })
      .catch(e => { if (active) setTokenError(message(e)); });
    return () => { active = false; };
  }, [connection, owner, tick]);
  useEffect(() => {
    let active = true;
    setPoolExists(null); setLookupError("");
    if (mint) {
      try {
        const id = deriveCustomizablePoolAddress(new PublicKey(mint), NATIVE_MINT);
        connection.getAccountInfo(id, "confirmed").then(a => { if (active) setPoolExists(!!a); })
          .catch(e => { if (active) setLookupError(message(e)); });
      } catch { setLookupError("Invalid token mint"); }
    }
    return () => { active = false; };
  }, [connection, mint, tick]);
  const choices = new Set([...tokens.map(t => t.mint), ...names.keys(), ...(positions || []).map(p => p.tokenMint.toBase58())]);
  if (initialMint) choices.add(initialMint);
  choices.delete(NATIVE_MINT.toBase58());
  const selected = (positions || []).filter(p => !mint || p.tokenMint.toBase58() === mint);
  function create() {
    const pk = new PublicKey(mint);
    let id = "";
    run({ title: "Create Meteora DAMM v2 pool", actions: ["Deposit " + tokenAmount + " tokens and " + solAmount + " SOL", "Swap fee: " + feeBps / 100 + "%"],
      build: async () => {
        const r = await buildMeteoraPool(connection, owner, { mint: pk, tokenAmount, solAmount, feeBps, lockLiquidity: false });
        id = r.poolId.toBase58();
        return r;
      }, onDone: () => { savePoolRecord({ provider: "meteora", id, mint, initialSol: solAmount, initialTokens: tokenAmount, feePct: feeBps / 100, status: "active", at: Date.now() }); reload(); } });
  }
  return <>
    <div className="inline"><label className="field">Token<select className="input" value={mint} data-testid="pool-token" onChange={e => { setPoolExists(null); setMint(e.target.value); }}>
      <option value="">All my tokens</option>{[...choices].map(id => <option key={id} value={id}>{names.get(id) || short(id)}</option>)}
    </select></label><button className="btn" onClick={reload}>Refresh</button></div>
    {tokenError && <p className="err" role="alert">{tokenError}</p>}
    <h2>Your Meteora positions</h2>
    {positionError && <p className="err" role="alert">{positionError}</p>}
    {!positions && !positionError && <p>Loading positions…</p>}
    {positions && !selected.length && !positionError && <p>No position NFT for {mint ? "this token" : "a token/SOL pool"} in this wallet.</p>}
    {selected.map(view => <Position key={view.position.toBase58()} view={view} owner={owner} reload={reload} symbol={names.get(view.tokenMint.toBase58()) || short(view.tokenMint.toBase58())} />)}
    {lookupError && <p className="err" role="alert">{lookupError}</p>}
    {mint && poolExists && !selected.length && <p>A Meteora pool already exists for this token.</p>}
    {mint && poolExists === false && <section className="card">
      <h2>Create a Meteora pool</h2>
      <label className="field">Token amount<input className="input" value={tokenAmount} onChange={e => setTokenAmount(e.target.value)} /></label>
      <label className="field">SOL amount<input className="input" value={solAmount} onChange={e => setSolAmount(e.target.value)} /></label>
      <label className="field">Swap fee<select className="input" value={feeBps} onChange={e => setFeeBps(Number(e.target.value))}>{SWAP_FEES_BPS.map(n => <option key={n} value={n}>{n / 100}%</option>)}</select></label>
      <button className="btn primary" disabled={!(Number(tokenAmount.replace(/,/g, "")) > 0 && Number(solAmount) > 0)} onClick={create}>Review &amp; create pool</button>
    </section>}
  </>;
}

export default function MeteoraLiquidity({ initialMint }: { initialMint: string }) {
  const { publicKey } = useWallet();
  const { connection } = useConnection();
  return <><div className="page-head"><h1>Liquidity</h1><p>Manage your Meteora DAMM v2 token/SOL positions.</p></div>
    {publicKey ? <WalletPools key={publicKey.toBase58() + connection.rpcEndpoint} owner={publicKey} initialMint={initialMint} /> : <p>Connect the wallet that holds the position NFT.</p>}</>;
}
