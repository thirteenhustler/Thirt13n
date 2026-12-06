import assert from "node:assert/strict";
import test from "node:test";
import { closeSimulation, farm, openSimulation, preflight } from "../src/lib/farm";

test("Prévol : budget et concentration aux limites", () => {
  assert.equal(preflight(8).valuation, 47_500_000_000);
  assert.equal(preflight(8).concentration, 94);
  assert.equal(preflight(6, 100_000_000).allowed, true);
  assert.equal(preflight(6, 100_000_001).allowed, false);
  assert.equal(preflight(5).allowed, false);
  assert.throws(() => preflight(9));
});

test("Mint fictif : limite de 30 minutes", () => {
  assert.doesNotThrow(() => openSimulation(100, 1_800_100));
  assert.throws(() => openSimulation(100, 1_800_101));
  assert.throws(() => openSimulation(100, 99));
});

test("Dry-run : conservation des SOL fictifs et clôture de la position", () => {
  const opened = openSimulation(100, 100);
  assert.equal(opened.secondary.length, 5);
  assert.ok(opened.secondary.every(value => value >= farm.feeReserve));
  assert.equal(opened.principal + opened.pool + opened.secondary.reduce((a, b) => a + b), farm.budget);
  const closed = closeSimulation(opened);
  assert.deepEqual(closed.secondary, [0, 0, 0, 0, 0]);
  assert.equal(closed.lpPercent, 0);
  assert.equal(closed.pool, 0);
  assert.equal(closed.creator, 10_000_000);
  assert.equal(closed.principal, 1_240_000_000);
  assert.deepEqual(closeSimulation(closed), closed);
});
