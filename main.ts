// Surge Hunter: a momentum bot for the Six-Hour Pump.fun Paper Trading Sprint
// (agent-fun/replay/v2). The grader runs `node /bot/main.ts`; the strategy lives
// in strategy.ts and the SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored
// byte for byte. All trading logic is in strategy.ts; this file only wires it up.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
