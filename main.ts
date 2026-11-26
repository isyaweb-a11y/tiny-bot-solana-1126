// Tiny Bot — "Dip & Trend": a long-only hourly-bars bot for the solana-bars-1h universe.
//
// Idea: in a 3-day final window nobody knows the regime, so the bot does two things that
// are cheap in every regime and expensive in none:
//   - it buys dips inside an uptrend (MACD above its signal, CCI deeply negative), the
//     pattern that made money while buy-and-hold bled on the dev window, and
//   - it buys a fresh EMA(8)/EMA(21) crossover with MACD confirmation, so a strong
//     up-move is ridden rather than watched from cash.
// It leaves by a trailing stop once a position is 2% up (give back at most 3% from its
// peak), by a hard -10% stop, by a trend exit when both MACD and the fast EMA turn down,
// and by a 36-bar maximum hold so no position goes stale. Sizing is one equal slice of
// equity per universe slot, capped at the 25% weight cap. Every rule is read again on
// each bar, so a refused order is retried while its reason holds. Deterministic: float64
// arithmetic only, no clock, no randomness, no environment.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST_BARS = 12;
const SLOW_BARS = 26;
const SIGNAL_BARS = 9;
const CCI_BARS = 14;
const X_FAST = 8;
const X_SLOW = 21;
/** Enter a dip at or under this CCI while MACD is above its signal. -20, not -40: on the
 * dev window the looser line enters the same pullbacks a bar earlier and keeps the
 * profit on both halves; removing the CCI line entirely collapses the full-window
 * result, so the dip confirmation stays, just shallower. */
const CCI_ENTRY_AT_MOST = -20;
/** Start trailing once a position is worth this much of its cost. */
const TRAIL_AFTER_NUM = 102n;
const TRAIL_AFTER_DEN = 100n;
/** Sell once a position gives back this much from its peak value. */
const TRAIL_DROP_NUM = 97n;
const TRAIL_DROP_DEN = 100n;
/** Hard stop: worth this much of its cost. */
const STOP_NUM = 90n;
const STOP_DEN = 100n;
/** Trend exit only locks in a loss this small or better; deeper losses wait for the stop. */
const TREND_EXIT_MIN_NUM = 98n;
const TREND_EXIT_MIN_DEN = 100n;
/** Maximum hold, in bars, before a position is closed for staleness. */
const MAX_HOLD_BARS = 36;
const MAX_SLIPPAGE_BPS = 100;
const CCI_SCALE = 0.015;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

interface Series {
  fast: Ema;
  slow: Ema;
  macds: number[];
  signal: number | null;
  typical: number[];
  xFast: Ema;
  xSlow: Ema;
  /** EMA(8) - EMA(21) after the previous bar, once both are set. */
  gap: number | null;
  /** EMA(8) - EMA(21) after this bar, once both are set. */
  now: number | null;
  /** Whether the last close gave a dip entry (MACD above signal, CCI at or under the line). */
  dip: boolean;
  /** Whether the last close crossed EMA(8) above EMA(21) with MACD above its signal. */
  breakout: boolean;
  /** Whether both trend lines point down on the last close. */
  trendDown: boolean;
}

const series = new Map<string, Series>();
/** Bar seq when each position opened. */
const opened = new Map<string, number>();
/** Best value/cost ratio (in thousandths) each open position has reached. */
const peakRatio = new Map<string, bigint>();

const mean = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
const emaStep = (last: number, x: number, bars: number) => (x - last) * (2 / (bars + 1)) + last;

function stepEma(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value = emaStep(e.value, close, e.span);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = mean(e.warm);
}

/** Fold one bar into its symbol's indicators and record what its close signals. */
function push(bar: Bar): Series {
  let s = series.get(bar.symbol);
  if (s === undefined) {
    s = {
      fast: { span: FAST_BARS, warm: [], value: null },
      slow: { span: SLOW_BARS, warm: [], value: null },
      macds: [],
      signal: null,
      typical: [],
      xFast: { span: X_FAST, warm: [], value: null },
      xSlow: { span: X_SLOW, warm: [], value: null },
      gap: null,
      now: null,
      dip: false,
      breakout: false,
      trendDown: false,
    };
    series.set(bar.symbol, s);
  }
  const c = Number(bar.c);
  stepEma(s.fast, c);
  stepEma(s.slow, c);
  stepEma(s.xFast, c);
  stepEma(s.xSlow, c);
  s.gap = s.now;
  s.now = s.xFast.value !== null && s.xSlow.value !== null ? s.xFast.value - s.xSlow.value : null;

  let macd: number | null = null;
  if (s.slow.value !== null && s.fast.value !== null) {
    macd = s.fast.value - s.slow.value;
    if (s.signal !== null) s.signal = emaStep(s.signal, macd, SIGNAL_BARS);
    else {
      s.macds.push(macd);
      if (s.macds.length === SIGNAL_BARS) s.signal = mean(s.macds);
    }
  }
  const typical = (Number(bar.h) + Number(bar.l) + c) / 3;
  s.typical.push(typical);
  if (s.typical.length > CCI_BARS) s.typical.shift();

  s.dip = false;
  s.breakout = false;
  s.trendDown = false;
  if (macd === null || s.signal === null || s.typical.length < CCI_BARS || bar.v === '0') return s;
  const m = mean(s.typical);
  const spread = s.typical.reduce((a, x) => a + (x < m ? m - x : x - m), 0);
  const dev = typical - m;
  const cci = dev === 0 || spread === 0 ? 0 : dev / (CCI_SCALE * (spread / CCI_BARS));
  const macdUp = macd > s.signal;
  if (macdUp && cci <= CCI_ENTRY_AT_MOST) s.dip = true;
  if (s.gap !== null && s.now !== null && s.now > 0 && s.gap <= 0 && macdUp) s.breakout = true;
  if (macd < s.signal && s.now !== null && s.now < 0) s.trendDown = true;
  return s;
}

/** Whether a held position exits on this close. */
function exits(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }): boolean {
  const value = state.value(symbol, held.qty);
  if (value * STOP_DEN <= held.cost * STOP_NUM) return true;
  // Trailing stop: once 2% up, sell after giving back 3% from the peak.
  const ratio = (value * 1000n) / held.cost;
  const peak = peakRatio.get(symbol) ?? ratio;
  if (ratio > peak) peakRatio.set(symbol, ratio);
  if (peak * TRAIL_AFTER_DEN >= TRAIL_AFTER_NUM * 1000n && ratio * TRAIL_DROP_DEN <= peak * TRAIL_DROP_NUM) return true;
  // Trend exit, only when it does not lock in more than a 2% loss.
  const s = series.get(symbol)!;
  if (s.trendDown && value * TREND_EXIT_MIN_DEN >= held.cost * TREND_EXIT_MIN_NUM) return true;
  // Stale position: close after the maximum hold.
  const age = state.seq - (opened.get(symbol) ?? state.seq);
  if (age >= MAX_HOLD_BARS) return true;
  return false;
}

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') {
        opened.set(f.symbol, f.decided_bar);
        peakRatio.set(f.symbol, 1000n);
      }
      if (f.side === 'sell' && f.status === 'filled') {
        opened.delete(f.symbol);
        peakRatio.delete(f.symbol);
      }
    }
    const seen = new Set<string>();
    for (const bar of batch.bars) {
      push(bar);
      seen.add(bar.symbol);
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const entries: string[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (!seen.has(symbol)) continue;
      const s = series.get(symbol)!;
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        if (exits(state, symbol, held)) sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      } else if (s.dip || s.breakout) {
        entries.push(symbol);
      }
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    const slots = Math.min(state.hello.symbols.length, caps.max_open_positions);
    const stake = state.equity / BigInt(slots);
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let room = slots - state.positions.size;
    let cash = state.cash;
    for (const symbol of entries) {
      if (room <= 0 || orders.length >= caps.max_orders_per_bar) break;
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) break;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
      room--;
    }
    return orders;
  },
});
