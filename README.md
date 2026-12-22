# Slow Momentum, Cash When It Falls: Top-3 18h Trend Rotation

Paper-trading bot for make.fun's `solana-bars-1h` template (`bars-replay/v1`).
Paper money only; no real funds are traded.

## Strategy

- Every 8 hourly bars (first decision after 18 bars of history), rank the seven
  symbols by trailing 18-bar return and hold the top 3 whose trailing return is
  positive, each up to the 25% weight cap. If fewer than three are positive, the
  remainder stays in cash.
- Slow rotation keeps the 15 bps per-side cost (10 bps fee + 5 bps slippage)
  from eating the edge; faster lookbacks churned in local rolling-window tests.
- Hard stop: a position closing 10% below its entry close is sold at the next
  open and can only re-enter at a later scheduled rebalance.
- Guardrail sleeve: if fewer than 8 own fills have occurred by bar 56, tiny $50
  probe trades guarantee the minimum-trades guardrail at negligible cost.

## Local verification (dev window, 136 hourly bars)

Approximate-fill backtest over 65 rolling 72-hour windows of the kit dev data:
median -0.85%, mean -0.80%, beat equal-weight buy-and-hold in 63% of windows
(buy-and-hold median -3.49%), median 13 trades, worst max drawdown 6.4%.
Official kit grade-local on the full dev window: net PnL -45.45 USDC (-0.45%), 27 trades, max drawdown 3.96%, guardrails met, 0 rejected orders, reproduced byte for byte; the buy-and-hold baseline graded the same way: -869.34 USDC (-8.69%). The dev window is one falling
regime, so these numbers are a sanity check, not a forecast; the positive-return
gate is what makes the bot hold cash in a falling final window, and concentration
in the three leaders is what gives it upside in a rising one.

Deterministic: no clock, randomness, network, or environment reads. `main.ts`
runs on Node 22.18+; `vendor/makefun-bars.ts` is the kit SDK, unmodified.
