// Parameter sweep for strategy.ts on the kit's dev window.
//
//   node tools/sweep.ts <kit dir> [top]
//
// Each combination is scored as the mean net PnL over four failed-tx draws
// (fail keys 11/22/33/44) plus the worst draw, the mean net PnL without the
// best trip (exBest) and without the top two (ex2), fills, coins, trips, wins
// and worst drawdown. The final window's failed-tx draw is secret, so no
// setting is ever judged on one lucky draw.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep.ts <kit dir> [top]');
  process.exit(2);
}
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pump-sixhour-sprint', 'dev', ds.sha256));
// Confirmation pass: the final combination over twelve failed-tx draws.
// The final window's failed-tx draw is secret, so a setting is judged on the
// mean and the worst draw, never on one lucky draw.
const FAIL_KEYS: (bigint | null)[] = [11n, 22n, 33n, 44n, 55n, 66n, 77n, 88n, 99n, 111n, 122n, 133n];

const grid: Record<string, unknown[]> = {
  minNetSol: [15],
  minBuyers: [16],
  stopPct: [0.06],
  trailPct: [0.08],
  starterSol: [0.05],
};

const keys = Object.keys(grid);
const combos: Record<string, unknown>[] = [{}];
for (const k of keys) {
  const next: Record<string, unknown>[] = [];
  for (const c of combos) for (const v of grid[k]!) next.push({ ...c, [k]: v });
  combos.splice(0, combos.length, ...next);
}
console.log(`${combos.length} combos x ${FAIL_KEYS.length} fail keys`);

interface Row {
  c: Record<string, unknown>;
  net: number;
  worst: number;
  exBest: number;
  ex2: number;
  ex3: number;
  fills: number;
  coins: number;
  dd: number;
  trips: number;
  wins: number;
}
const rows: Row[] = [];
for (const c of combos) {
  let sum = 0;
  let worst = Infinity;
  let exBest = 0;
  let ex2 = 0;
  let ex3 = 0;
  let fills = Infinity;
  let coins = Infinity;
  let dd = 0;
  let trips = 0;
  let wins = 0;
  for (const failKey of FAIL_KEYS) {
    const r = simulate(ds, hello, createStrategy({ ...DEFAULT_PARAMS, ...c } as Params), { failKey });
    const pnl = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
    const net = Number(r.netPnl) / 1e9;
    sum += net;
    worst = Math.min(worst, net);
    exBest += (net - (pnl[0] ?? 0)) / FAIL_KEYS.length;
    ex2 += (net - (pnl[0] ?? 0) - (pnl[1] ?? 0)) / FAIL_KEYS.length;
    ex3 += (net - (pnl[0] ?? 0) - (pnl[1] ?? 0) - (pnl[2] ?? 0)) / FAIL_KEYS.length;
    fills = Math.min(fills, r.fills);
    coins = Math.min(coins, r.mints);
    dd = Math.max(dd, r.maxDrawdown);
    trips = r.trips.length;
    wins = r.trips.filter((t) => t.pnl > 0n).length;
  }
  rows.push({ c, net: sum / FAIL_KEYS.length, worst, exBest, ex2, ex3, fills, coins, dd, trips, wins });
}
rows.sort((a, b) => b.net - a.net);
for (const r of rows.slice(0, Number(process.argv[3] ?? 25))) {
  console.log(
    `mean ${r.net.toFixed(3)} worst ${r.worst.toFixed(3)} exBest ${r.exBest.toFixed(3)} ex2 ${r.ex2.toFixed(3)} ex3 ${r.ex3.toFixed(3)} fills ${r.fills} coins ${r.coins} trips ${r.trips} wins ${r.wins} dd ${r.dd.toFixed(3)} ${JSON.stringify(r.c)}`,
  );
}
