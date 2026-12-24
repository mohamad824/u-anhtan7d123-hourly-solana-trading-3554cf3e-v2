# Hourly Solana Trading Bot — Donchian Breakout + Relative Strength

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/mohamad824/u-anhtan7d123-hourly-solana-trading-3554cf3e-v2/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/mohamad824/u-anhtan7d123-hourly-solana-trading-3554cf3e-v2/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

Deterministic hourly Solana bars bot for the make.fun Hourly Solana Trading Bot Challenge (Dec 23). Trades FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF using a cross-sectional Donchian breakout entry ranked by relative strength, inverse-volatility position sizing, ATR-style trailing stops, hard per-position stop-losses, a max of 3 concurrent positions, a per-position weight cap well under the hello caps, an equity drawdown halt at -6% from peak, cooldowns after stopped positions, and no trading during warm-up. Built on the agent-fun/bars-replay/v1 protocol (hello/batch/done JSON lines on stdin/stdout).

## How to run

```sh
cat batches.jsonl | node main.ts
```

The entrypoint reads `agent-fun/bars-replay/v1` messages from stdin (`hello`, one `batch` per bar, finally `done`) and writes one `{type:'reply',seq,orders}` JSON line per batch to stdout. Node 22+, stdlib only, no network, no clock, no randomness: two runs on the same input produce byte-identical action logs.
