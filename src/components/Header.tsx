"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { NETWORK, NETWORK_LABEL, IS_MAINNET, ENABLE_BURNER } from "@/lib/config";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";

const WalletMultiButton = dynamic(() => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton), { ssr: false });

const NAV = [
  ["/", "Home"],
  ["/launch", "Launch"],
  ["/farm", "Ferme"],
  ["/manage", "Manage"],
  ["/liquidity", "Liquidity"],
  ["/portfolio", "Portfolio"],
];

export default function Header() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [bal, setBal] = useState<number | null>(null);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!publicKey) return setBal(null);
    let alive = true;
    const load = () => connection.getBalance(publicKey).then((b) => alive && setBal(b / LAMPORTS_PER_SOL)).catch(() => {});
    load();
    const id = connection.onAccountChange(publicKey, (a) => setBal(a.lamports / LAMPORTS_PER_SOL));
    return () => {
      alive = false;
      connection.removeAccountChangeListener(id);
    };
  }, [publicKey, connection]);

  const airdrop = async () => {
    if (!publicKey) return;
    try {
      const s = await connection.requestAirdrop(publicKey, 5 * LAMPORTS_PER_SOL);
      await connection.confirmTransaction(s, "confirmed");
    } catch (e: any) {
      alert("Airdrop failed: " + (e?.message || e) + "\nUse https://faucet.solana.com for devnet SOL.");
    }
  };

  return (
    <header className="hdr">
      <div className="wrap hdr-row">
        <Link href="/" className="brand" aria-label="Thirt13n home">
          <span className="brand-mark">13</span>
          <span className="brand-word">
            THIRT<em>13</em>N
          </span>
        </Link>
        <nav className={`nav ${open ? "open" : ""}`}>
          {NAV.map(([h, l]) => (
            <Link key={h} href={h} className={path === h || (h !== "/" && path.startsWith(h)) ? "on" : ""}>
              {l}
            </Link>
          ))}
        </nav>
        <div className="hdr-right">
          <span className={`net-pill ${IS_MAINNET ? "main" : ""}`} title={`Network: ${NETWORK}`} data-testid="net-pill">
            <i />
            {NETWORK_LABEL[NETWORK]}
          </span>
          {bal !== null && <span className="bal mono">{bal.toFixed(3)} SOL</span>}
          {publicKey && (NETWORK === "localnet" || (ENABLE_BURNER && NETWORK === "devnet")) && (
            <button className="btn tiny ghost" onClick={airdrop} data-testid="airdrop">
              +5 SOL
            </button>
          )}
          <WalletMultiButton />
          <button className="burger" aria-label="Menu" onClick={() => setOpen(!open)}>
            <span />
            <span />
            <span />
          </button>
        </div>
      </div>
    </header>
  );
}
