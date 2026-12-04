"use client";
/**
 * Every on-chain action goes through this dialog:
 * 1) build the tx, 2) simulate it and show the exact SOL that will leave the wallet,
 * 3) show what the tx does (+ an explicit warning for irreversible actions),
 * 4) only then ask the wallet to sign. Nothing is ever signed silently.
 *
 * Multi-step flows (launch + pool [+ burn LP]) are reviewed once, then each
 * transaction is signed in sequence with visible progress. If a later step
 * fails, earlier confirmed transactions stay on-chain and a recovery link is shown.
 */
import { createContext, ReactNode, useCallback, useContext, useState } from "react";
import { Keypair, Transaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { CostEstimate, estimateCost, sol } from "@/lib/tx";
import { explorerUrl, NETWORK_LABEL, NETWORK, IS_MAINNET } from "@/lib/config";

export type TxRequest = {
  title: string;
  actions: string[];
  irreversible?: string;
  costNote?: string;
  build: () => Promise<{ tx: Transaction; signers?: Keypair[] }>;
  onDone?: (sig: string) => void | Promise<void>;
};

export type CostLine = { label: string; lamports: number; estimated?: boolean };

export type FlowStep = {
  id: string;
  label: string;
  build: () => Promise<{ tx: Transaction; signers?: Keypair[] }>;
};

export type FlowRequest = {
  title: string;
  actions: string[];
  irreversible?: string;
  costNote?: string;
  costLines: CostLine[];
  totalLamports: number;
  steps: FlowStep[];
  onStepDone?: (id: string, sig: string) => void | Promise<void>;
  onDone?: (sigs: string[]) => void | Promise<void>;
  onPartialFail?: (done: { id: string; sig: string }[], failedId: string, err: string) => void;
  /** Set or updated after the first step (e.g. once the mint address is known). */
  recovery?: { href: string; label: string };
};

type Phase = "building" | "review" | "signing" | "sending" | "done" | "error" | "partial";
type FlowProg = { i: number; n: number; label: string };
type State = {
  kind: "single" | "flow";
  req: TxRequest | FlowRequest;
  phase: Phase;
  tx?: Transaction;
  signers?: Keypair[];
  est?: CostEstimate;
  sig?: string;
  sigs?: string[];
  err?: string;
  flow?: FlowProg;
  doneSteps?: { id: string; sig: string }[];
};

type CtxVal = { run: (r: TxRequest) => void; runFlow: (r: FlowRequest) => void };
const Ctx = createContext<CtxVal>({ run: () => {}, runFlow: () => {} });
export const useTx = () => useContext(Ctx);

export function TxProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const modal = useWalletModal();
  const [st, setSt] = useState<State | null>(null);
  const [ack, setAck] = useState(false);

  const needWallet = () => {
    if (!wallet.publicKey || !wallet.signTransaction) {
      modal.setVisible(true);
      return false;
    }
    return true;
  };

  const run = useCallback(
    async (req: TxRequest) => {
      if (!needWallet()) return;
      setAck(false);
      setSt({ kind: "single", req, phase: "building" });
      try {
        const { tx, signers } = await req.build();
        const est = await estimateCost(connection, wallet.publicKey!, tx);
        setSt({ kind: "single", req, phase: "review", tx, signers, est });
      } catch (e: any) {
        setSt({ kind: "single", req, phase: "error", err: e?.message || String(e) });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wallet.publicKey, wallet.signTransaction, connection, modal],
  );

  const runFlow = useCallback(
    (req: FlowRequest) => {
      if (!needWallet()) return;
      setAck(false);
      setSt({ kind: "flow", req, phase: "review" });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wallet.publicKey, wallet.signTransaction, modal],
  );

  const prepareAndSign = async (tx: Transaction, signers: Keypair[] = []) => {
    const bh = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = bh.blockhash;
    tx.lastValidBlockHeight = bh.lastValidBlockHeight;
    if (signers.length) tx.partialSign(...signers);
    const signed = await wallet.signTransaction!(tx);
    return { signed, bh };
  };
  const sendSigned = async (signed: Transaction, bh: { blockhash: string; lastValidBlockHeight: number }) => {
    const sig = await connection.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
    const res = await connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
    if (res.value.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(res.value.err)}`);
    return sig;
  };

  const confirmSingle = async () => {
    if (!st?.tx || !wallet.signTransaction) return;
    const { tx, signers = [], req } = st;
    try {
      setSt({ ...st, phase: "signing" });
      const { signed, bh } = await prepareAndSign(tx, signers);
      setSt({ ...st, phase: "sending" });
      const sig = await sendSigned(signed, bh);
      setSt({ ...st, phase: "done", sig });
      await (req as TxRequest).onDone?.(sig);
    } catch (e: any) {
      setSt({ ...st, phase: "error", err: e?.message || String(e) });
    }
  };

  const confirmFlow = async () => {
    if (!st || st.kind !== "flow" || !wallet.signTransaction || !wallet.publicKey) return;
    const req = st.req as FlowRequest;
    const done: { id: string; sig: string }[] = [];
    try {
      for (let i = 0; i < req.steps.length; i++) {
        const step = req.steps[i];
        const flow = { i, n: req.steps.length, label: step.label };
        setSt({ kind: "flow", req, phase: "building", flow, doneSteps: done });
        const { tx, signers = [] } = await step.build();
        const est = await estimateCost(connection, wallet.publicKey, tx);
        if (est.error) {
          const logs = est.logs?.slice(-8).join("\n");
          throw new Error(`Simulation failed for "${step.label}": ${est.error}${logs ? `\n${logs}` : ""}`);
        }
        setSt({ kind: "flow", req, phase: "signing", flow, doneSteps: done, est });
        const { signed, bh } = await prepareAndSign(tx, signers);
        setSt({ kind: "flow", req, phase: "sending", flow, doneSteps: done, est });
        const sig = await sendSigned(signed, bh);
        done.push({ id: step.id, sig });
        await req.onStepDone?.(step.id, sig);
      }
      const sigs = done.map((d) => d.sig);
      setSt({ kind: "flow", req, phase: "done", sig: sigs[sigs.length - 1], sigs, doneSteps: done });
      await req.onDone?.(sigs);
    } catch (e: any) {
      const err = e?.message || String(e);
      req.onPartialFail?.(done, req.steps[done.length]?.id || "unknown", err);
      setSt({
        kind: "flow",
        req,
        phase: done.length ? "partial" : "error",
        err,
        doneSteps: done,
        sig: done[0]?.sig,
        sigs: done.map((d) => d.sig),
      });
    }
  };

  const close = () => setSt(null);
  const est = st?.est;
  const blocked = !!st && !!(st.req as TxRequest).irreversible && !ack;
  const isFlow = st?.kind === "flow";
  const flowReq = isFlow ? (st.req as FlowRequest) : null;

  return (
    <Ctx.Provider value={{ run, runFlow }}>
      {children}
      {st && (
        <div className="modal-back" role="dialog" aria-modal="true" data-testid="tx-dialog">
          <div className="modal">
            <div className="modal-head">
              <h3>{st.req.title}</h3>
              <span className={`net-pill ${IS_MAINNET ? "main" : ""}`}>{NETWORK_LABEL[NETWORK]}</span>
            </div>

            {st.phase === "building" && !st.flow && <p className="muted">Preparing and simulating the transaction…</p>}
            {st.phase === "building" && st.flow && (
              <p className="muted" data-testid="tx-step">
                Step {st.flow.i + 1} of {st.flow.n}: preparing {st.flow.label}…
              </p>
            )}

            {(st.phase === "review" || st.phase === "signing" || st.phase === "sending") && (
              <>
                {st.flow && st.phase !== "review" && (
                  <p className="muted" data-testid="tx-step">
                    Step {st.flow.i + 1} of {st.flow.n}: {st.phase === "signing" ? "sign" : "confirming"} {st.flow.label}…
                  </p>
                )}
                {st.phase === "review" && (
                  <>
                    <p className="label">This {isFlow ? "flow" : "transaction"} will</p>
                    <ul className="actions">
                      {st.req.actions.map((a) => (
                        <li key={a}>{a}</li>
                      ))}
                    </ul>
                    {isFlow && flowReq && (
                      <ol className="flow-steps" data-testid="flow-steps">
                        {flowReq.steps.map((s, i) => (
                          <li key={s.id}>
                            <span className="n">{String(i + 1).padStart(2, "0")}</span>
                            {s.label}
                            <span className="muted small"> · one signature</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </>
                )}
                {st.phase === "review" && isFlow && flowReq && (
                  <div className="cost">
                    {flowReq.costLines.map((l) => (
                      <div className="cost-row" key={l.label}>
                        <span>
                          {l.label}
                          {l.estimated ? " (est.)" : ""}
                        </span>
                        <span>{sol(l.lamports, 9)} SOL</span>
                      </div>
                    ))}
                    <div className="cost-row big">
                      <span>Total leaving your wallet</span>
                      <b data-testid="cost-total">{sol(flowReq.totalLamports, 9)} SOL</b>
                    </div>
                    {flowReq.costNote && <p className="hint">{flowReq.costNote}</p>}
                    <p className="hint">Token creation is simulated exactly. Pool rent uses the last measured figure; the deposit and the 0.15 SOL Raydium fee are exact. No service fee.</p>
                  </div>
                )}
                {st.phase === "review" && !isFlow && est && (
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
                {st.phase === "review" && st.req.irreversible && (
                  <div className="danger">
                    <b>Irreversible</b>
                    <p>{st.req.irreversible}</p>
                    <label className="check">
                      <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="ack" />
                      I understand this cannot be undone
                    </label>
                  </div>
                )}
                {(st.phase === "review" || st.phase === "signing" || st.phase === "sending") && (
                  <div className="modal-actions">
                    <button className="btn ghost" onClick={close} disabled={st.phase !== "review"}>
                      Cancel
                    </button>
                    {st.phase === "review" && (
                      <button
                        className="btn primary"
                        onClick={isFlow ? confirmFlow : confirmSingle}
                        disabled={blocked || (!isFlow && !!est?.error)}
                        data-testid="tx-confirm"
                      >
                        {isFlow && flowReq && flowReq.steps.length > 1 ? `Sign ${flowReq.steps.length} transactions` : "Sign in wallet"}
                      </button>
                    )}
                    {st.phase === "signing" && <button className="btn primary" disabled>Waiting for wallet…</button>}
                    {st.phase === "sending" && <button className="btn primary" disabled>Confirming…</button>}
                  </div>
                )}
              </>
            )}

            {st.phase === "done" && (st.sig || st.sigs?.length) && (
              <>
                <p className="ok" data-testid="tx-done">Confirmed on-chain ✓</p>
                {(st.sigs && st.sigs.length > 1 ? st.sigs : st.sig ? [st.sig] : []).map((s, i) => (
                  <p className="mono small break" key={s} data-testid={i === 0 ? undefined : undefined}>
                    {isFlow && flowReq?.steps[i] ? `${flowReq.steps[i].label}: ` : ""}
                    {s}
                  </p>
                ))}
                <div className="modal-actions">
                  <a className="btn ghost" href={explorerUrl("tx", (st.sigs && st.sigs[st.sigs.length - 1]) || st.sig!)} target="_blank" rel="noreferrer">
                    View on explorer ↗
                  </a>
                  <button className="btn primary" onClick={close} data-testid="tx-close">
                    Close
                  </button>
                </div>
              </>
            )}

            {(st.phase === "error" || st.phase === "partial") && (
              <>
                {st.phase === "partial" && (
                  <p className="ok" data-testid="tx-partial">
                    {st.doneSteps?.length ? `${st.doneSteps.length} step(s) confirmed.` : ""} The next step did not go through.
                  </p>
                )}
                <p className="err break" data-testid="tx-error">{st.err}</p>
                {st.phase === "partial" && flowReq?.recovery && (
                  <a className="btn primary block" href={flowReq.recovery.href} data-testid="resume-pool" onClick={close}>
                    {flowReq.recovery.label}
                  </a>
                )}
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
