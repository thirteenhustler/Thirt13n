"use client";
import { NETWORK } from "./config";
export type Launch = { mint: string; name: string; symbol: string; logo?: string; sig: string; at: number };
const KEY = () => `t13-launches-${NETWORK}`;
export function loadLaunches(): Launch[] {
  try {
    return JSON.parse(localStorage.getItem(KEY()) || "[]");
  } catch {
    return [];
  }
}
export function saveLaunch(l: Launch) {
  const all = loadLaunches().filter((x) => x.mint !== l.mint);
  all.unshift(l);
  localStorage.setItem(KEY(), JSON.stringify(all.slice(0, 200)));
}

const PKEY = () => `t13-pools-${NETWORK}`;
export function loadPools(): string[] {
  try {
    return JSON.parse(localStorage.getItem(PKEY()) || "[]");
  } catch {
    return [];
  }
}
export function savePool(id: string) {
  const all = [id, ...loadPools().filter((x) => x !== id)];
  localStorage.setItem(PKEY(), JSON.stringify(all.slice(0, 200)));
}
