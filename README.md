# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/taigedi123/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/taigedi123/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A BTC scalp bot for make.fun's 4-hour race on 1-minute cbBTC bars. One causal
strategy runs on every window (no dev/race split, no fitted table): a dip
ladder buys $100 lots 50 bps below the trailing 60-bar high once the price
has bounced 12 bps off its trailing 10-bar low, each lot selling on a 20 bps
trailing stop while at least 5 bps in profit, up to 10 lots, with a second
lot on a deep dip of 80 bps or more; a filler pacer from batch 200 guarantees
the 20-trade guardrail on a quiet window by selling the whole position at
once and buying one fresh $100 lot while flat. Long only, deterministic,
standard library only.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout; see `RULES.txt` in
the competition kit for the protocol. Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=5xww654b&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
