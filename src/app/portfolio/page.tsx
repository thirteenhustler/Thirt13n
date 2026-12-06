"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PositionActions, SellAllPanel } from "@/components/PoolActions";
import { useMetaImage } from "@/components/useMetaImage";
import * as T from "@/lib/token";
import * as R from "@/lib/raydium";
import { loadLaunches, loadPoolRecords, loadPools, type LpStatus, type PoolRecord } from "@/lib/history";
import { explorerUrl, IS_MAINNET, NETWORK } from "@/lib/config";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const f = R.fmtBn;

type Dx = {
  priceUsd: number | null;
  changeH24: number | null;
  volumeH24: number | null;
  liquidityUsd: number | null;
  marketCap: number | null;
  pairAddress: string | null;
};

type Card = {
  mint: string;
  name: string;
  symbol: string;
  decimals: number;
  supply: string;
  uri?: string;
  balance: string;
  pool?: R.PoolView | null;
  record?: PoolRecord;
  status: LpStatus | "none";
  priceSol: number | null;
  solUsd: number | null;
  dx: Dx | null;
};

function statusLabel(s: Card["status"]): { text: string; cls: string } {
  if (s === "active") return { text: "LP active", cls: "ok" };
  if (s === "burned") return { text: "LP burned", cls: "bad" };
  if (s === "locked") return { text: "Position locked", cls: "warn" };
  if (s === "withdrawn") return { text: "LP withdrawn", cls: "warn" };
  return { text: "no pool", cls: "" };
}

function Chart({ mint, pair, priceSol }: { mint: string; pair: string | null; priceSol: number | null }) {
  if (IS_MAINNET && (pair || mint)) {
    const id = pair || mint;
    return (
      <div className="chart-frame">
        <iframe
          title="DexScreener chart"
          src={`https://dexscreener.com/solana/${id}?embed=1&theme=dark&trades=0&info=0`}
          loading="lazy"
        />
      </div>
    );
  }
  return (
    <div className="chart-placeholder" data-testid="chart-placeholder">
      <div className="chart-scan" />
      <div>
        <b>Live chart on mainnet</b>
        <p>DexScreener embeds are available when this app runs on mainnet. On {NETWORK}, the price below is read live from the Raydium pool reserves.</p>
        <p className="mono" style={{ margin: "10px 0 0", color: "var(--cyan)", fontSize: "1.15rem" }}>
          {priceSol != null && priceSol > 0 ? `${priceSol.toPrecision(4)} SOL` : "—"}
        </p>
      </div>
    </div>
  );
}

function TokenCard({ c, names, reload }: { c: Card; names: Record<string, string>; reload: () => Promise<void> }) {
  const img = useMetaImage(c.uri);
  const st = statusLabel(c.status);
  const priceUsd = c.dx?.priceUsd ?? (c.priceSol != null && c.solUsd ? c.priceSol * c.solUsd : null);
  const supplyNum = Number(c.supply.replace(/,/g, ""));
  const mcapUsd = c.dx?.marketCap ?? (priceUsd != null && Number.isFinite(supplyNum) ? priceUsd * supplyNum : null);
  const liqSol = c.pool ? Number(c.pool.solReserve.toString()) / 1e9 : null;
  const liqUsd = c.dx?.liquidityUsd ?? (liqSol != null && c.solUsd ? liqSol * c.solUsd : null);
  const change = c.dx?.changeH24 ?? null;
  const vol = c.dx?.volumeH24 ?? null;
  const sellable = Number(c.balance.replace(/,/g, "")) > 0 ? [{ mint: c.mint, amount: c.balance }] : [];

  return (
    <article className="card folio-card" data-testid="folio-card">
      <div className="folio-head">
        <div className="preview-token" style={{ margin: 0 }}>
          <div className="av">{img ? <img src={img} alt="" /> : c.symbol.slice(0, 3)}</div>
          <div style={{ minWidth: 0 }}>
            <b data-testid="folio-name">{c.name}</b>
            <div className="mono muted small">${c.symbol} · {short(c.mint)}</div>
          </div>
        </div>
        <span className={`tag ${st.cls}`} data-testid="lp-status">{st.text}</span>
      </div>

      <Chart mint={c.mint} pair={c.dx?.pairAddress || c.pool?.id.toBase58() || null} priceSol={c.priceSol} />

      <div className="kv folio-kv">
        <div><span>Price</span><b className="mono">{c.priceSol != null ? `${c.priceSol.toPrecision(4)} SOL` : "—"}{priceUsd != null ? ` · $${priceUsd < 0.01 ? priceUsd.toPrecision(3) : priceUsd.toFixed(4)}` : ""}</b></div>
        <div><span>Market cap</span><b className="mono">{mcapUsd != null ? `$${mcapUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}</b></div>
        <div><span>24h volume</span><b className="mono">{vol != null ? `$${vol.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}{!IS_MAINNET && <small className="muted"> mainnet</small>}</b></div>
        <div><span>24h change</span><b className="mono" style={{ color: change == null ? undefined : change >= 0 ? "var(--cyan)" : "var(--red)" }}>{change == null ? (IS_MAINNET ? "—" : "— mainnet") : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`}</b></div>
        <div><span>Current liquidity</span><b className="mono">{liqSol != null ? `${liqSol.toPrecision(4)} SOL` : "—"}{liqUsd != null ? ` · $${liqUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : ""}</b></div>
        <div><span>Initial liquidity</span><b className="mono">{c.record ? `${c.record.initialTokens} + ${c.record.initialSol} SOL` : "—"}</b></div>
        <div><span>Supply</span><b className="mono">{c.supply}</b></div>
        <div><span>Decimals</span><b className="mono">{c.decimals}</b></div>
      </div>

      <div className="folio-links">
        <a className="btn tiny ghost" href={explorerUrl("address", c.mint)} target="_blank" rel="noreferrer">Token ↗</a>
        {c.pool && <a className="btn tiny ghost" href={explorerUrl("address", c.pool.id.toBase58())} target="_blank" rel="noreferrer">Pool ↗</a>}
        <Link className="btn tiny ghost" href={`/manage?mint=${c.mint}`}>Manage</Link>
        {c.status === "none" && <Link className="btn tiny" href={`/liquidity?mint=${c.mint}`}>Create pool</Link>}
      </div>

      {c.pool && <PositionActions v={c.pool} names={names} reload={reload} compact />}
      {sellable.length > 0 && c.pool && (
        <div style={{ marginTop: 12 }}>
          <SellAllPanel tokens={sellable} names={names} reload={reload} />
        </div>
      )}
    </article>
  );
}

export default function PortfolioPage() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [cards, setCards] = useState<Card[] | null>(null);
  const [err, setErr] = useState("");
  const [solUsd, setSolUsd] = useState<number | null>(null);

  const names = useMemo(() => {
    const n: Record<string, string> = {};
    for (const l of loadLaunches()) n[l.mint] = l.symbol;
    for (const c of cards || []) n[c.mint] = c.symbol;
    return n;
  }, [cards]);

  const reload = useCallback(async () => {
    if (!publicKey) return;
    setErr("");
    try {
      const launches = loadLaunches();
      const records = loadPoolRecords();
      const positions = await R.listPositions(connection, publicKey, loadPools());
      const byMintPos = new Map<string, R.PoolView>();
      for (const p of positions) {
        const m = p.tokenMint.toBase58();
        const prev = byMintPos.get(m);
        if (!prev || p.solReserve.gt(prev.solReserve)) byMintPos.set(m, p);
      }
      const mints = new Set<string>([...launches.map((l) => l.mint), ...records.map((r) => r.mint), ...byMintPos.keys()]);
      const recByMint = new Map(records.map((r) => [r.mint, r]));
      // If several records for one mint, prefer the one matching the deepest pool
      const recByPool = new Map(records.map((r) => [r.id, r]));

      let usd: number | null = null;
      try {
        const j = await (await fetch("/api/price")).json();
        usd = j.usd ?? null;
        setSolUsd(usd);
      } catch {}

      const out: Card[] = [];
      for (const mint of mints) {
        try {
          const info = await T.fetchTokenInfo(connection, new PublicKey(mint), publicKey);
          const launch = launches.find((l) => l.mint === mint);
          const pool = byMintPos.get(mint) || null;
          const record = (pool && recByPool.get(pool.id.toBase58())) || recByMint.get(mint);
          let status: Card["status"] = "none";
          if (pool && !pool.lpBalance.isZero()) status = "active";
          else if (record?.provider === "meteora") status = record.status;
          else if (record?.status === "burned") status = "burned";
          else if (record?.status === "withdrawn" || (pool && pool.lpBalance.isZero()) || (record && !pool)) status = "withdrawn";
          else if (record) status = record.status;

          let dx: Dx | null = null;
          if (IS_MAINNET) {
            try {
              const r = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`);
              const j = await r.json();
              const pair = (j.pairs || []).find((x: any) => x.chainId === "solana" && (x.quoteToken?.symbol === "SOL" || x.quoteToken?.address?.startsWith("So111"))) || (j.pairs || [])[0];
              if (pair) {
                dx = {
                  priceUsd: pair.priceUsd ? Number(pair.priceUsd) : null,
                  changeH24: pair.priceChange?.h24 ?? null,
                  volumeH24: pair.volume?.h24 ?? null,
                  liquidityUsd: pair.liquidity?.usd ?? null,
                  marketCap: pair.marketCap ?? pair.fdv ?? null,
                  pairAddress: pair.pairAddress || null,
                };
              }
            } catch {}
          }

          out.push({
            mint,
            name: info.metadata?.name || launch?.name || short(mint),
            symbol: info.metadata?.symbol || launch?.symbol || "TKN",
            decimals: info.decimals,
            supply: T.fromRaw(info.supplyRaw, info.decimals),
            uri: info.metadata?.uri,
            balance: T.fromRaw(info.walletBalanceRaw, info.decimals),
            pool,
            record,
            status,
            priceSol: pool ? pool.priceSol : dx?.priceUsd && usd ? dx.priceUsd / usd : null,
            solUsd: usd,
            dx,
          });
        } catch (e: any) {
          console.warn("portfolio skip", mint, e?.message);
        }
      }
      out.sort((a, b) => {
        const rank = (s: Card["status"]) => (s === "active" ? 0 : s === "burned" ? 1 : s === "withdrawn" ? 2 : 3);
        return rank(a.status) - rank(b.status) || a.symbol.localeCompare(b.symbol);
      });
      setCards(out);
    } catch (e: any) {
      setErr(e.message);
      setCards([]);
    }
  }, [publicKey, connection]);

  useEffect(() => { if (publicKey) reload(); else setCards(null); }, [publicKey, reload]);

  return (
    <>
      <div className="page-head">
        <h1>Portfolio</h1>
        <p>Tokens you launched here and pools whose LP you hold. Prices and liquidity come from the on-chain pool; 24h volume and the live chart come from DexScreener on mainnet.</p>
      </div>
      {!publicKey && <div className="card empty">Connect a wallet to see your portfolio.</div>}
      {publicKey && cards === null && <div className="card empty">Loading portfolio…</div>}
      {err && <p className="err">{err}</p>}
      {publicKey && cards?.length === 0 && (
        <div className="card empty">
          Nothing here yet. <Link href="/launch">Launch a token</Link> — the pool can be created in the same flow.
        </div>
      )}
      <div className="folio-grid">
        {cards?.map((c) => <TokenCard key={c.mint} c={c} names={names} reload={reload} />)}
      </div>
    </>
  );
}
