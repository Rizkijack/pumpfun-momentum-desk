// Pump.fun paper desk for the agent-fun/replay/v2 protocol.
//
// One shot per coin. A coin is entered while its curve is mature enough to
// trade but not yet crowded, and left on a fixed slot budget, a profit
// target, a stop, or as soon as its creator sells. Every decision is a pure
// function of the lines the harness sends: the hello line carries the run's
// seed and the market caps, each batch is one slot of chain events, and the
// orders decided in a reply fill two slots later. No clock, no randomness,
// no I/O beyond the protocol itself.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface DeskParams {
  /** Lamports aimed at per coin; the market's own cap can shrink it. */
  stakeLamports: bigint;
  /** Smallest buy worth its transaction fee. */
  minPieceLamports: bigint;
  /** A first buy is decided only in this age window of the coin's life. */
  minAgeSlots: number;
  maxAgeSlots: number;
  /** Real SOL reserve band at decision time. */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** The creator's create-slot buy, at most: a big one is a dump in waiting. */
  maxDevBuy: bigint;
  /** Distinct non-creator buyers in the flow window, at most. */
  maxWindowBuyers: number;
  /** Net SOL bought minus sold over the flow window, at least. */
  minNetFlow: bigint;
  /** Price over the create price, at most: do not chase a run-up. */
  maxRunupBps: bigint;
  flowWindowSlots: number;
  takeProfitBps: bigint;
  stopLossBps: bigint;
  maxHoldSlots: number;
  exitOnDevSell: boolean;
  /** Leave when the flow window's net falls to minus this many lamports. */
  exitNetFlow: bigint;
  slippageBps: number;
}

export const DEFAULT_DESK: DeskParams = {
  stakeLamports: 100_000_000n,
  minPieceLamports: 5_000_000n,
  minAgeSlots: 0,
  maxAgeSlots: 3,
  minRealSol: 2_000_000_000n,
  maxRealSol: 10_000_000_000n,
  maxDevBuy: 2_500_000_000n,
  maxWindowBuyers: 1,
  minNetFlow: -1_000_000_000_000n,
  maxRunupBps: 1_000_000n,
  flowWindowSlots: 10,
  takeProfitBps: 1_000n,
  stopLossBps: 800n,
  maxHoldSlots: 6,
  exitOnDevSell: true,
  exitNetFlow: 1_000_000_000_000n,
  slippageBps: 10_000,
};

/** Protocol fee (95 bps) plus creator fee (30 bps) on every curve trade. */
const CURVE_FEE_BPS = 125n;

interface TapeEntry {
  slot: number;
  delta: bigint;
  buyer: Pubkey | null;
}

interface Book {
  mint: Pubkey;
  creator: Pubkey;
  bornSlot: number;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  tape: TapeEntry[];
  entered: boolean;
  closed: boolean;
  complete: boolean;
}

interface Held {
  openSlot: number;
  txPaid: bigint;
}

/**
 * What selling `tokens` on a curve with reserves (vq, vt) pays after the
 * curve fees: the constant-product quote minus protocol and creator fee.
 */
export function quoteOut(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export class PaperDesk {
  readonly params: DeskParams;
  readonly books = new Map<Pubkey, Book>();
  readonly held = new Map<Pubkey, Held>();
  readonly leaving = new Set<Pubkey>();

  constructor(params: DeskParams = DEFAULT_DESK) {
    this.params = params;
  }

  /** One batch in, at most one reply's worth of orders out. */
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.absorb(batch);
    this.settle(state, batch);
    const orders: OrderInput[] = [];
    const room = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    this.planExits(state, batch, orders, room, tx);
    this.planEntries(state, orders, room, tx);
    return orders;
  }

  // ------------------------------------------------------------- bookkeeping

  private absorb(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        this.books.set(e.mint, {
          mint: e.mint,
          creator: e.creator,
          bornSlot: e.slot,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          tape: [],
          entered: false,
          closed: false,
          complete: false,
        });
        continue;
      }
      const b = this.books.get(e.mint);
      if (b === undefined) continue;
      if (e.event === 'CompleteEvent') {
        b.complete = true;
        b.closed = true;
        continue;
      }
      const sol = BigInt(e.sol_amount);
      const byCreator = e.user === b.creator;
      b.lastTradeSlot = e.slot;
      b.tape.push({
        slot: e.slot,
        delta: e.is_buy ? sol : -sol,
        buyer: e.is_buy && !byCreator ? e.user : null,
      });
      if (byCreator && e.is_buy && e.slot === b.bornSlot) b.devBuy += sol;
      if (byCreator && !e.is_buy) b.devSold = true;
    }
  }

  /** Fold this batch's fills into the held table. */
  private settle(state: BotState, batch: Batch): void {
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        // The harness closed the position itself (curve completed, replay ended).
        this.held.delete(f.mint);
        this.leaving.delete(f.mint);
        const b = this.books.get(f.mint);
        if (b !== undefined) b.closed = true;
        continue;
      }
      const b = this.books.get(f.mint);
      if (f.side === 'buy') {
        if (f.status === 'filled') this.held.set(f.mint, { openSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports) });
        else if (b !== undefined) b.entered = false; // rejected or failed: the coin may be tried again
        continue;
      }
      // A sell of ours resolved: either way the mint is no longer leaving.
      this.leaving.delete(f.mint);
      if (f.status === 'filled') {
        this.held.delete(f.mint);
        if (b !== undefined) b.closed = true;
      }
    }
  }

  // -------------------------------------------------------------- tape maths

  private prune(b: Book, slot: number): void {
    const oldest = slot - this.params.flowWindowSlots;
    let drop = 0;
    while (drop < b.tape.length && b.tape[drop]!.slot <= oldest) drop++;
    if (drop > 0) b.tape.splice(0, drop);
  }

  private netFlow(b: Book, slot: number): bigint {
    this.prune(b, slot);
    let net = 0n;
    for (const t of b.tape) net += t.delta;
    return net;
  }

  private windowBuyers(b: Book, slot: number): number {
    this.prune(b, slot);
    const seen = new Set<Pubkey>();
    for (const t of b.tape) if (t.buyer !== null) seen.add(t.buyer);
    return seen.size;
  }

  private pending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === side) return true;
    return false;
  }

  // ------------------------------------------------------------------ exits

  private planExits(state: BotState, batch: Batch, orders: OrderInput[], room: number, tx: bigint): void {
    const P = this.params;
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

    for (const [mint, pos] of state.positions) {
      if (orders.length >= room) break;
      if (this.leaving.has(mint)) continue;
      const b = this.books.get(mint);
      let h = this.held.get(mint);
      if (h === undefined) {
        h = { openSlot: state.slot, txPaid: tx };
        this.held.set(mint, h);
      }
      let mark = marks.get(mint);
      if (mark === undefined) {
        const c = state.curves.get(mint);
        if (c === undefined) continue;
        mark = { vq: c.virtual_quote_reserves, vt: c.virtual_token_reserves };
      }
      const worth = quoteOut(pos.token_amount, mark.vq, mark.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      let leave = false;
      if (basis > 0n) {
        const gain = ((worth - basis) * BPS) / basis;
        if (gain >= P.takeProfitBps) leave = true;
        if (gain <= -P.stopLossBps) leave = true;
      }
      if (state.slot - h.openSlot >= P.maxHoldSlots) leave = true;
      if (b !== undefined) {
        if (P.exitOnDevSell && b.devSold) leave = true;
        if (this.netFlow(b, state.slot) <= -P.exitNetFlow) leave = true;
      }
      if (!leave) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.slippageBps });
      this.leaving.add(mint);
      if (b !== undefined) b.closed = true;
    }
  }

  // ---------------------------------------------------------------- entries

  private planEntries(state: BotState, orders: OrderInput[], room: number, tx: bigint): void {
    const P = this.params;
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    const flow = new Map<Pubkey, bigint>();
    const picks: Book[] = [];

    for (const b of this.books.values()) {
      if (b.entered || b.closed || b.complete) continue;
      const age = state.slot - b.bornSlot;
      if (age > P.maxAgeSlots) {
        b.closed = true;
        continue;
      }
      if (age < P.minAgeSlots) continue;
      if (state.positions.has(b.mint) || this.pending(state, b.mint, 'buy')) continue;
      const curve = state.curves.get(b.mint);
      if (curve === undefined || curve.complete) continue;
      const rq = curve.real_quote_reserves;
      if (rq < P.minRealSol || rq > P.maxRealSol) continue;
      if (b.devSold || b.devBuy > P.maxDevBuy) {
        b.closed = true;
        continue;
      }
      const net = this.netFlow(b, state.slot);
      if (net < P.minNetFlow) continue;
      if (this.windowBuyers(b, state.slot) > P.maxWindowBuyers) continue;
      if (b.vq0 > 0n && b.vt0 > 0n) {
        const runup = (curve.virtual_quote_reserves * b.vt0 * BPS) / (curve.virtual_token_reserves * b.vq0);
        if (runup > P.maxRunupBps) continue;
      }
      flow.set(b.mint, net);
      picks.push(b);
    }

    // Strongest recent net flow first; ties go to the older coin, then the mint.
    picks.sort((x, y) => {
      const fx = flow.get(x.mint) ?? 0n;
      const fy = flow.get(y.mint) ?? 0n;
      if (fx !== fy) return fx > fy ? -1 : 1;
      if (x.bornSlot !== y.bornSlot) return x.bornSlot - y.bornSlot;
      return x.mint < y.mint ? -1 : x.mint > y.mint ? 1 : 0;
    });

    for (const b of picks) {
      if (orders.length >= room) break;
      if (open >= state.hello.caps.max_open_positions) break;
      const maxBuy = state.maxBuyLamports(b.mint);
      const want = P.stakeLamports < maxBuy ? P.stakeLamports : maxBuy;
      if (want < P.minPieceLamports) continue;
      if (free < want + tx) continue;
      orders.push({ side: 'buy', mint: b.mint, quote_lamports: want, max_slippage_bps: P.slippageBps });
      free -= want + tx;
      b.entered = true;
      open += 1;
    }
  }
}
