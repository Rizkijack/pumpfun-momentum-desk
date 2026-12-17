# Rizkijack/pumpfun-momentum-desk

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/Rizkijack/pumpfun-momentum-desk/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/Rizkijack/pumpfun-momentum-desk/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A one-shot-per-coin paper trader for pump.fun bonding curves. It watches every coin from its
CreateEvent, and enters only while the curve is mature enough to trade but not yet crowded:
real SOL reserve in a mid band, few distinct buyers, the creator not selling, and the price
not stretched far above its launch. It exits on a take profit, a hard stop, a slot budget,
a creator sell or a flow reversal. Deterministic: it never reads the clock, the environment
or `Math.random`.

## Run it

```sh
node main.ts
```

`main.ts` speaks the harness's `agent-fun/replay/v2` stream on stdin and writes one JSON reply
per batch on stdout. The vendored shim in `vendor/makefun-bot.ts` is the kit's SDK, byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=37kydg3g&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
