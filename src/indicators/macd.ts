import { Ema } from "./ta.js";
import type { Bar } from "./emaCross.js";

// ─── ta.macd(close, fast, slow, signal) ──────────────────────
// signal = ta.ema(macd) — Pine ข้ามค่า na ช่วงแรก → ป้อนเฉพาะค่าที่มีแล้ว

export interface MacdValue {
  macd: number;
  signal: number;
  hist: number;
}

export class Macd {
  private fast: Ema;
  private slow: Ema;
  private sig: Ema;

  constructor(fast: number, slow: number, signal: number) {
    this.fast = new Ema(fast);
    this.slow = new Ema(slow);
    this.sig = new Ema(signal);
  }

  update(src: number): MacdValue {
    const macd = this.fast.update(src) - this.slow.update(src);
    const signal = Number.isFinite(macd) ? this.sig.update(macd) : NaN;
    return { macd, signal, hist: macd - signal };
  }
}

const ok = (v: number) => Number.isFinite(v);

// ─── Trend จาก Signal Line ของ TF ใหญ่ ─────────────────────────
// Signal วิ่งขึ้น + อยู่เหนือ 0 = UP (LONG เท่านั้น)
// Signal วิ่งลง + อยู่ใต้ 0  = DOWN (SHORT เท่านั้น)
// นอกนั้น = NEUTRAL (ไม่เปิดไม้ใหม่)

export type MacdTrend = "UP" | "DOWN" | "NEUTRAL";

export class MacdTrendFilter {
  private macd: Macd;
  private prevSignal = NaN;

  constructor(fast: number, slow: number, signal: number) {
    this.macd = new Macd(fast, slow, signal);
  }

  update(bar: Bar): { trend: MacdTrend; value: MacdValue } {
    const value = this.macd.update(bar.close);
    const prev = this.prevSignal;
    this.prevSignal = value.signal;

    let trend: MacdTrend = "NEUTRAL";
    if (ok(value.signal) && ok(prev)) {
      if (value.signal > 0 && value.signal > prev) trend = "UP";
      else if (value.signal < 0 && value.signal < prev) trend = "DOWN";
    }
    return { trend, value };
  }
}

// ─── สัญญาณเข้า/ออกจาก TF เล็ก ─────────────────────────────────

export interface MacdSettings {
  macd_entry_fast: number;
  macd_entry_slow: number;
  macd_entry_signal: number;
  macd_hist_threshold: number;
  allow_long: boolean;
  allow_short: boolean;
}

export type MacdCloseReason = "macd_down_below_zero" | "macd_up_above_zero";

export interface MacdResult {
  buy: boolean;
  sell: boolean;
  closeLong: boolean;
  closeShort: boolean;
  closeLongReason?: MacdCloseReason;
  closeShortReason?: MacdCloseReason;
}

export interface MacdSnapshot {
  barTime: number | null;
  close: number | null;
  trend: MacdTrend;
  trendBarTime: number | null;
  trendMacd: number | null;
  trendSignal: number | null;
  trendHist: number | null;
  macd: number | null;
  signal: number | null;
  hist: number | null;
  threshold: number;
  longCount: number; // จำนวนไม้ LONG ที่ซ้อนอยู่ (ตาม engine)
  shortCount: number;
  entries: number; // นับรวมช่วง warm-up
  exits: number;
}

const num = (v: number | undefined) => (v !== undefined && ok(v) ? v : null);

export class MacdStrategy {
  private macd: Macd;
  private prev: MacdValue | null = null;
  private longCount = 0;
  private shortCount = 0;
  private entries = 0;
  private exits = 0;
  private snap: MacdSnapshot;

  constructor(private readonly s: MacdSettings) {
    this.macd = new Macd(s.macd_entry_fast, s.macd_entry_slow, s.macd_entry_signal);
    this.snap = this.buildSnapshot(null, null, "NEUTRAL", null, undefined);
  }

  // trendBarTime / trendValue ใช้แสดงผลเท่านั้น
  onBar(
    bar: Bar,
    trend: MacdTrend,
    trendInfo?: { barTime: number; value: MacdValue }
  ): MacdResult {
    const v = this.macd.update(bar.close);
    const p = this.prev;
    this.prev = v;
    const res: MacdResult = { buy: false, sell: false, closeLong: false, closeShort: false };

    if (p && ok(v.hist) && ok(p.hist)) {
      const thr = this.s.macd_hist_threshold;
      // ออก: MACD Line วิ่งลงใต้ 0 → ปิด LONG ทั้งหมด / วิ่งขึ้นเหนือ 0 → ปิด SHORT ทั้งหมด
      const longExit = v.macd < 0 && v.macd < p.macd;
      const shortExit = v.macd > 0 && v.macd > p.macd;

      if (longExit && this.longCount > 0) {
        res.closeLong = true;
        res.closeLongReason = "macd_down_below_zero";
        this.longCount = 0;
        this.exits++;
      }
      if (shortExit && this.shortCount > 0) {
        res.closeShort = true;
        res.closeShortReason = "macd_up_above_zero";
        this.shortCount = 0;
        this.exits++;
      }

      // เข้า: Histogram ตัดผ่าน ±threshold (แท่งก่อนยังไม่ถึง) + trend ตรงทิศ → ซ้อนไม้ได้
      if (this.s.allow_long && trend === "UP" && v.hist >= thr && p.hist < thr && !longExit) {
        res.buy = true;
        this.longCount++;
        this.entries++;
      }
      if (this.s.allow_short && trend === "DOWN" && v.hist <= -thr && p.hist > -thr && !shortExit) {
        res.sell = true;
        this.shortCount++;
        this.entries++;
      }
    }

    this.snap = this.buildSnapshot(bar, v, trend, trendInfo?.barTime ?? null, trendInfo?.value);
    return res;
  }

  // หลัง warm-up: ใช้ position จริงบน Binance แทน state จากการ replay
  syncPositions(hasLong: boolean, hasShort: boolean) {
    this.longCount = hasLong ? Math.max(this.longCount, 1) : 0;
    this.shortCount = hasShort ? Math.max(this.shortCount, 1) : 0;
    this.snap = { ...this.snap, longCount: this.longCount, shortCount: this.shortCount };
  }

  snapshot(): MacdSnapshot {
    return this.snap;
  }

  private buildSnapshot(
    bar: Bar | null,
    v: MacdValue | null,
    trend: MacdTrend,
    trendBarTime: number | null,
    tv: MacdValue | undefined
  ): MacdSnapshot {
    return {
      barTime: bar?.openTime ?? null,
      close: bar?.close ?? null,
      trend,
      trendBarTime,
      trendMacd: num(tv?.macd),
      trendSignal: num(tv?.signal),
      trendHist: num(tv?.hist),
      macd: num(v?.macd),
      signal: num(v?.signal),
      hist: num(v?.hist),
      threshold: this.s.macd_hist_threshold,
      longCount: this.longCount,
      shortCount: this.shortCount,
      entries: this.entries,
      exits: this.exits,
    };
  }
}
