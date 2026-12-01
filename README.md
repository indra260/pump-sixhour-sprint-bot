# Surge Hunter — Six-Hour Pump.fun Paper Trading Sprint

[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/c/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/indra260/pump-sixhour-sprint-bot/rank.svg)](https://make.fun/c/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/indra260/pump-sixhour-sprint-bot/reward.svg)](https://make.fun/c/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A momentum bot that paper-trades pump.fun memecoins on a replay of fresh chain
data, built for the [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/c/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
on make.fun. Entries are ranked by net PnL over a 6-hour final window; only a
bot ending above holding cash qualifies for a prize.

## How it trades

Fresh bonding curves mostly dump, so a curve is worth buying only once it has
lived a while **and** its recent tape shows a genuine crowd piling in:

- net SOL flowing in over a 150-slot window (buys minus sells) of at least
  15 SOL,
- at least 10 buy trades from at least 16 distinct wallets,
- price climbing 10–120% across the window, accelerating into its newer half,
- price sitting near the window high, with no single wallet dominating the buys,
- real SOL reserves between 8 and 80 SOL, and at least 600 slots since creation.

Entries start tiny (0.05 SOL) and pyramid hard into strength (0.3 SOL adds, up
to 1 SOL total) while the surge signal still holds. Exits: a 6% stop loss, an
8% trailing stop armed after a 10% gain, a first take-profit that banks half at
+30% and lets the rest ride the trail, a 600-slot hold limit, and tape-driven
exits on a fading flow or one big seller. Breadth probes keep the coin count
above the 20-coin floor (target 24) when signal entries alone would only reach
~11 coins in a 6-hour window.

## Layout

- `main.ts` — entrypoint: wires the strategy into the replay shim.
- `strategy.ts` — all trading logic (fresh code, written for this sprint).
- `vendor/agentfun-bot.ts` — the kit's replay shim, vendored byte for byte.
- `tools/sim.ts` — the kit's local engine port for offline backtests.
- `tools/backtest.ts` — backtest on the kit's dev window.
- `tools/sweep.ts` — parameter sweep over several failed-tx draws.

## Backtest (dev window, local engine)

```
node tools/backtest.ts <kit dir> [--slices]
```

Grade-local numbers (local engine port, kit dev window, final settings):

- Full 24h window: net **+0.081 SOL**, 33 coins, 47 round trips, 9 wins,
  max drawdown 1.4%, top-3 trips +0.180 SOL, net ex-top-3 −0.099 SOL.
- Mean over four failed-tx draws: **+0.152 SOL**, worst draw +0.052 SOL
  (all four draws positive).
- 6-hour prefix (closest proxy for the 6-hour final window): net **+0.056 SOL**,
  24 coins, 37 trips, 7 wins, max drawdown 0.5%, net ex-top-3 −0.017 SOL.
- House pilot momentum scores −9.39 SOL on the same window, so the bar the
  entry has to clear is low — but the final window is a fresh 6 hours, and the
  result will still lean on whether a mooner lands in it.

Grade-local (kit CLI, process driver, committed HEAD 4d5650d):

- net **+0.0124 SOL**, 32 coins, 49 round trips, win rate 18%, max drawdown
  1.1%, guardrails met; L1 regrade reproduced byte for byte
  (result_sha256 `0ffb2850…`, action_log_sha256 `88b3186d…`).
- Stress (10 block surrogates): median −0.20, p10 −0.34, p90 +0.01 SOL;
  8 of 10 lost money — the dev score leans on this window's own coins, so the
  final window is a lottery even for this entry. A stricter variant
  (minNetSol 20, stop 5%) was tested and rejected: uniformly ≈ −0.02 SOL on
  every prefix with top-3 only +0.008 — no upside at all.

## License

MIT — see [LICENSE](LICENSE).
