"use client";

import { useRef, useState } from "react";
import { closeSimulation, farm, formatSol, openSimulation, preflight, type Balances } from "@/lib/farm";

const preview = preflight(farm.seedCount);

export default function FarmPage() {
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const settled = balances && balances.lpPercent === 0;
  const receipt = balances && [
    ["Principal", balances.principal],
    ["Créateur", balances.creator],
    ...balances.secondary.map((amount, i) => [`Secondaire ${i + 1}`, amount] as const),
  ] as const;

  function start() {
    if (createdAt === null) return;
    try {
      setBalances(openSimulation(createdAt, Date.now()));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Simulation indisponible.");
    }
  }

  return (
    <article lang="fr">
      <header className="page-head">
        <h1>Ferme · dry-run</h1>
        <p>Simulation locale en SOL fictifs. Le modèle suit les fonds propres, hors frais et hors apports externes.</p>
      </header>
      <section className="card">
        <h2>Source fictive</h2>
        <p aria-live="polite">{createdAt === null ? "Chargez le mint de test pour ouvrir la simulation." :
          `Atelier (ATL) · créé à ${new Date(createdAt).toLocaleTimeString("fr-FR")} · part du développeur simulée : 12 %`}</p>
        <div className="inline">
          <button className="btn ghost" disabled={!!balances && !settled} onClick={() => {
            setCreatedAt(Date.now());
            setBalances(null);
            setError("");
          }}>Charger le mint de test</button>
          <button className="btn primary" disabled={createdAt === null || !!balances} onClick={start}>Simuler le dépôt</button>
          <button className="btn ghost" disabled={!balances || !!settled} onClick={() => dialog.current?.showModal()}>
            Revoir la clôture
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </section>
      {balances && receipt && <section className="card" aria-live="polite">
        <h2>{settled ? "Reçu de clôture simulée" : "Soldes simulés après dépôt"}</h2>
        <ul className="sum">
          {receipt.map(([name, value]) => <li key={name}><span>{name}</span><b>{formatSol(value)}</b></li>)}
          <li><span>Réserve SOL du pool</span><b>{formatSol(balances.pool)}</b></li>
          <li><span>Position LP restante</span><b>{balances.lpPercent} %</b></li>
        </ul>
      </section>}
      <footer className="card">
        <h2>Prévol</h2>
        <ul className="sum">
          <li><span>Dépôt initial · 2 % des tokens</span><b>{formatSol(farm.deposit)}</b></li>
          <li><span>Capitalisation initiale théorique</span><b>{formatSol(preview.valuation)}</b></li>
          <li><span>Valeur des deux réserves / capitalisation</span><b>{preview.tvlRatio} %</b></li>
          <li><span>Concentration avec 8 bénéficiaires indépendants à 0,5 %</span><b>{preview.concentration} %</b></li>
          <li><span>Fonds prévus, plafond de remplissage inclus</span><b>{formatSol(preview.committed)} / {formatSol(farm.budget)}</b></li>
          <li><span>Réserve de frais incluse par secondaire</span><b>{formatSol(farm.feeReserve)}</b></li>
        </ul>
      </footer>
      <dialog className="modal" ref={dialog} aria-labelledby="farm-close" style={{ color: "var(--ink)" }}>
        <h2 id="farm-close">Clôturer la simulation ?</h2>
        {balances && <p>Solde final attendu sur le principal · {formatSol(closeSimulation(balances).principal)}.
          {" "}Le créateur conserve {formatSol(farm.creatorReserve)}.</p>}
        <form method="dialog" className="modal-actions">
          <button className="btn ghost" autoFocus>Annuler</button>
          <button className="btn primary" onClick={() => balances && setBalances(closeSimulation(balances))}>Confirmer</button>
        </form>
      </dialog>
    </article>
  );
}
