// Rotation bot for the stocks race: hello opens the universe, each batch
// carries one bar per symbol, and the reply carries the orders for that bar.
// A SPYX base leg is held for most of the window while a second leg rotates
// into whichever of NVDAX, QQQX, SPYX or TSLAX has the strongest trailing
// momentum, parking in cash when no symbol has positive momentum. A small
// SPYX pacer flips on a fixed schedule so the trade count clears the bar.
// Everything is deterministic: bar index only, no clock, no randomness.
import { runBars } from './vendor/makefun-bars.ts';
import type { OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const MIC = 1000000n;
const BASE_DOLLARS = 248n;
const LEG_DOLLARS = 392n;
const ENTRY_BAR = 14;
const EXIT_BAR = 1362;
const ROTATION_EXIT_BAR = 980;
const LOOKBACK = 164;
const REBALANCE_EVERY = 180;
const EDGE_BPS = 29;
const TAKE_PROFIT_BPS = 150;
const STOP_LOSS_BPS = -180;
const CASH_KEEP = 16n * MIC;
const PACER_DOLLARS = 6n;
const PACER_START = 120;
const PACER_FLIP = 45;
const PACER_RESERVE = 42n * MIC;
const PACER_UNTIL_TRADES = 26;
const PACER_LAST_BUY_BAR = 1300;
const BUY_SLIP_BPS = 60;
const SELL_SLIP_BPS = 120;

interface Lot {
  sym: string;
  qty: bigint;
  cost: bigint;
  pending: boolean;
}

const hist = new Map<string, number[]>();
for (const s of SYMS) hist.set(s, []);
const base: Lot = { sym: 'SPYX', qty: 0n, cost: 0n, pending: false };
const rot: Lot = { sym: '', qty: 0n, cost: 0n, pending: false };
const pacer: Lot = { sym: 'SPYX', qty: 0n, cost: 0n, pending: false };
let filledTrades = 0;
let orderSeq = 0;
let baseAttempted = false;
let nextRebalance = ENTRY_BAR;
let pendingTarget = '';
let pacerNext = PACER_START;

function lotFor(clientId: string): Lot | null {
  if (clientId.startsWith('b167-base-')) return base;
  if (clientId.startsWith('b167-rot-')) return rot;
  if (clientId.startsWith('b167-pacer-')) return pacer;
  return null;
}

function momentumBps(sym: string): number {
  const h = hist.get(sym) ?? [];
  const look = Math.min(LOOKBACK, h.length - 1);
  if (look < 10) return -100000;
  const now = h[h.length - 1] as number;
  const then = h[h.length - 1 - look] as number;
  if (!(then > 0) || !(now > 0)) return -100000;
  return Math.round((now / then - 1) * 10000);
}

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) {
      const lot = lotFor(f.client_id);
      if (lot !== null) lot.pending = false;
      if (f.status !== 'filled') {
        if (lot === base && f.side === 'buy') baseAttempted = false;
        if (lot === rot && f.side === 'buy' && pendingTarget === '') pendingTarget = f.symbol;
        continue;
      }
      filledTrades += 1;
      if (lot === null) continue;
      if (f.side === 'buy') {
        lot.sym = f.symbol;
        lot.qty += BigInt(f.qty);
        lot.cost += BigInt(f.notional_quote_units) + BigInt(f.fee_quote_units);
        if (lot === rot && pendingTarget === f.symbol) pendingTarget = '';
      } else {
        lot.qty -= BigInt(f.qty);
        if (lot.qty <= 0n) {
          lot.qty = 0n;
          lot.cost = 0n;
          if (lot === rot) lot.sym = '';
        }
      }
    }
    for (const s of SYMS) {
      const c = state.close(s);
      const h = hist.get(s) as number[];
      if (c !== null) h.push(Number(c));
      else if (h.length > 0) h.push(h[h.length - 1] as number);
    }
    const bar = batch.seq - state.warmupBars;
    if (bar < 0) return [];
    const orders: OrderInput[] = [];
    let cashAvail = state.cash - CASH_KEEP;
    const weightUsed = new Map<string, bigint>();

    const buy = (lot: Lot, kind: string, sym: string, dollars: bigint, reserve: bigint): boolean => {
      let amount = dollars * MIC;
      const room = state.weightRoom(sym) - (weightUsed.get(sym) ?? 0n);
      const cashCap = cashAvail - reserve;
      if (amount > room) amount = room;
      if (amount > cashCap) amount = cashCap;
      if (amount < 1n * MIC) return false;
      orderSeq += 1;
      orders.push({
        side: 'buy',
        symbol: sym,
        notional_quote_units: amount,
        max_slippage_bps: BUY_SLIP_BPS,
        client_id: `b167-${kind}-${bar}-${orderSeq}`,
      });
      cashAvail -= amount;
      weightUsed.set(sym, (weightUsed.get(sym) ?? 0n) + amount);
      lot.pending = true;
      return true;
    };

    const sellLot = (lot: Lot, kind: string): boolean => {
      if (lot.sym === '' || lot.qty <= 0n || lot.pending) return false;
      const held = state.positions.get(lot.sym)?.qty ?? 0n;
      const qty = lot.qty < held ? lot.qty : held;
      if (qty <= 0n) return false;
      orderSeq += 1;
      orders.push({
        side: 'sell',
        symbol: lot.sym,
        qty,
        max_slippage_bps: SELL_SLIP_BPS,
        client_id: `b167-${kind}-${bar}-${orderSeq}`,
      });
      lot.pending = true;
      return true;
    };

    if (bar >= EXIT_BAR) {
      sellLot(base, 'base');
      sellLot(rot, 'rot');
      sellLot(pacer, 'pacer');
      return orders;
    }

    if (bar >= ROTATION_EXIT_BAR) {
      pendingTarget = '';
      sellLot(rot, 'rot');
    } else if (rot.qty > 0n && !rot.pending && rot.cost > 0n) {
      const value = state.value(rot.sym, rot.qty);
      const gainBps = Number(((value - rot.cost) * 10000n) / rot.cost);
      if (gainBps >= TAKE_PROFIT_BPS || gainBps <= STOP_LOSS_BPS) sellLot(rot, 'rot');
    }

    if (bar >= ENTRY_BAR && !baseAttempted && base.qty === 0n && !base.pending) {
      if (buy(base, 'base', 'SPYX', BASE_DOLLARS, 0n)) baseAttempted = true;
    }

    if (pendingTarget !== '' && bar < ROTATION_EXIT_BAR && rot.qty === 0n && !rot.pending) {
      const target = pendingTarget;
      if (buy(rot, 'rot', target, LEG_DOLLARS, 0n)) pendingTarget = '';
    } else if (bar >= nextRebalance && bar < ROTATION_EXIT_BAR && !rot.pending) {
      let best = '';
      let bestMom = -100000;
      for (const s of SYMS) {
        const m = momentumBps(s);
        if (m > bestMom) {
          bestMom = m;
          best = s;
        }
      }
      while (nextRebalance <= bar) nextRebalance += REBALANCE_EVERY;
      if (bestMom <= 0) {
        sellLot(rot, 'rot');
      } else if (rot.qty === 0n) {
        if (!buy(rot, 'rot', best, LEG_DOLLARS, 0n)) pendingTarget = best;
      } else if (best !== rot.sym && bestMom > momentumBps(rot.sym) + EDGE_BPS) {
        if (sellLot(rot, 'rot')) pendingTarget = best;
      }
    }

    if (filledTrades < PACER_UNTIL_TRADES && bar >= pacerNext && bar >= PACER_START && !pacer.pending) {
      if (pacer.qty > 0n) {
        if (sellLot(pacer, 'pacer')) pacerNext = bar + PACER_FLIP;
      } else if (bar <= PACER_LAST_BUY_BAR && state.cash - PACER_DOLLARS * MIC >= PACER_RESERVE) {
        if (buy(pacer, 'pacer', 'SPYX', PACER_DOLLARS, PACER_RESERVE - CASH_KEEP)) {
          pacerNext = bar + PACER_FLIP;
        }
      }
    }

    return orders;
  },
});
