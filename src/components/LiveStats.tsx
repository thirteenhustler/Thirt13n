"use client";
import { useEffect, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { NETWORK_LABEL, NETWORK } from "@/lib/config";
import { loadLaunches } from "@/lib/history";

type S = { price: number | null; change: number | null; slot: number | null; tps: number | null; epoch: number | null; epochPct: number; launches: number; height: number | null };

export default function LiveStats() {
  const { connection } = useConnection();
  const [s, setS] = useState<S>({ price: null, change: null, slot: null, tps: null, epoch: null, epochPct: 0, launches: 0, height: null });
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const [ep, perf] = await Promise.all([connection.getEpochInfo(), connection.getRecentPerformanceSamples(4).catch(() => [])]);
        const tps = perf.length ? perf.reduce((a, p) => a + p.numTransactions / p.samplePeriodSecs, 0) / perf.length : null;
        if (alive) setS((o) => ({ ...o, slot: ep.absoluteSlot, epoch: ep.epoch, epochPct: (ep.slotIndex / ep.slotsInEpoch) * 100, tps, height: ep.blockHeight ?? null, launches: loadLaunches().length }));
        setErr(false);
      } catch {
        setErr(true);
      }
    };
    const price = async () => {
      try {
        const j = await (await fetch("/api/price")).json();
        if (alive) setS((o) => ({ ...o, price: j.usd, change: j.change24h }));
      } catch {}
    };
    tick();
    price();
    const a = setInterval(tick, 4000);
    const b = setInterval(price, 60000);
    return () => {
      alive = false;
      clearInterval(a);
      clearInterval(b);
    };
  }, [connection]);
  const f = (n: number | null, d = 0) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: d }));
  return (
    <div className="terminal" data-testid="live-stats">
      <div className="term-head">
        <span className="dots">
          <i />
          <i />
          <i />
        </span>
        <span>solana://{NETWORK_LABEL[NETWORK].toLowerCase()}</span>
        <span className="live">{err ? "RPC unreachable" : "live"}</span>
      </div>
      <div className="stats">
        <div className="stat">
          <span>SOL / USD</span>
          <b>
            {s.price == null ? "—" : `$${s.price.toFixed(2)}`}
            {s.change != null && <small style={{ color: s.change >= 0 ? "var(--teal)" : "var(--red)" }}>{s.change >= 0 ? "+" : ""}{s.change.toFixed(1)}%</small>}
          </b>
        </div>
        <div className="stat">
          <span>TPS</span>
          <b>{f(s.tps)}</b>
        </div>
        <div className="stat">
          <span>Slot</span>
          <b>{f(s.slot)}</b>
        </div>
        <div className="stat">
          <span>Epoch</span>
          <b>
            {f(s.epoch)}
            <small>{s.epoch != null ? `${s.epochPct.toFixed(1)}%` : ""}</small>
          </b>
          <div className="epoch-bar">
            <i style={{ width: `${s.epochPct}%` }} />
          </div>
        </div>
      </div>
      <div className="term-foot">
        <span>tokens launched here: {s.launches}</span>
        <span>block height {f(s.height)}</span>
      </div>
    </div>
  );
}
