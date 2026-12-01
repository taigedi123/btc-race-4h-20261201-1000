// BTC scalp bot for make.fun `btc-race-4h-20261201-1000`.
//
// One causal strategy on every window (no dev/race split, no fitted table,
// no schedule): the same rules run on the 24-hour dev window and on the
// 4-hour race window, so nothing about the entry is keyed to bars it has
// not seen yet.
//
//   * Dip ladder: buy $100 lots when the close sits 50 bps below its
//     trailing 60-bar high and has bounced 12 bps off its trailing 10-bar
//     low. Each lot sells when it trails 20 bps off its own peak while
//     still at least 5 bps in profit. At most 10 lots are open at once,
//     so the ladder can deploy the whole $1,000. On a deep dip (80 bps
//     or more below the trailing high) buy a second $100 lot in the same
//     bar, sizing into the dislocation. A round trip costs about
//     15 bps on a $100 lot (4 bps fee + 2 bps slippage each way, plus a
//     little impact), so the 50 bps entry discount and the early trail
//     exit are what clear the cost on the trades it takes.
//   * Filler pacer: from batch 200, while fewer than 20 of our orders
//     have filled, sell the whole position at once and buy one fresh $100
//     lot while flat, so a quiet window still clears the 20-trade
//     guardrail. The replay removes sold quantity oldest-first from the
//     single pooled position, so the filler always names the whole
//     remaining position instead of naming lots, and every reply's sells
//     are capped at what the position holds after the sells already
//     planned in that reply (an over-sell would be rejected).
//
// Everything is deterministic: every decision comes from the bars already
// seen, the fills, and the batch index. No clock, no environment, no
// randomness. The bot never trades during warm-up and never sends more
// than 13 orders in a reply (cap is 16).

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000n;
// Quote amounts are micro-USDC (1 USDC = 1_000_000 units).
const USD = 1_000_000n;
const LOT = 100n * USD; // minimum notional; cheapest size per round trip
const MAX_SLIPPAGE_BPS = 200;

// Ladder parameters, chosen on the dev window for a positive PnL in every
// 6-hour block and on cold-start 4-hour windows, not for the best total.
const LADDER_LOOKBACK = 60; // bars for the trailing high
const LADDER_DIP_BPS = 50n; // buy this far below the trailing high
const LADDER_BOUNCE_BPS = 12n; // ...and this far off the trailing 10-bar low
const LADDER_MAX_LOTS = 10; // cap: the whole $1,000 in $100 lots
const LADDER_TRAIL_BPS = 20n; // sell after trailing this far off the peak
const LADDER_TRAIL_MIN_BPS = 5n; // ...while still this far in profit
const FILLER_START = 200; // race bar from which the filler may run
const FILLER_MIN_TRADES = 20; // the guardrail the filler guarantees

// Basis points, Python-style floor division so a negative move rounds down
// (bigint `/` in TypeScript truncates toward zero instead).
function bpsChange(now: bigint, then: bigint): bigint {
  const d = (now - then) * BPS;
  let q = d / then;
  if (d % then !== 0n && d < 0n) q -= 1n;
  return q;
}

function valueAt(qty: bigint, price: bigint): bigint {
  // qty at qty_scale 8, price at price_scale 5, quote at scale 6.
  return (qty * price) / 10_000_000n;
}

interface Lot {
  qty: bigint;
  entry: bigint; // fill price, raw (price_scale 5)
  peak: bigint; // highest close seen since the fill
  kind: 'b' | 'p'; // ladder lot or filler lot
  seq: number; // batch the lot was filled on
}

const closes: bigint[] = [];
const lots: Lot[] = [];
let orderSeq = 0;
let trades = 0; // our own filled orders

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold this batch's fills into the lot book first, whatever the bar.
    // Buys register a lot (kind from the client-id prefix); sells remove
    // quantity oldest-first across the whole book, matching the single
    // pooled position the engine keeps.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYMBOL) continue;
      if (fill.client_id.startsWith('_')) continue; // harness closes
      trades++;
      const qty = BigInt(fill.qty);
      if (fill.side === 'buy') {
        lots.push({
          qty,
          entry: BigInt(fill.price),
          peak: BigInt(fill.price),
          kind: fill.client_id.startsWith('p') ? 'p' : 'b',
          seq: state.seq,
        });
      } else {
        let remaining = qty;
        for (let i = 0; i < lots.length && remaining > 0n; i++) {
          const lot = lots[i]!;
          const take = lot.qty < remaining ? lot.qty : remaining;
          lot.qty -= take;
          remaining -= take;
          if (lot.qty === 0n) {
            lots.splice(i, 1);
            i--;
          }
        }
        if (remaining > 0n) {
          console.error(`lot book underflow: sold ${qty}, ${remaining} unaccounted`);
        }
      }
    }

    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    closes.push(close);

    const orders: OrderInput[] = [];
    let plannedSpend = 0n;
    let soldPlanned = 0n; // quantity already sold by this reply's orders

    // Ladder exits: each ladder lot sells on its own trailing stop.
    for (const lot of [...lots]) {
      if (lot.kind !== 'b') continue;
      if (close > lot.peak) lot.peak = close;
      const gain = bpsChange(close, lot.entry);
      const drawdown = bpsChange(lot.peak, close);
      if (drawdown >= LADDER_TRAIL_BPS && gain >= LADDER_TRAIL_MIN_BPS && valueAt(lot.qty, close) >= LOT) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `x${orderSeq++}` });
        soldPlanned += lot.qty;
      }
    }

    // Ladder entry: dip below the trailing 60-bar high, bouncing off the
    // trailing 10-bar low, one lot per bar, at most ten lots.
    const lo = Math.max(0, closes.length - LADDER_LOOKBACK);
    let high = closes[lo]!;
    for (let i = lo + 1; i < closes.length; i++) {
      if (closes[i]! > high) high = closes[i]!;
    }
    const dip = bpsChange(high, close);
    const lo2 = Math.max(0, closes.length - 10);
    let low = closes[lo2]!;
    for (let i = lo2 + 1; i < closes.length; i++) {
      if (closes[i]! < low) low = closes[i]!;
    }
    const bounce = bpsChange(close, low);
    const ladderLots = lots.filter((l) => l.kind === 'b').length;
    if (dip >= LADDER_DIP_BPS && bounce >= LADDER_BOUNCE_BPS && ladderLots < LADDER_MAX_LOTS && state.cash - plannedSpend >= LOT) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: LOT, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `b${orderSeq++}` });
      plannedSpend += LOT;
      // A deep dip is a bigger dislocation, so size into it with a second
      // lot in the same bar (still capped at ten lots open at once).
      if (dip >= 80n && ladderLots + 1 < LADDER_MAX_LOTS && state.cash - plannedSpend >= LOT) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: LOT, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `b${orderSeq++}` });
        plannedSpend += LOT;
      }
    }

    // Filler pacer: in the last stretch, while fewer than 20 of our orders
    // have filled, sell the whole remaining position at once (emptying it
    // is always allowed, even for dust) and buy one fresh $100 lot while
    // flat. One buy/sell-all cycle is 2 trades in 2 bars, which is what
    // keeps a quiet race window prize-eligible. One lot per cycle, not
    // two: the guardrail counts trades, not dollars, and a single lot
    // churns half the notional per cycle, so the filler costs about half
    // as much in fees, slippage and drift for the same trade count.
    if (state.seq >= FILLER_START && trades < FILLER_MIN_TRADES) {
      const totalQty = lots.reduce((s, l) => s + l.qty, 0n);
      const remainingQty = totalQty - soldPlanned;
      if (remainingQty > 0n) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: remainingQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `x${orderSeq++}` });
        soldPlanned += remainingQty;
      } else {
        const avail = state.cash - plannedSpend;
        if (avail >= LOT) {
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: LOT, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `p${orderSeq++}` });
          plannedSpend += LOT;
        }
      }
    }

    return orders;
  },
});
