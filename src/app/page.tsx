import Link from "next/link";
import LiveStats from "@/components/LiveStats";

const FEATURES = [
  ["Mint in one signature", "Mint account, full supply to your wallet, Metaplex metadata and optional revokes — packed into a single transaction you approve once."],
  ["Authorities, your call", "Keep, transfer or burn the mint, freeze and metadata authorities. At launch or months later, from the Manage page."],
  ["Supply controls", "Mint extra supply while you hold the mint authority, burn tokens from your wallet, freeze or thaw a holder account."],
  ["Real liquidity", "Open a token/SOL pool on Raydium CPMM. Add or remove liquidity, burn LP to lock it, or sell your whole bag to SOL in one click."],
  ["Exact costs up front", "Every transaction is simulated first: you see the precise SOL that will leave your wallet before your wallet even opens."],
  ["No middleman", "No deposit address, no service fee, no custody. Your wallet signs, the chain executes, nothing in between."],
];

export default function Home() {
  return (
    <>
      <section className="hero">
        <div>
          <span className="kicker">
            <i /> Personal token workshop
          </span>
          <h1>
            Forge it. <span className="hl">Own it.</span>
            <br />
            <span className="ol">Sign it yourself.</span>
          </h1>
          <p>Launch an SPL token with real on-chain metadata, open a Raydium pool in the same flow, and keep every authority in your wallet — at network cost, no service fee.</p>
          <div className="hero-cta">
            <Link href="/launch" className="btn primary lg">
              Launch a token →
            </Link>
            <Link href="/portfolio" className="btn ghost lg">
              Open portfolio
            </Link>
          </div>
        </div>
        <LiveStats />
      </section>

      <section className="section">
        <h2>Everything a launch needs, nothing it doesn&apos;t.</h2>
        <p className="lead">Built directly on audited Solana programs. The app only assembles instructions — the programs do the work.</p>
        <div className="feat">
          {FEATURES.map(([t, d], i) => (
            <div className="card" key={t}>
              <span className="num">0{i + 1}</span>
              <h3>{t}</h3>
              <p>{d}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="how">
        <h2>From idea to pool in four moves</h2>
        <p className="lead">Each step is a separate, visible transaction. Stop wherever you want.</p>
        <div className="steps">
          {[
            ["Connect", "Phantom, Solflare, Backpack or any Wallet-Standard wallet."],
            ["Describe", "Name, ticker, decimals, supply, logo, socials. Metadata goes to IPFS."],
            ["Mint", "Review the exact cost, sign once. Supply lands in your wallet."],
            ["Pool", "Open a Raydium pool in the same launch flow, or later from Liquidity / Portfolio."],
          ].map(([t, d], i) => (
            <div key={t}>
              <span className="n">{String(i + 1).padStart(2, "0")}</span>
              <b>{t}</b>
              <p>{d}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="costs">
        <h2>What it really costs on mainnet</h2>
        <p className="lead">Measured on-chain with the same programs as mainnet. Base fee 0.000005 SOL per signature; add a priority fee when the network is busy.</p>
        <div className="table-wrap">
          <table className="costs">
            <thead>
              <tr>
                <th>Action</th>
                <th>Cost</th>
                <th>What you pay for</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Create token (+metadata, +revokes)</td><td className="n">≈ 0.0186 SOL</td><td>Mint rent 0.00146 · your token account 0.00204 · metadata account rent 0.0051 + Metaplex protocol fee 0.01 · tx fee</td></tr>
              <tr><td>Create pool (Raydium CPMM)</td><td className="n">≈ 0.192 SOL</td><td>0.15 SOL Raydium create-pool fee + ≈0.042 SOL account rent (+ the SOL you deposit)</td></tr>
              <tr><td>Revoke / transfer an authority</td><td className="n">0.000005 SOL</td><td>Network fee only</td></tr>
              <tr><td>Mint more · burn · freeze · update metadata</td><td className="n">0.000005 SOL</td><td>Network fee (+0.00204 if the recipient has no token account yet)</td></tr>
              <tr><td>Add / remove liquidity · burn LP · swap / sell all</td><td className="n">0.000005 SOL</td><td>Network fee (+ the 0.25%–4% pool swap fee on swaps)</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <div className="cta">
        <div>
          <h2>Ready when your meme is.</h2>
          <p>Start on devnet, switch to mainnet with one environment variable.</p>
        </div>
        <Link href="/launch" className="btn primary lg">
          Open the forge →
        </Link>
      </div>
    </>
  );
}
