import type { Metadata, Viewport } from "next";
import { Oxanium, IBM_Plex_Mono } from "next/font/google";
import Providers from "@/components/Providers";
import Header from "@/components/Header";
import "./globals.css";

const display = Oxanium({ subsets: ["latin"], variable: "--f-display", weight: ["400", "500", "600", "700"] });
const mono = IBM_Plex_Mono({ subsets: ["latin"], variable: "--f-mono", weight: ["400", "500", "600", "700"] });

export const metadata: Metadata = {
  title: "THIRT13N — personal Solana token workshop",
  description: "Mint SPL tokens, manage authorities and run your own liquidity. You sign every transaction. No service fee.",
};
export const viewport: Viewport = { themeColor: "#07060e", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${mono.variable}`}>
      <body>
        <Providers>
          <div className="grid-bg" aria-hidden />
          <Header />
          <main className="wrap main">{children}</main>
          <footer className="ftr wrap">
            <span>THIRT13N · personal tool · no service fee · open source</span>
            <span className="muted">Programs: SPL Token · Metaplex Token Metadata · Raydium CPMM</span>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
