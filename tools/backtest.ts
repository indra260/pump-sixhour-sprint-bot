// Offline backtest of strategy.ts on the kit's dev window with the local engine
// port (tools/sim.ts).
//
//   node tools/backtest.ts <kit dir> ['{"starterSol":0.06}'] [--trips] [--slices]
//
// Prints net PnL, fills, coins, drawdown and reject reasons; --trips lists every
// round trip. --slices re-runs the same strategy on four consecutive 6-hour
// slices of the dev window (the final window is 6 hours, the dev window 24),
// which is the closest local proxy for final-window variance.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips] [--slices]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pump-sixhour-sprint', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);

function report(label: string, d: Dataset) {
  const r = simulate(d, hello, createStrategy(params));
  const pnl = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
  const top3 = pnl.slice(0, 3).reduce((a, b) => a + b, 0);
  const net = Number(r.netPnl) / 1e9;
  console.log(
    `${label}: net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  trips ${r.trips.length}  wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}  top3 ${top3.toFixed(4)}  exTop3 ${(net - top3).toFixed(4)}  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}`,
  );
  return r;
}

const full = report('full-24h', ds);
if (process.argv.includes('--trips')) {
  for (const t of full.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
}
if (process.argv.includes('--slices')) {
  // Cumulative prefixes (6h, 12h, 18h, 24h by slot span): the final window
  // is 6 hours, so the 6h prefix is the closest local proxy for final-window
  // breadth (coins) and variance. Prefixes are valid sim runs; mid-window
  // slices are not (the engine needs each curve's CreateEvent).
  const start = ds.batches[0]!.slot;
  const end = ds.batches[ds.batches.length - 1]!.slot;
  const span = Math.floor((end - start) / 4);
  for (let i = 0; i < 4; i++) {
    const hi = i === 3 ? end + 1 : start + (i + 1) * span;
    const sub: Dataset = {
      ...ds,
      batches: ds.batches.filter((b) => b.slot < hi),
      events: ds.events.filter((e: any) => e.slot < hi),
    };
    report(`prefix-${6 * (i + 1)}h`, sub);
  }
}
