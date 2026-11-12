// ─── Streaming indicators สำหรับ scalp engine (สูตรเดียวกับ Pine v5) ────────
// แยกจาก src/indicators/ta.ts เพื่อไม่ให้กระทบ parity ของ EMA engine — ใช้ primitive จากที่นั่นซ้ำ

import { Ema, Rma, Sma } from "../indicators/ta.js";

// ta.rsi: rma ของ gain / loss
export class Rsi {
  private up: Rma;
  private dn: Rma;
  private prev = NaN;
  constructor(len: number) {
    this.up = new Rma(len);
    this.dn = new Rma(len);
  }
  update(v: number): number {
    if (Number.isNaN(this.prev)) {
      this.prev = v;
      return NaN;
    }
    const ch = v - this.prev;
    this.prev = v;
    const u = this.up.update(Math.max(ch, 0));
    const d = this.dn.update(Math.max(-ch, 0));
    if (Number.isNaN(u) || Number.isNaN(d)) return NaN;
    return d === 0 ? 100 : u === 0 ? 0 : 100 - 100 / (1 + u / d);
  }
}

// ค่าสูงสุด / ต่ำสุดของ N ค่าล่าสุด
class Window {
  private buf: number[] = [];
  constructor(private readonly len: number) {}
  push(v: number) {
    this.buf.push(v);
    if (this.buf.length > this.len) this.buf.shift();
  }
  get full() {
    return this.buf.length === this.len;
  }
  get max() {
    return Math.max(...this.buf);
  }
  get min() {
    return Math.min(...this.buf);
  }
}

// Stochastic RSI (rsiLen, stochLen, smoothK, smoothD) = (14, 14, 3, 3)
export class StochRsi {
  private rsi: Rsi;
  private win: Window;
  private k: Sma;
  private d: Sma;
  constructor(rsiLen = 14, stochLen = 14, smoothK = 3, smoothD = 3) {
    this.rsi = new Rsi(rsiLen);
    this.win = new Window(stochLen);
    this.k = new Sma(smoothK);
    this.d = new Sma(smoothD);
  }
  update(v: number): { k: number; d: number } {
    const r = this.rsi.update(v);
    if (Number.isNaN(r)) return { k: NaN, d: NaN };
    this.win.push(r);
    if (!this.win.full) return { k: NaN, d: NaN };
    const hi = this.win.max, lo = this.win.min;
    const stoch = hi === lo ? 0 : ((r - lo) / (hi - lo)) * 100;
    const k = this.k.update(stoch);
    const d = Number.isNaN(k) ? NaN : this.d.update(k);
    return { k, d };
  }
}

// Bollinger Bands (ta.stdev = population stdev เหมือน Pine)
export class Bollinger {
  private buf: number[] = [];
  constructor(private readonly len = 20, private readonly mult = 2) {}
  update(v: number): { mid: number; upper: number; lower: number; width: number } {
    this.buf.push(v);
    if (this.buf.length > this.len) this.buf.shift();
    if (this.buf.length < this.len) return { mid: NaN, upper: NaN, lower: NaN, width: NaN };
    const mid = this.buf.reduce((a, b) => a + b, 0) / this.len;
    const sd = Math.sqrt(this.buf.reduce((a, b) => a + (b - mid) ** 2, 0) / this.len);
    const upper = mid + this.mult * sd, lower = mid - this.mult * sd;
    return { mid, upper, lower, width: mid ? (upper - lower) / mid : NaN };
  }
}

// ta.dmi → ADX (Wilder)
export class Adx {
  private tr: Rma;
  private plus: Rma;
  private minus: Rma;
  private adx: Rma;
  private prev: { h: number; l: number; c: number } | null = null;
  constructor(len = 14) {
    this.tr = new Rma(len);
    this.plus = new Rma(len);
    this.minus = new Rma(len);
    this.adx = new Rma(len);
  }
  update(h: number, l: number, c: number): number {
    const p = this.prev;
    this.prev = { h, l, c };
    if (!p) return NaN;
    const up = h - p.h, down = p.l - l;
    const tr = Math.max(h - l, Math.abs(h - p.c), Math.abs(l - p.c));
    const trS = this.tr.update(tr);
    const pS = this.plus.update(up > down && up > 0 ? up : 0);
    const mS = this.minus.update(down > up && down > 0 ? down : 0);
    if (Number.isNaN(trS) || trS === 0) return NaN;
    const pdi = (100 * pS) / trS, mdi = (100 * mS) / trS;
    const sum = pdi + mdi;
    return this.adx.update(sum === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / sum);
  }
}

// รวมแท่ง 1m เป็น timeframe ใหญ่ — callback เมื่อแท่งใหญ่ "ปิด" (แท่ง 1m สุดท้ายของช่วง)
export class TfAggregator {
  private start = NaN;
  private o = NaN;
  private h = NaN;
  private l = NaN;
  constructor(
    private readonly ms: number,
    private readonly onClose: (o: number, h: number, l: number, c: number) => void
  ) {}
  update(openTime: number, o: number, h: number, l: number, c: number) {
    const b = Math.floor(openTime / this.ms) * this.ms;
    if (b !== this.start) {
      this.start = b;
      this.o = o;
      this.h = h;
      this.l = l;
    } else {
      this.h = Math.max(this.h, h);
      this.l = Math.min(this.l, l);
    }
    if ((openTime + 60_000) % this.ms === 0) this.onClose(this.o, this.h, this.l, c);
  }
}

// Bias 15m: +1 = close > EMA slow และ EMA fast > EMA slow, −1 กลับด้าน, 0 = ไม่มีเทรนด์
export class TrendBias {
  private fast: Ema;
  private slow: Ema;
  value = 0;
  constructor(fastLen: number, slowLen: number) {
    this.fast = new Ema(fastLen);
    this.slow = new Ema(slowLen);
  }
  update(close: number) {
    const f = this.fast.update(close);
    const s = this.slow.update(close);
    if (Number.isNaN(s)) this.value = 0;
    else this.value = close > s && f > s ? 1 : close < s && f < s ? -1 : 0;
    return this.value;
  }
}

// percentile rank ของค่าปัจจุบันเทียบ N ค่าล่าสุด (0–100)
export class PercentRank {
  private buf: number[] = [];
  constructor(private readonly len: number) {}
  update(v: number): number {
    if (Number.isNaN(v)) return NaN;
    this.buf.push(v);
    if (this.buf.length > this.len) this.buf.shift();
    if (this.buf.length < this.len) return NaN;
    let below = 0;
    for (const x of this.buf) if (x < v) below++;
    return (below / (this.len - 1)) * 100;
  }
}
