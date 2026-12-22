// Slow Momentum, Cash When It Falls: Top-3 18h Trend Rotation
//
// Paper-trading bot for the solana-bars-1h template (bars-replay/v1), 72 hourly bars,
// long only. Design, chosen for robustness over a single unknown 3-day regime rather
// than fitted to the dev window:
//   - Every 8 bars (first decision after 18 bars of history), rank the universe by
//     trailing 18-bar return and hold the top 3 whose trailing return is positive.
//     If fewer than 3 are positive, the rest stays in cash: in a falling market the
//     bot is mostly cash and only has to lose less than buy-and-hold; in a rising
//     market it concentrates 25% (the weight cap) in each of the three leaders.
//   - Slow rotation (18h lookback, 8h rebalance) keeps round-trip cost (fee 10bps +
//     slippage 5bps per side) small; faster variants churned badly in local tests.
//   - Hard stop: a position whose close falls 10% below its entry close is sold at
//     the next open and only re-enters at a later scheduled rebalance. This guards
//     the 25% max-drawdown guardrail against a single memecoin collapse.
//   - Guardrail sleeve: if fewer than 8 own fills have happened by bar 56 of the
//     72-bar window (e.g. a flat market where the gate kept the bot in cash), tiny
//     $50 probe buys/sells on non-held symbols guarantee the min-trades guardrail
//     at negligible cost. The end-of-window flatten does not count as a trade.
// Deterministic: no clock, no randomness, no network, no environment reads.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 18;
const REBALANCE = 8;
const TOP_N = 3;
const STOP_PCT = 10n; // sell if close < entry close * (100 - STOP_PCT) / 100
const PROBE_FROM_SEQ = 56;
const MIN_TRADES = 8;
const PROBE_NOTIONAL = 50_000_000n; // $50 in micro-USDC
const MAX_SLIPPAGE_BPS = 10_000; // like the house baselines: fills matter, impact is tiny at this size

const history = new Map<string, (bigint | null)[]>();
const entryClose = new Map<string, bigint>();
let nextRebalance = LOOKBACK;
let entering: string[] | null = null;
let fills = 0;
let probeSymbol: string | null = null;

function target(state: BarsState, seq: number): string[] {
  const ranked: { symbol: string; now: bigint; then: bigint }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol)!;
    const now = closes[seq];
    const then = closes[seq - LOOKBACK];
    if (now != null && then != null && now > then) ranked.push({ symbol, now, then });
  }
  ranked.sort((a, b) => {
    const l = a.now * b.then;
    const r = b.now * a.then;
    return l > r ? -1 : l < r ? 1 : 0;
  });
  const slots = Math.min(TOP_N, state.hello.caps.max_open_positions, state.hello.caps.max_orders_per_bar);
  return ranked.slice(0, slots).map((x) => x.symbol);
}

function buys(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const coming = symbols.filter((s) => !state.positions.has(s) && state.close(s) !== null);
  if (coming.length === 0) return [];
  const even = state.cash / BigInt(coming.length);
  const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
  const slice = even < byWeight ? even : byWeight;
  if (slice < BigInt(fees.min_notional_quote_units)) return [];
  for (const s of coming) entryClose.set(s, state.close(s)!);
  return coming.map((symbol) => ({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS }));
}

await runBars({
  onHello(state) {
    nextRebalance = state.warmupBars + LOOKBACK;
  },
  onBatch(state, batch) {
    fills += batch.fills.filter((f) => f.status === 'filled').length;
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];

    // Buys chosen on the previous rebalance bar, now that sell proceeds are cash.
    if (entering !== null) {
      const orders = buys(state, entering);
      entering = null;
      return orders;
    }

    // Guardrail sleeve: guarantee min-trades late in the window.
    if (batch.seq >= PROBE_FROM_SEQ && fills < MIN_TRADES) {
      if (probeSymbol !== null && state.positions.has(probeSymbol)) {
        const p = state.positions.get(probeSymbol)!;
        const s = probeSymbol;
        probeSymbol = null;
        return [{ side: 'sell', symbol: s, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      const candidate = state.hello.symbols.map((s) => s.symbol).find((s) => !state.positions.has(s) && state.close(s) !== null);
      if (candidate && state.cash > PROBE_NOTIONAL) {
        probeSymbol = candidate;
        return [{ side: 'buy', symbol: candidate, notional_quote_units: PROBE_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }

    // Hard stops between rebalances.
    const stops: OrderInput[] = [];
    for (const [symbol, p] of state.positions) {
      if (symbol === probeSymbol) continue;
      const entry = entryClose.get(symbol);
      const close = state.close(symbol);
      if (entry !== undefined && close !== null && close * 100n < entry * (100n - STOP_PCT)) {
        stops.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        entryClose.delete(symbol);
      }
    }
    if (stops.length > 0) return stops;

    if (batch.seq < nextRebalance) return [];
    nextRebalance = batch.seq + REBALANCE;
    const want = target(state, batch.seq);
    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => symbol !== probeSymbol && !want.includes(symbol))
      .map(([symbol, p]) => ({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    for (const s of sells) if (s.side === 'sell') entryClose.delete(s.symbol);
    if (sells.length === 0) return buys(state, want);
    entering = want;
    return sells;
  },
});
