"use client";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTx } from "@/components/TxRunner";
import { useMetaImage } from "@/components/useMetaImage";
import * as T from "@/lib/token";
import { loadLaunches } from "@/lib/history";
import { explorerUrl } from "@/lib/config";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
function parsePk(s: string): PublicKey | null {
  try { return new PublicKey(s.trim()); } catch { return null; }
}

type Item = { mint: string; label: string; sub: string };

function Manage() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { run } = useTx();
  const q = useSearchParams();
  const [items, setItems] = useState<Item[]>([]);
  const [sel, setSel] = useState<string>(q.get("mint") || "");
  const [paste, setPaste] = useState("");
  const [info, setInfo] = useState<T.TokenInfo | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);
  const me = publicKey?.toBase58();

  // inputs
  const [mintAmt, setMintAmt] = useState("");
  const [mintTo, setMintTo] = useState("");
  const [burnAmt, setBurnAmt] = useState("");
  const [newMintAuth, setNewMintAuth] = useState("");
  const [newFreezeAuth, setNewFreezeAuth] = useState("");
  const [holder, setHolder] = useState("");
  const [newUpd, setNewUpd] = useState("");
  const [mName, setMName] = useState("");
  const [mSym, setMSym] = useState("");
  const [mUri, setMUri] = useState("");
  const img = useMetaImage(info?.metadata?.uri);

  useEffect(() => {
    if (!publicKey) return;
    (async () => {
      const launched = loadLaunches().map((l) => ({ mint: l.mint, label: `${l.name}`, sub: `$${l.symbol} · launched here` }));
      let held: Item[] = [];
      try {
        held = (await T.listWalletMints(connection, publicKey)).map((h) => ({ mint: h.mint, label: short(h.mint), sub: `balance ${h.amount}` }));
      } catch {}
      const seen = new Set<string>();
      setItems([...launched, ...held].filter((i) => (seen.has(i.mint) ? false : (seen.add(i.mint), true))));
    })();
  }, [publicKey, connection]);

  const load = useCallback(async (m: string) => {
    const pk = parsePk(m);
    if (!pk) return;
    setLoading(true);
    setLoadErr("");
    try {
      const i = await T.fetchTokenInfo(connection, pk, publicKey ?? undefined);
      setInfo(i);
      setMName(i.metadata?.name || "");
      setMSym(i.metadata?.symbol || "");
      setMUri(i.metadata?.uri || "");
    } catch (e: any) {
      setInfo(null);
      setLoadErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [connection, publicKey]);

  useEffect(() => { if (sel) load(sel); }, [sel, load]);
  const refresh = async () => { if (sel) await load(sel); };

  const mintPk = info ? new PublicKey(info.mint) : null;
  const sym = info?.metadata?.symbol || "tokens";
  const isMintAuth = !!me && info?.mintAuthority === me;
  const isFreezeAuth = !!me && info?.freezeAuthority === me;
  const isUpd = !!me && info?.metadata?.updateAuthority === me && info.metadata.isMutable;

  const authTag = (a: string | null | undefined, mutable = true) =>
    a == null || !mutable ? <span className="tag ok">revoked</span> : a === me ? <span className="tag warn">you</span> : <span className="tag">{short(a)}</span>;

  const needPk = (s: string, what: string) => {
    const p = parsePk(s);
    if (!p) { alert(`Enter a valid ${what} address`); return null; }
    return p;
  };

  return (
    <>
      <div className="page-head">
        <h1>Manage tokens</h1>
        <p>Supply, authorities and metadata for any token where your connected wallet holds the authority.</p>
      </div>
      <div className="two-col" style={{ gridTemplateColumns: "320px minmax(0,1fr)" }}>
        <aside className="card">
          <h3>Your tokens</h3>
          <div className="inline" style={{ marginBottom: 12 }}>
            <input className="input mono small" placeholder="Paste a mint address" value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="paste-mint" />
            <button className="btn tiny" onClick={() => parsePk(paste) ? setSel(paste.trim()) : alert("Invalid address")} data-testid="load-mint">Load</button>
          </div>
          {!publicKey && <p className="muted small">Connect a wallet to list your tokens.</p>}
          <div className="tok-list">
            {items.map((i) => (
              <button key={i.mint} className={`tok ${sel === i.mint ? "on" : ""}`} onClick={() => setSel(i.mint)}>
                <span className="av">{i.label.slice(0, 2)}</span>
                <span className="meta"><b>{i.label}</b><span>{i.sub}</span></span>
              </button>
            ))}
            {publicKey && !items.length && <p className="muted small">No tokens found yet.</p>}
          </div>
        </aside>

        <div>
          {!sel && <div className="card empty">Pick a token on the left, or paste a mint address.</div>}
          {loading && !info && <div className="card empty">Loading…</div>}
          {loadErr && <div className="card err">{loadErr}</div>}
          {info && mintPk && (
            <>
              <div className="card" data-testid="token-card">
                <div className="preview-token">
                  <div className="av">{img ? <img src={img} alt="" /> : (info.metadata?.symbol || "?").slice(0, 3)}</div>
                  <div style={{ minWidth: 0 }}>
                    <b style={{ fontSize: "1.2rem" }} data-testid="token-name">{info.metadata?.name || "Unnamed token"}</b>
                    <div className="mono muted small break">{info.mint}</div>
                  </div>
                  <a className="btn tiny ghost" style={{ marginLeft: "auto" }} href={explorerUrl("address", info.mint)} target="_blank" rel="noreferrer">Explorer ↗</a>
                </div>
                <div className="kv">
                  <div><span>Total supply</span><b data-testid="supply-value">{T.fromRaw(info.supplyRaw, info.decimals)}</b></div>
                  <div><span>Your balance</span><b data-testid="balance-value">{T.fromRaw(info.walletBalanceRaw, info.decimals)}</b></div>
                  <div><span>Decimals</span><b>{info.decimals}</b></div>
                  <div><span>Program</span><b>{info.programId.startsWith("Tokenz") ? "Token-2022" : "SPL Token"}</b></div>
                </div>
                {info.programId.startsWith("Tokenz") && <p className="note warn">Token-2022 mints are displayed read-only here.</p>}
              </div>

              <div className="card">
                <h2>Supply</h2>
                <p className="sub">Mint more requires the mint authority. Burning destroys tokens from your own wallet.</p>
                <div className="auth">
                  <div className="auth-row">
                    <div className="top"><b>Mint additional supply</b>{authTag(info.mintAuthority)}</div>
                    {isMintAuth ? (
                      <div className="inline">
                        <input className="input mono" placeholder="Amount" value={mintAmt} onChange={(e) => setMintAmt(e.target.value)} data-testid="mint-amount" />
                        <input className="input mono" placeholder="Recipient (default: you)" value={mintTo} onChange={(e) => setMintTo(e.target.value)} />
                        <button className="btn" data-testid="mint-btn" onClick={() => {
                          const to = mintTo.trim() ? needPk(mintTo, "recipient") : publicKey!;
                          if (!to) return;
                          run({
                            title: "Mint more supply",
                            actions: [`Mint ${mintAmt} ${sym} to ${to.equals(publicKey!) ? "your wallet" : short(to.toBase58())}`],
                            build: async () => ({ tx: await T.buildMintMore(connection, publicKey!, mintPk, mintAmt, info.decimals, to) }),
                            onDone: refresh,
                          });
                        }}>Mint</button>
                      </div>
                    ) : <p className="muted small">{info.mintAuthority ? "Your wallet is not the mint authority." : "Mint authority revoked — supply is fixed."}</p>}
                  </div>
                  <div className="auth-row">
                    <div className="top"><b>Burn from your wallet</b></div>
                    <div className="inline">
                      <input className="input mono" placeholder="Amount" value={burnAmt} onChange={(e) => setBurnAmt(e.target.value)} data-testid="burn-amount" />
                      <button className="btn danger" disabled={info.walletBalanceRaw === 0n} data-testid="burn-btn" onClick={() => run({
                        title: "Burn tokens",
                        actions: [`Burn ${burnAmt} ${sym} from your wallet (total supply decreases)`],
                        irreversible: `${burnAmt} ${sym} will be destroyed forever.`,
                        build: async () => ({ tx: await T.buildBurn(connection, publicKey!, mintPk, burnAmt, info.decimals) }),
                        onDone: refresh,
                      })}>Burn</button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="card">
                <h2>Authorities</h2>
                <p className="sub">Transfer hands a power to another wallet. Revoke destroys it forever.</p>
                <div className="auth">
                  <div className="auth-row" data-testid="mint-auth-row">
                    <div className="top"><b>Mint authority</b>{authTag(info.mintAuthority)}</div>
                    <div className="addr">{info.mintAuthority || "None — nobody can mint new tokens."}</div>
                    {isMintAuth && (
                      <div className="inline">
                        <input className="input mono" placeholder="New authority address" value={newMintAuth} onChange={(e) => setNewMintAuth(e.target.value)} />
                        <button className="btn" onClick={() => {
                          const to = needPk(newMintAuth, "authority"); if (!to) return;
                          run({ title: "Transfer mint authority", actions: [`Give the mint authority to ${to.toBase58()}`], irreversible: "Only the new authority could give it back to you.", build: async () => ({ tx: await T.buildSetMintAuthority(connection, publicKey!, mintPk, to) }), onDone: refresh });
                        }}>Transfer</button>
                        <button className="btn danger" data-testid="revoke-mint-btn" onClick={() => run({ title: "Revoke mint authority", actions: ["Set the mint authority to none"], irreversible: "Supply becomes fixed forever. Nobody will ever be able to mint this token again.", build: async () => ({ tx: await T.buildSetMintAuthority(connection, publicKey!, mintPk, null) }), onDone: refresh })}>Revoke</button>
                      </div>
                    )}
                  </div>
                  <div className="auth-row" data-testid="freeze-auth-row">
                    <div className="top"><b>Freeze authority</b>{authTag(info.freezeAuthority)}</div>
                    <div className="addr">{info.freezeAuthority || "None — no account can ever be frozen."}</div>
                    {isFreezeAuth && (
                      <>
                        <div className="inline" style={{ marginBottom: 8 }}>
                          <input className="input mono" placeholder="New authority address" value={newFreezeAuth} onChange={(e) => setNewFreezeAuth(e.target.value)} />
                          <button className="btn" onClick={() => {
                            const to = needPk(newFreezeAuth, "authority"); if (!to) return;
                            run({ title: "Transfer freeze authority", actions: [`Give the freeze authority to ${to.toBase58()}`], irreversible: "Only the new authority could give it back to you.", build: async () => ({ tx: await T.buildSetFreezeAuthority(connection, publicKey!, mintPk, to) }), onDone: refresh });
                          }}>Transfer</button>
                          <button className="btn danger" data-testid="revoke-freeze-btn" onClick={() => run({ title: "Revoke freeze authority", actions: ["Set the freeze authority to none"], irreversible: "Nobody will ever be able to freeze (or thaw) any holder of this token.", build: async () => ({ tx: await T.buildSetFreezeAuthority(connection, publicKey!, mintPk, null) }), onDone: refresh })}>Revoke</button>
                        </div>
                        <div className="inline">
                          <input className="input mono" placeholder="Holder wallet to freeze / thaw" value={holder} onChange={(e) => setHolder(e.target.value)} />
                          <button className="btn" onClick={() => { const h = needPk(holder, "holder"); if (!h) return; run({ title: "Freeze holder", actions: [`Freeze ${short(h.toBase58())}'s ${sym} account (can't transfer until thawed)`], build: async () => ({ tx: await T.buildFreezeHolder(connection, publicKey!, mintPk, h, false) }) }); }}>Freeze</button>
                          <button className="btn" onClick={() => { const h = needPk(holder, "holder"); if (!h) return; run({ title: "Thaw holder", actions: [`Thaw ${short(h.toBase58())}'s ${sym} account`], build: async () => ({ tx: await T.buildFreezeHolder(connection, publicKey!, mintPk, h, true) }) }); }}>Thaw</button>
                        </div>
                      </>
                    )}
                  </div>
                  <div className="auth-row" data-testid="update-auth-row">
                    <div className="top"><b>Metadata update authority</b>{info.metadata ? authTag(info.metadata.updateAuthority, info.metadata.isMutable) : <span className="tag bad">no metadata</span>}</div>
                    <div className="addr">{info.metadata ? (info.metadata.isMutable ? info.metadata.updateAuthority : "Immutable — name, symbol and URI are frozen forever.") : "This token has no Metaplex metadata."}</div>
                    {isUpd && (
                      <>
                        <div className="row3">
                          <div className="field"><label>Name</label><input className="input" value={mName} onChange={(e) => setMName(e.target.value)} maxLength={32} /></div>
                          <div className="field"><label>Symbol</label><input className="input mono" value={mSym} onChange={(e) => setMSym(e.target.value.toUpperCase())} maxLength={10} /></div>
                          <div className="field"><label>URI</label><input className="input mono" value={mUri} onChange={(e) => setMUri(e.target.value)} maxLength={200} /></div>
                        </div>
                        <div className="inline" style={{ marginBottom: 8 }}>
                          <button className="btn" onClick={() => run({ title: "Update metadata", actions: [`Set name "${mName}", symbol "${mSym}"`, `Set URI ${mUri || "(empty)"}`], build: async () => ({ tx: await T.buildUpdateMetadata(connection, publicKey!, mintPk, { name: mName, symbol: mSym, uri: mUri }) }), onDone: refresh })}>Save metadata</button>
                          <button className="btn danger" data-testid="immutable-btn" onClick={() => run({ title: "Make metadata immutable", actions: ["Set is_mutable = false on the metadata account"], irreversible: "Name, symbol, logo and URI can never be changed again — by anyone.", build: async () => ({ tx: await T.buildUpdateMetadata(connection, publicKey!, mintPk, { makeImmutable: true }) }), onDone: refresh })}>Make immutable</button>
                        </div>
                        <div className="inline">
                          <input className="input mono" placeholder="New update authority address" value={newUpd} onChange={(e) => setNewUpd(e.target.value)} />
                          <button className="btn" onClick={() => { const to = needPk(newUpd, "authority"); if (!to) return; run({ title: "Transfer update authority", actions: [`Give the metadata update authority to ${to.toBase58()}`], irreversible: "Only the new authority could give it back to you.", build: async () => ({ tx: await T.buildUpdateMetadata(connection, publicKey!, mintPk, { newUpdateAuthority: to }) }), onDone: refresh }); }}>Transfer</button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export default function Page() {
  return <Suspense><Manage /></Suspense>;
}
