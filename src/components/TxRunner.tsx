"use client";
/**
 * Every on-chain action goes through this dialog:
 * 1) build the tx, 2) simulate it and show the exact SOL that will leave the wallet,
 * 3) show what the tx does (+ an explicit warning for irreversible actions),
 * 4) only then ask the wallet to sign. Nothing is ever signed silently.
 */
import { createContext, ReactNode, useCallback, useContext, useState } from "react";
import { Keypair, Transaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { CostEstimate, estimateCost, sol } from "@/lib/tx";
import { explorerUrl, NETWORK_LABEL, NETWORK, IS_MAINNET } from "@/lib/config";

export type TxRequest = {
  title: string;
  /** Human-readable list of what the transaction does. */
  actions: string[];
  /** Shown in red with a mandatory confirmation checkbox. */
  irreversible?: string;
  /** Explain non-fee SOL in the debit (e.g. "includes 2 SOL deposited in the pool"). */
  costNote?: string;
  build: () => Promise<{ tx: Transaction; signers?: Keypair[] }>;
  onDone?: (sig: string) => void | Promise<void>;
};

type Phase = "building" | "review" | "signing" | "sending" | "done" | "error";
type State = { req: TxRequest; phase: Phase; tx?: Transaction; signers?: Keypair[]; est?: CostEstimate; sig?: string; err?: string };

const Ctx = createContext<{ run: (r: TxRequest) => void }>({ run: () => {} });
export const useTx = () => useContext(Ctx);

export function TxProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const modal = useWalletModal();
  const [st, setSt] = useState<State | null>(null);
  const [ack, setAck] = useState(false);

  const run = useCallback(
    async (req: TxRequest) => {
      if (!wallet.publicKey || !wallet.signTransaction) {
        modal.setVisible(true);
        return;
      }
      setAck(false);
      setSt({ req, phase: "building" });
      try {
        const { tx, signers } = await req.build();
        const est = await estimateCost(connection, wallet.publicKey, tx);
        setSt({ req, phase: "review", tx, signers, est });
      } catch (e: any) {
        setSt({ req, phase: "error", err: e?.message || String(e) });
      }
    },
    [wallet.publicKey, wallet.signTransaction, connection, modal],
  );

  const confirm = async () => {
    if (!st?.tx || !wallet.signTransaction) return;
    const { tx, signers = [], req } = st;
    try {
      // Refresh blockhash right before signing.
      const bh = await connection.getLatestBlockhash("confirmed");
      tx.recentBlockhash = bh.blockhash;
      tx.lastValidBlockHeight = bh.lastValidBlockHeight;
      if (signers.length) tx.partialSign(...signers);
      setSt({ ...st, phase: "signing" });
      const signed = await wallet.signTransaction(tx);
      setSt({ ...st, phase: "sending" });
      const sig = await connection.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
      const res = await connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
      if (res.value.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(res.value.err)}`);
      setSt({ ...st, phase: "done", sig });
      await req.onDone?.(sig);
    } catch (e: any) {
      setSt({ ...st, phase: "error", err: e?.message || String(e) });
    }
  };

  const close = () => setSt(null);
  const est = st?.est;
  const blocked = !!st?.req.irreversible && !ack;

  return (
    <Ctx.Provider value={{ run }}>
      {children}
      {st && (
        <div className="modal-back" role="dialog" aria-modal="true" data-testid="tx-dialog">
          <div className="modal">
            <div className="modal-head">
              <h3>{st.req.title}</h3>
              <span className={`net-pill ${IS_MAINNET ? "main" : ""}`}>{NETWORK_LABEL[NETWORK]}</span>
            </div>
            {st.phase === "building" && <p className="muted">Preparing and simulating the transaction…</p>}
            {(st.phase === "review" || st.phase === "signing" || st.phase === "sending") && (
              <>
                <p className="label">This transaction will</p>
                <ul className="actions">
                  {st.req.actions.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
                {est && (
                  <div className="cost">
                    {est.error ? (
                      <p className="err">Simulation failed: {est.error}. Signing would most likely fail.</p>
                    ) : (
                      <>
                        <div className="cost-row big">
                          <span>{est.totalDebit >= 0 ? "Total leaving your wallet" : "Net SOL you receive"}</span>
                          <b data-testid="cost-total">{sol(Math.abs(est.totalDebit), 9)} SOL</b>
                        </div>
                        <div className="cost-row">
                          <span>Network fee</span>
                          <span>{sol(est.networkFee, 9)} SOL</span>
                        </div>
                        {est.totalDebit - est.networkFee > 0 && (
                          <div className="cost-row">
                            <span>Rent, protocol fees & deposits</span>
                            <span>{sol(est.totalDebit - est.networkFee, 9)} SOL</span>
                          </div>
                        )}
                        {st.req.costNote && <p className="hint">{st.req.costNote}</p>}
                        <p className="hint">Measured by simulating this exact transaction. No service fee.</p>
                      </>
                    )}
                  </div>
                )}
                {st.req.irreversible && (
                  <div className="danger">
                    <b>Irreversible</b>
                    <p>{st.req.irreversible}</p>
                    <label className="check">
                      <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="ack" />
                      I understand this cannot be undone
                    </label>
                  </div>
                )}
                <div className="modal-actions">
                  <button className="btn ghost" onClick={close} disabled={st.phase !== "review"}>
                    Cancel
                  </button>
                  <button className="btn primary" onClick={confirm} disabled={st.phase !== "review" || blocked || !!est?.error} data-testid="tx-confirm">
                    {st.phase === "review" ? "Sign in wallet" : st.phase === "signing" ? "Waiting for wallet…" : "Confirming…"}
                  </button>
                </div>
              </>
            )}
            {st.phase === "done" && st.sig && (
              <>
                <p className="ok" data-testid="tx-done">Confirmed on-chain ✓</p>
                <p className="mono small break">{st.sig}</p>
                <div className="modal-actions">
                  <a className="btn ghost" href={explorerUrl("tx", st.sig)} target="_blank" rel="noreferrer">
                    View on explorer ↗
                  </a>
                  <button className="btn primary" onClick={close} data-testid="tx-close">
                    Close
                  </button>
                </div>
              </>
            )}
            {st.phase === "error" && (
              <>
                <p className="err break" data-testid="tx-error">{st.err}</p>
                <div className="modal-actions">
                  <button className="btn primary" onClick={close}>
                    Close
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}
