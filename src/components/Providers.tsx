"use client";
import { useMemo, ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter, SolflareWalletAdapter, UnsafeBurnerWalletAdapter } from "@solana/wallet-adapter-wallets";
import { RPC_URL, ENABLE_BURNER } from "@/lib/config";
import { TxProvider } from "./TxRunner";
import "@solana/wallet-adapter-react-ui/styles.css";

export default function Providers({ children }: { children: ReactNode }) {
  // Backpack and other Wallet-Standard wallets are detected automatically.
  const wallets = useMemo(() => {
    const w: any[] = [new PhantomWalletAdapter(), new SolflareWalletAdapter()];
    if (ENABLE_BURNER) w.push(new UnsafeBurnerWalletAdapter());
    return w;
  }, []);
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <TxProvider>{children}</TxProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
