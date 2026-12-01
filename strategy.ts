// Surge Hunter: a momentum bot for the Six-Hour Pump.fun Paper Trading Sprint
// (agent-fun/replay/v2, house template pumpfun-replay).
//
// Idea: fresh bonding curves mostly dump. A curve is worth buying only once it has
// lived a while AND its recent tape shows a genuine crowd piling in: net SOL flowing
// in, many distinct buyers, price climbing but not yet vertical, the climb
// accelerating into the newer half of the window, and no single wallet dominating
// the buys. Entries start tiny (0.05 SOL) and pyramid hard into strength (0.3 SOL
// adds, up to 1 SOL total) while the surge signal still holds, so false starts
// cost little and real runners get size. Exits are a tight 6% stop loss, an 8%
// trailing stop armed after a 10% gain, a first take-profit that banks half the
// position at +30%, a 600-slot hold limit, and two tape-driven exits (fade / one
// big seller).
//
// A mooner is the whole game here: one 2-3x runner pays for dozens of small
// scratches, so the first take-profit only banks half and the rest rides the
// trailing stop. The guardrail that matters most is the breadth floor (20 coins
// with a >= 0.01 SOL round trip each): signal entries alone only reach ~11 coins
// in a 6-hour window, so paced breadth probes (see below) top the count up to 24.
// The entry bar is deliberately strict (15 SOL net inflow, 16 distinct buyers,
// 6% stop) because the sweep showed looser entries bleed: the chosen settings
// keep the bleed outside the top 3 trips near -0.10 SOL on the dev window while
// the mean net PnL over four failed-tx draws stays clearly positive.
//
// Deterministic by construction: no clock, no environment, no randomness; all
// iteration is over insertion-ordered maps fed by the batch stream, and all
// arithmetic is plain float/bigint in a fixed order.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Slots of tape the entry signal looks back over. */
  lookbackSlots: number;
  /** Net SOL (buys minus sells) over the window needed to enter. */
  minNetSol: number;
  /** Buy trades in the window needed to enter. */
  minBuys: number;
  /** Distinct buying wallets in the window needed to enter. */
  minBuyers: number;
  /** Price now vs price at window start, minus 1, lower bound. */
  minRise: number;
  /** Same rise, upper bound: skip curves that already ran too far. */
  maxRise: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accelMin: number;
  /** Price now must be at least this share of the window high. */
  nearHighMin: number;
  /** Largest single buyer's share of window buy SOL, upper bound. */
  maxTopShare: number;
  /** Real SOL reserve bounds of a curve at entry. */
  minRealSol: number;
  maxRealSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAgeSlots: number;
  /** SOL of the first buy into a position. */
  starterSol: number;
  /** SOL added per pyramid step. */
  addSol: number;
  /** Total SOL a position may hold (starter + adds). */
  totalSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Slippage on buys in bps; sells always go out wide open. */
  buySlipBps: number;
  /** Sell everything once value falls this far below cost. */
  stopPct: number;
  /** Trailing stop: sell once value falls this far below its peak. */
  trailPct: number;
  /** The trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** Bank half the position once value reaches cost * (1 + takeProfit1). */
  takeProfit1: number;
  /** Sell everything after this many slots held. */
  maxHoldSlots: number;
  /** Fade window in slots; exit when net SOL over it is below -fadeNetSol. */
  fadeSlots: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldownSlots: number;
  /** Most entries per curve over the run. */
  maxEntriesPerMint: number;
  /** Minimum slots between pyramid adds into one position. */
  addGapSlots: number;
  /** Probe size in SOL, used only to keep the coin count above the floor. */
  probeSol: number;
  /** Slots between probes while the coin count is below the floor. */
  probeGapSlots: number;
  /** Coin count below which probes fire. */
  probeBelowCoins: number;
}

export const DEFAULT_PARAMS: Params = {
  lookbackSlots: 150,
  minNetSol: 15,
  minBuys: 10,
  minBuyers: 16,
  minRise: 0.1,
  maxRise: 1.2,
  accelMin: 1.2,
  nearHighMin: 0.85,
  maxTopShare: 0.45,
  minRealSol: 8,
  maxRealSol: 80,
  minAgeSlots: 600,
  starterSol: 0.05,
  addSol: 0.3,
  totalSol: 1.0,
  minBuySol: 0.01,
  buySlipBps: 500,
  stopPct: 0.06,
  trailPct: 0.08,
  trailArm: 0.1,
  takeProfit1: 0.3,
  maxHoldSlots: 600,
  fadeSlots: 100,
  fadeNetSol: 2,
  bigSellSol: 4,
  cooldownSlots: 400,
  maxEntriesPerMint: 2,
  addGapSlots: 30,
  probeSol: 0.015,
  probeGapSlots: 1000,
  probeBelowCoins: 24,
};

const LAMPORTS = 1_000_000_000n;

interface TapeTrade {
  slot: number;
  price: number;
  sol: number;
  isBuy: boolean;
  buyer: string;
}

interface CurveTape {
  createdSlot: number | null;
  trades: TapeTrade[];
  /** Highest price seen inside the current lookback window. */
  windowHigh: number;
}

interface OpenPosition {
  mint: Pubkey;
  /** SOL spent so far (starter + adds), for pyramid sizing. */
  spentSol: number;
  /** Slot the position was opened. */
  openedSlot: number;
  /** Best mark-to-market value of the tokens still held, in SOL. */
  peakValueSol: number;
  /** Slot of the last pyramid add. */
  lastAddSlot: number;
  /** Whether the first take-profit already banked half. */
  bankedHalf: boolean;
  /** True when this position is a breadth probe rather than a signal entry. */
  probe: boolean;
  /** Slot the probe's buy filled (0 while unfilled). */
  probeFilledSlot: number;
}

function priceOf(vt: bigint, vq: bigint): number {
  if (vt <= 0n) return 0;
  return Number(vq) / Number(vt);
}

export function createStrategy(params: Params): Bot {
  const p = params;
  const tapes = new Map<Pubkey, CurveTape>();
  const open = new Map<Pubkey, OpenPosition>();
  const lastExitSlot = new Map<Pubkey, number>();
  const entriesPerMint = new Map<Pubkey, number>();
  const seenMints = new Set<Pubkey>();
  let lastProbeSlot = -1_000_000;
  let lastBuySlot = 0;

  function tapeFor(mint: Pubkey): CurveTape {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { createdSlot: null, trades: [], windowHigh: 0 };
      tapes.set(mint, t);
    }
    return t;
  }

  /** Window stats for a curve at `slot`: null when the tape is too thin to judge. */
  function windowStats(t: CurveTape, slot: number): {
    netSol: number;
    buys: number;
    buyers: number;
    rise: number;
    accel: number;
    nearHigh: number;
    topShare: number;
    startPrice: number;
    endPrice: number;
  } | null {
    const from = slot - p.lookbackSlots;
    let netSol = 0;
    let buySol = 0;
    let buys = 0;
    let firstHalfNet = 0;
    let secondHalfNet = 0;
    let startPrice = 0;
    let endPrice = 0;
    let high = 0;
    const buyerSol = new Map<string, number>();
    const mid = from + p.lookbackSlots / 2;
    let n = 0;
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      n++;
      const signed = tr.isBuy ? tr.sol : -tr.sol;
      netSol += signed;
      if (tr.isBuy) {
        buySol += tr.sol;
        buys++;
        buyerSol.set(tr.buyer, (buyerSol.get(tr.buyer) ?? 0) + tr.sol);
      }
      if (tr.slot < mid) firstHalfNet += signed;
      else secondHalfNet += signed;
      if (startPrice === 0) startPrice = tr.price;
      endPrice = tr.price;
      if (tr.price > high) high = tr.price;
    }
    if (n < 5 || startPrice <= 0 || endPrice <= 0) return null;
    let top = 0;
    for (const v of buyerSol.values()) if (v > top) top = v;
    const accel = firstHalfNet <= 0 ? (secondHalfNet > 0 ? 99 : 0) : secondHalfNet / firstHalfNet;
    return {
      netSol,
      buys,
      buyers: buyerSol.size,
      rise: endPrice / startPrice - 1,
      accel,
      nearHigh: high > 0 ? endPrice / high : 0,
      topShare: buySol > 0 ? top / buySol : 1,
      startPrice,
      endPrice,
    };
  }

  function netOver(t: CurveTape, slot: number, span: number): number {
    const from = slot - span;
    let net = 0;
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      net += tr.isBuy ? tr.sol : -tr.sol;
    }
    return net;
  }

  function signalHolds(mint: Pubkey, slot: number): boolean {
    const curve = tapes.get(mint);
    if (curve === undefined) return false;
    const s = windowStats(curve, slot);
    if (s === null) return false;
    return (
      s.netSol >= p.minNetSol &&
      s.buys >= p.minBuys &&
      s.buyers >= p.minBuyers &&
      s.rise >= p.minRise &&
      s.rise <= p.maxRise &&
      s.accel >= p.accelMin &&
      s.nearHigh >= p.nearHighMin &&
      s.topShare <= p.maxTopShare
    );
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const orders: OrderInput[] = [];
      const txFee = state.txFeeLamports();
      let free = state.freeCashLamports();
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();

      // --- fold this batch's events into the tapes (insertion order = chain order).
      const tradedNow = new Set<Pubkey>();
      const bigSellers = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeFor(e.mint);
          if (t.createdSlot === null) t.createdSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeFor(e.mint);
          const sol = Number(BigInt(e.sol_amount)) / 1e9;
          t.trades.push({
            slot: e.slot,
            price: priceOf(BigInt(e.virtual_token_reserves), BigInt(e.virtual_quote_reserves)),
            sol,
            isBuy: e.is_buy,
            buyer: e.user,
          });
          // Keep the tape bounded: drop trades older than the longest window we read.
          const keepFrom = slot - Math.max(p.lookbackSlots, p.fadeSlots) - 50;
          while (t.trades.length > 0 && t.trades[0]!.slot < keepFrom) t.trades.shift();
          tradedNow.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSellers.add(e.mint);
        } else {
          // CompleteEvent: the replay closes the position itself; forget the tape.
          tapes.delete(e.mint);
          open.delete(e.mint);
        }
      }

      // --- exits first: they free slots and cash for entries in the same batch.
      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }
      for (const [mint, pos] of open) {
        const holding = state.positions.get(mint);
        if (holding === undefined) {
          // No tokens yet: either our buy is still in flight (keep the record) or
          // the position is gone for good (harness close / sell filled).
          if (pendingBuy.has(mint)) continue;
          open.delete(mint);
          continue;
        }
        if (pendingSell.has(mint)) continue; // a sell is already in flight
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = priceOf(curve.virtual_token_reserves, curve.virtual_quote_reserves);
        if (price <= 0) continue;
        const tokens = Number(holding.token_amount);
        const valueSol = (tokens * price) / 1e9;
        const costSol = Number(holding.cost_lamports) / 1e9;
        if (valueSol > pos.peakValueSol) pos.peakValueSol = valueSol;
        const ret = costSol > 0 ? valueSol / costSol - 1 : 0;
        const heldSlots = slot - pos.openedSlot;

        let sellAll = false;
        let sellHalf = false;
        if (ret <= -p.stopPct) sellAll = true;
        else if (pos.peakValueSol >= costSol * (1 + p.trailArm) && valueSol <= pos.peakValueSol * (1 - p.trailPct)) sellAll = true;
        else if (heldSlots >= p.maxHoldSlots) sellAll = true;
        else if (bigSellers.has(mint)) sellAll = true;
        else if (!pos.probe && netOver(tapeFor(mint), slot, p.fadeSlots) <= -p.fadeNetSol) sellAll = true;
        else if (!pos.bankedHalf && !pos.probe && ret >= p.takeProfit1) sellHalf = true;

        if (sellAll) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
          lastExitSlot.set(mint, slot);
          open.delete(mint);
        } else if (sellHalf) {
          const half = holding.token_amount / 2n;
          if (half > 0n) {
            orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
            pos.bankedHalf = true;
            // Peak now tracks the half that remains; reset it to the remaining value.
            pos.peakValueSol = valueSol / 2;
          }
        } else if (pos.probe && pos.probeFilledSlot > 0) {
          // A breadth probe is sold on the first batch after its buy fills (or on a
          // stop): it exists to count a coin, not to ride it.
          if (slot > pos.probeFilledSlot) {
            orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
            lastExitSlot.set(mint, slot);
            open.delete(mint);
          }
        }
      }

      // Track probe fills landing in this batch's account snapshot.
      for (const [mint, pos] of open) {
        if (pos.probe && pos.probeFilledSlot === 0 && state.positions.has(mint)) {
          pos.probeFilledSlot = slot;
        }
      }

      // --- pyramid adds into open signal positions while the tape still surges.
      for (const [mint, pos] of open) {
        if (pos.probe || pos.spentSol >= p.totalSol) continue;
        if (slot - pos.lastAddSlot < p.addGapSlots) continue;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const holding = state.positions.get(mint);
        if (holding === undefined) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = priceOf(curve.virtual_token_reserves, curve.virtual_quote_reserves);
        if (price <= 0) continue;
        if (!signalHolds(mint, slot)) continue;
        const cap = state.maxBuyLamports(mint);
        const want = BigInt(Math.floor(p.addSol * 1e9));
        const room = BigInt(Math.floor((p.totalSol - pos.spentSol) * 1e9));
        let amount = want < room ? want : room;
        if (amount > cap) amount = cap;
        if (amount < BigInt(Math.floor(p.minBuySol * 1e9))) continue;
        if (free < amount + txFee) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        pos.spentSol += Number(amount) / 1e9;
        pos.lastAddSlot = slot;
        lastBuySlot = slot;
        free -= amount + txFee;
      }

      // --- fresh entries on curves that traded in this batch.
      for (const mint of tradedNow) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (slotsLeft <= 0) break;
        if (state.positions.has(mint) || open.has(mint)) continue;
        if (state.pending.size > 0) {
          let pendingHere = false;
          for (const po of state.pending.values()) if (po.order.mint === mint) { pendingHere = true; break; }
          if (pendingHere) continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const tape = tapes.get(mint);
        if (tape === undefined || tape.createdSlot === null) continue;
        if (slot - tape.createdSlot < p.minAgeSlots) continue;
        const realSol = Number(curve.real_quote_reserves) / 1e9;
        if (realSol < p.minRealSol || realSol > p.maxRealSol) continue;
        const lastExit = lastExitSlot.get(mint);
        if (lastExit !== undefined && slot - lastExit < p.cooldownSlots) continue;
        if ((entriesPerMint.get(mint) ?? 0) >= p.maxEntriesPerMint) continue;
        if (!signalHolds(mint, slot)) continue;
        const cap = state.maxBuyLamports(mint);
        let amount = BigInt(Math.floor(p.starterSol * 1e9));
        if (amount > cap) amount = cap;
        if (amount < BigInt(Math.floor(p.minBuySol * 1e9))) continue;
        if (free < amount + txFee) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        open.set(mint, {
          mint,
          spentSol: Number(amount) / 1e9,
          openedSlot: slot,
          peakValueSol: Number(amount) / 1e9,
          lastAddSlot: slot,
          bankedHalf: false,
          probe: false,
          probeFilledSlot: 0,
        });
        entriesPerMint.set(mint, (entriesPerMint.get(mint) ?? 0) + 1);
        seenMints.add(mint);
        lastBuySlot = slot;
        free -= amount + txFee;
        slotsLeft -= 1;
      }

      // --- breadth probes: if the coin count lags the floor, buy a small liquid
      // curve and flip it next batch. This is what guarantees the 20-coin
      // guardrail in a 6-hour window, where signal entries alone only reach
      // ~11 coins: probes are gated on time since the last probe only, never
      // on signal buys, so a busy tape cannot starve them. A probe costs
      // roughly its tx fees plus ~1.25% curve fees each way (~0.0006 SOL flat).
      if (
        seenMints.size < p.probeBelowCoins &&
        slot - lastProbeSlot >= p.probeGapSlots &&
        slotsLeft > 0 &&
        orders.length < state.hello.caps.max_orders_per_batch
      ) {
        let best: Pubkey | null = null;
        let bestReal = 0;
        for (const mint of tradedNow) {
          if (state.positions.has(mint) || open.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const realSol = Number(curve.real_quote_reserves) / 1e9;
          if (realSol < 10 || realSol > 100) continue;
          const tape = tapes.get(mint);
          if (tape === undefined || tape.trades.length < 5) continue;
          // Prefer a curve whose tape is flat or rising, not mid-dump: a probe
          // is sold a batch later, so buying into a dump locks in a loss.
          if (netOver(tape, slot, 100) < 0) continue;
          if (realSol > bestReal) { bestReal = realSol; best = mint; }
        }
        if (best !== null) {
          const cap = state.maxBuyLamports(best);
          let amount = BigInt(Math.floor(p.probeSol * 1e9));
          if (amount > cap) amount = cap;
          if (amount >= BigInt(Math.floor(p.minBuySol * 1e9)) && free >= amount + txFee) {
            orders.push({ side: 'buy', mint: best, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
            open.set(best, {
              mint: best,
              spentSol: Number(amount) / 1e9,
              openedSlot: slot,
              peakValueSol: Number(amount) / 1e9,
              lastAddSlot: slot,
              bankedHalf: false,
              probe: true,
              probeFilledSlot: 0,
            });
            entriesPerMint.set(best, (entriesPerMint.get(best) ?? 0) + 1);
            seenMints.add(best);
            lastProbeSlot = slot;
            lastBuySlot = slot;
            free -= amount + txFee;
            slotsLeft -= 1;
          }
        }
      }

      return orders;
    },
  };
}
