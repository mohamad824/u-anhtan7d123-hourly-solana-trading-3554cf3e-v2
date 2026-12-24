import { createInterface } from 'node:readline';

const BPS = 10_000n;
const PREC = 1_000_000n;

const DONCHIAN = 20;
const RS_LOOKBACK = 24;
const ATR_PERIOD = 14;
const TRAIL_ATR_MULT = 2;
const TRAIL_FLOOR_BPS = 500n;
const HARD_STOP_BPS = 1000n;
const COOLDOWN_BARS = 24;
const MAX_POSITIONS = 3;
const SLIPPAGE_BPS = 100;
const DRAWDOWN_HALT_BPS = 600n;
const MIN_HISTORY = 25;
const DEFAULT_WEIGHT_CAP_BPS = 2000;
const WEIGHT_CAP_NUM = 3;
const WEIGHT_CAP_DEN = 4;

interface HelloSymbol { symbol: string; mint: string; price_scale: number; qty_scale: number }
interface HelloCaps { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number; shorts: boolean; leverage: boolean }
interface HelloFees { fee_bps: number; slippage_bps: number; min_notional_quote_units: string }
interface HelloCapital { quote: string; quote_scale: number; quote_units: string }
interface Hello { type: string; protocol: string; seed: string; symbols: HelloSymbol[]; capital: HelloCapital; bar_interval: string; first_close_ms: number; caps: HelloCaps; fees: HelloFees; latency_bars: number; warmup_bars?: number }
interface Bar { symbol: string; t: number; o: string; h: string; l: string; c: string; v: string | null; o_depth: string[]; c_depth: string[] }
interface Fill { client_id: string; symbol: string; side: string; status: string; reason: string | null; decided_bar: number; fill_bar: number; price: string; qty: string; notional_quote_units: string; fee_quote_units: string }
interface Account { cash_quote_units: string; positions: { symbol: string; qty: string; cost_quote_units: string }[]; equity_quote_units: string }
interface Batch { type: string; seq: number; t: number; bars: Bar[]; fills: Fill[]; account: Account }
interface Done { type: string; seq: number; reason: string; account: Account }
interface Order { side: 'buy' | 'sell'; client_id: string; symbol: string; notional_quote_units?: string; qty?: string; max_slippage_bps: number }

interface BarHist { c: bigint[]; h: bigint[]; l: bigint[] }
interface PosState { qty: bigint; entryPrice: bigint; highWater: bigint }

class Bot {
  hello: Hello | null = null;
  seq = -1;
  cash = 0n;
  equity = 0n;
  peakEquity = 0n;
  history = new Map<string, BarHist>();
  positions = new Map<string, PosState>();
  cooldownUntil = new Map<string, number>();
  orderCounter = 0;
  weightCapBps = 0;
  minNotional = 0n;
  maxOrdersPerBar = 0;
  maxOpenPositions = 0;

  onHello(h: Hello): void {
    this.hello = h;
    this.cash = BigInt(h.capital.quote_units);
    this.equity = this.cash;
    this.peakEquity = this.cash;
    const capW = Math.floor(h.caps.max_weight_bps * WEIGHT_CAP_NUM / WEIGHT_CAP_DEN);
    let wc = capW < 100 ? 100 : capW;
    if (wc > DEFAULT_WEIGHT_CAP_BPS) wc = DEFAULT_WEIGHT_CAP_BPS;
    this.weightCapBps = wc;
    this.minNotional = BigInt(h.fees.min_notional_quote_units);
    this.maxOrdersPerBar = h.caps.max_orders_per_bar;
    this.maxOpenPositions = Math.min(MAX_POSITIONS, h.caps.max_open_positions);
  }

  onDone(_d: Done): void {}

  private pushBar(bar: Bar): void {
    let hist = this.history.get(bar.symbol);
    if (!hist) { hist = { c: [], h: [], l: [] }; this.history.set(bar.symbol, hist); }
    hist.c.push(BigInt(bar.c));
    hist.h.push(BigInt(bar.h));
    hist.l.push(BigInt(bar.l));
  }

  private atr(hist: BarHist, period: number): bigint {
    const c = hist.c, h = hist.h, l = hist.l;
    const n = c.length;
    let sum = 0n;
    let count = 0n;
    const start = n - period;
    for (let i = start; i < n; i++) {
      if (i < 1) continue;
      let tr = h[i] - l[i];
      let d2 = h[i] - c[i - 1]; if (d2 < 0n) d2 = -d2;
      if (d2 > tr) tr = d2;
      let d3 = l[i] - c[i - 1]; if (d3 < 0n) d3 = -d3;
      if (d3 > tr) tr = d3;
      sum += tr;
      count += 1n;
    }
    return count === 0n ? 0n : sum / count;
  }

  private maxHigh(hist: BarHist, lookback: number): bigint {
    const h = hist.h;
    const n = h.length;
    if (n < 2) return 0n;
    let m = h[n - 2];
    const start = n - 1 - lookback;
    for (let i = n - 3; i >= start; i--) { if (h[i] > m) m = h[i]; }
    return m;
  }

  private minLow(hist: BarHist, lookback: number): bigint {
    const l = hist.l;
    const n = l.length;
    if (n < 2) return 0n;
    let m = l[n - 2];
    const start = n - 1 - lookback;
    for (let i = n - 3; i >= start; i--) { if (l[i] < m) m = l[i]; }
    return m;
  }

  private cmpRS(a: string, b: string): number {
    const ha = this.history.get(a)!;
    const hb = this.history.get(b)!;
    const ca = ha.c[ha.c.length - 1];
    const cpa = ha.c[ha.c.length - 1 - RS_LOOKBACK];
    const cb = hb.c[hb.c.length - 1];
    const cpb = hb.c[hb.c.length - 1 - RS_LOOKBACK];
    const lhs = ca * cpb;
    const rhs = cb * cpa;
    if (lhs > rhs) return -1;
    if (lhs < rhs) return 1;
    return 0;
  }

  private nextClientId(): string {
    return 'b' + String(++this.orderCounter);
  }

  onBatch(batch: Batch): Order[] {
    const h = this.hello!;
    this.seq = batch.seq;
    for (const bar of batch.bars) this.pushBar(bar);

    const warmingUp = h.warmup_bars !== undefined && h.warmup_bars > 0 && this.seq < h.warmup_bars;

    this.cash = BigInt(batch.account.cash_quote_units);
    this.equity = BigInt(batch.account.equity_quote_units);
    if (this.equity > this.peakEquity) this.peakEquity = this.equity;

    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        this.positions.set(f.symbol, { qty: BigInt(f.qty), entryPrice: BigInt(f.price), highWater: BigInt(f.price) });
      } else {
        this.positions.delete(f.symbol);
        this.cooldownUntil.set(f.symbol, this.seq + COOLDOWN_BARS);
      }
    }

    const sells: Order[] = [];
    const held = Array.from(this.positions.keys()).sort();
    for (const sym of held) {
      const pos = this.positions.get(sym)!;
      const hist = this.history.get(sym);
      if (!hist || hist.c.length < 2) continue;
      const close = hist.c[hist.c.length - 1];
      let hit = false;
      if (close <= pos.entryPrice * (BPS - HARD_STOP_BPS) / BPS) hit = true;
      if (!hit) {
        if (close > pos.highWater) pos.highWater = close;
        const atrVal = this.atr(hist, ATR_PERIOD);
        let trailBps = BigInt(TRAIL_ATR_MULT) * atrVal * BPS / close;
        if (trailBps < TRAIL_FLOOR_BPS) trailBps = TRAIL_FLOOR_BPS;
        if (close <= pos.highWater * (BPS - trailBps) / BPS) hit = true;
      }
      if (!hit) {
        const priorLow = this.minLow(hist, DONCHIAN);
        if (priorLow > 0n && close < priorLow) hit = true;
      }
      if (hit) sells.push({ side: 'sell', client_id: this.nextClientId(), symbol: sym, qty: pos.qty.toString(), max_slippage_bps: SLIPPAGE_BPS });
    }

    const buys: Order[] = [];
    const drawdownHalt = this.equity * 100n < this.peakEquity * (BPS - DRAWDOWN_HALT_BPS);
    if (!warmingUp && !drawdownHalt) {
      const slots = this.maxOpenPositions - this.positions.size;
      if (slots > 0) {
        const cands: string[] = [];
        for (const s of h.symbols) {
          const sym = s.symbol;
          if (this.positions.has(sym)) continue;
          const cu = this.cooldownUntil.get(sym);
          if (cu !== undefined && this.seq < cu) continue;
          const hist = this.history.get(sym);
          if (!hist || hist.c.length < MIN_HISTORY) continue;
          const close = hist.c[hist.c.length - 1];
          const priorHigh = this.maxHigh(hist, DONCHIAN);
          const rsBasis = hist.c[hist.c.length - 1 - RS_LOOKBACK];
          if (!(close > priorHigh) || !(close > rsBasis)) continue;
          cands.push(sym);
        }
        cands.sort((a, b) => { const r = this.cmpRS(a, b); if (r !== 0) return r; return a < b ? -1 : a > b ? 1 : 0; });

        const budgetBps = this.weightCapBps * Math.min(slots, this.maxOpenPositions);
        let invVolSum = 0n;
        const invVol = new Map<string, bigint>();
        for (const sym of cands) {
          const hist = this.history.get(sym)!;
          const atrVal = this.atr(hist, ATR_PERIOD);
          const iv = atrVal === 0n ? 0n : hist.c[hist.c.length - 1] * PREC / atrVal;
          invVol.set(sym, iv);
          invVolSum += iv;
        }
        let remainingCash = this.cash;
        let placed = 0;
        for (const sym of cands) {
          if (placed >= slots) break;
          if (remainingCash <= 0n) break;
          const iv = invVol.get(sym)!;
          if (iv === 0n || invVolSum === 0n) continue;
          let rawBps = budgetBps * iv / invVolSum;
          if (rawBps > this.weightCapBps) rawBps = this.weightCapBps;
          if (rawBps <= 0) continue;
          const notional = this.equity * BigInt(rawBps) / BPS;
          if (notional < this.minNotional) continue;
          if (notional > remainingCash) continue;
          buys.push({ side: 'buy', client_id: this.nextClientId(), symbol: sym, notional_quote_units: notional.toString(), max_slippage_bps: SLIPPAGE_BPS });
          remainingCash -= notional;
          placed += 1;
        }
      }
    }

    const orders: Order[] = [];
    const cap = this.maxOrdersPerBar;
    for (const s of sells) { if (orders.length < cap) orders.push(s); }
    for (const b of buys) { if (orders.length < cap) orders.push(b); }
    return orders;
  }
}

async function main(): Promise<void> {
  const bot = new Bot();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let helloSeen = false;
  try {
    for await (const line of rl) {
      if (line.trim() === '') continue;
      let msg: unknown;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) continue;
      const m = msg as Record<string, unknown>;
      const type = m.type;
      if (type === 'hello') {
        if (helloSeen) continue;
        helloSeen = true;
        bot.onHello(m as Hello);
      } else if (type === 'batch') {
        if (!helloSeen) continue;
        let orders: Order[];
        try { orders = bot.onBatch(m as Batch); } catch (err) {
          console.error(String(err));
          orders = [];
        }
        await emit({ type: 'reply', seq: (m as Batch).seq, orders });
      } else if (type === 'done') {
        if (!helloSeen) continue;
        try { bot.onDone(m as Done); } catch { /* ignore */ }
        break;
      }
    }
  } finally {
    rl.close();
  }
}

function emit(obj: unknown): Promise<void> {
  const text = JSON.stringify(obj);
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(text + '\n', err => (err ? reject(err) : resolve()));
  });
}

main().catch(err => { console.error(String(err)); process.exit(1); });
