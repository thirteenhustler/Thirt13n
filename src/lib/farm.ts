const SOL = 1_000_000_000;

export const farm = Object.freeze({
  deposit: 950_000_000,
  poolPercent: 2,
  secondaryCount: 5,
  secondaryBalance: 30_000_000,
  feeReserve: 8_000_000,
  seedCount: 8,
  seedPercent: 0.5,
  fillLimit: 50_000_000,
  budget: 1_250_000_000,
  creatorReserve: 10_000_000,
});

export const formatSol = (lamports: number) =>
  (lamports / SOL).toLocaleString("fr-FR", { maximumFractionDigits: 9 }) + " SOL";

export function preflight(independentSeeds: number, extraCosts = 0) {
  if (!Number.isInteger(independentSeeds) || independentSeeds < 0 || independentSeeds > farm.seedCount ||
      !Number.isSafeInteger(extraCosts) || extraCosts < 0) throw new Error("Hypothèses invalides.");
  const concentration = 100 - farm.poolPercent - independentSeeds * farm.seedPercent;
  const committed = farm.deposit + farm.secondaryCount * farm.secondaryBalance + farm.fillLimit + extraCosts;
  return {
    concentration,
    committed,
    valuation: farm.deposit * 100 / farm.poolPercent,
    tvlRatio: 2 * farm.poolPercent,
    allowed: concentration <= 95 && committed <= farm.budget && farm.secondaryBalance >= farm.feeReserve,
  };
}

export type Balances = {
  principal: number;
  creator: number;
  secondary: number[];
  pool: number;
  lpPercent: number;
};

export function openSimulation(createdAt: number, now: number): Balances {
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(now) || createdAt > now ||
      now - createdAt > 30 * 60_000) throw new Error("La source doit dater de 30 minutes ou moins.");
  if (!preflight(farm.seedCount).allowed) throw new Error("Le prévol bloque la simulation.");
  const secondary = Array<number>(farm.secondaryCount).fill(farm.secondaryBalance);
  return {
    principal: farm.budget - farm.deposit - secondary.reduce((sum, amount) => sum + amount, 0),
    creator: 0,
    secondary,
    pool: farm.deposit,
    lpPercent: 100,
  };
}

export function closeSimulation(state: Balances): Balances {
  const returned = state.pool + state.creator + state.secondary.reduce((sum, amount) => sum + amount, 0);
  return {
    principal: state.principal + returned - farm.creatorReserve,
    creator: farm.creatorReserve,
    secondary: state.secondary.map(() => 0),
    pool: 0,
    lpPercent: 0,
  };
}
