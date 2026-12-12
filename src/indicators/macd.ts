import { Atr, Dmi, Ema, type DmiValue } from "./ta.js";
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
  macd_pyramid: boolean; // false = ถือฝั่งละไม้เดียว
  // ADX (ta.dmi บน TF เข้า): เข้าเฉพาะตอน trend แรงพอ
  use_adx: boolean;
  adx_len: number;
  adx_smooth: number;
  adx_min: number;
  adx_di_confirm: boolean; // LONG ต้อง +DI > -DI, SHORT ต้อง -DI > +DI
  // ATR SL/TP (คิดจาก ATR ของแท่งที่เข้า) — SL วางบน Binance, TP ปิดตอนแท่งปิด
  use_atr_sl: boolean;
  atr_len: number;
  atr_sl_mult: number;
  atr_tp_mult: number; // 0 = ไม่มี TP
  allow_long: boolean;
  allow_short: boolean;
}

export type MacdCloseReason = "macd_down_below_zero" | "macd_up_above_zero" | "atr_sl" | "atr_tp";

export interface MacdLevels {
  entry: number;
  sl: number;
  tp: number | null;
}

export interface MacdResult {
  buy: boolean;
  sell: boolean;
  closeLong: boolean;
  closeShort: boolean;
  closeLongReason?: MacdCloseReason;
  closeShortReason?: MacdCloseReason;
  // ราคาที่คาดว่าได้จริง (backtest): SL = ราคา stop (หรือ open ถ้า gap เลย), อื่นๆ = close
  closeLongPrice?: number;
  closeShortPrice?: number;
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
  adx: number | null;
  plusDi: number | null;
  minusDi: number | null;
  atr: number | null;
  long: MacdLevels | null;
  short: MacdLevels | null;
  longCount: number; // จำนวนไม้ LONG ที่ซ้อนอยู่ (ตาม engine)
  shortCount: number;
  entries: number; // นับรวมช่วง warm-up
  exits: number;
}

const num = (v: number | undefined) => (v !== undefined && ok(v) ? v : null);

export class MacdStrategy {
  private macd: Macd;
  private dmi: Dmi;
  private atr: Atr;
  private prev: MacdValue | null = null;
  private longCount = 0;
  private shortCount = 0;
  private long: MacdLevels | null = null;
  private short: MacdLevels | null = null;
  private entries = 0;
  private exits = 0;
  private snap: MacdSnapshot;

  private readonly s: MacdSettings;

  constructor(settings: MacdSettings) {
    // แถวที่ยังไม่ได้รัน sql/004 → คอลัมน์ใหม่เป็น undefined → ใช้พฤติกรรมเดิม
    const s = (this.s = {
      ...settings,
      macd_pyramid: settings.macd_pyramid ?? true,
      use_adx: settings.use_adx ?? false,
      adx_len: settings.adx_len ?? 14,
      adx_smooth: settings.adx_smooth ?? 14,
      adx_min: Number(settings.adx_min ?? 20),
      adx_di_confirm: settings.adx_di_confirm ?? true,
      use_atr_sl: settings.use_atr_sl ?? false,
      atr_len: settings.atr_len ?? 14,
      atr_sl_mult: Number(settings.atr_sl_mult ?? 2),
      atr_tp_mult: Number(settings.atr_tp_mult ?? 0),
    });
    this.macd = new Macd(s.macd_entry_fast, s.macd_entry_slow, s.macd_entry_signal);
    this.dmi = new Dmi(s.adx_len, s.adx_smooth);
    this.atr = new Atr(s.atr_len);
    this.snap = this.buildSnapshot(null, null, "NEUTRAL", null, undefined, { plus: NaN, minus: NaN, adx: NaN }, NaN);
  }

  // trendBarTime / trendValue ใช้แสดงผลเท่านั้น
  onBar(
    bar: Bar,
    trend: MacdTrend,
    trendInfo?: { barTime: number; value: MacdValue }
  ): MacdResult {
    const s = this.s;
    const v = this.macd.update(bar.close);
    const dmi = this.dmi.update(bar.high, bar.low, bar.close);
    const atr = this.atr.update(bar.high, bar.low, bar.close);
    const p = this.prev;
    this.prev = v;
    const res: MacdResult = { buy: false, sell: false, closeLong: false, closeShort: false };

    const closeLong = (reason: MacdCloseReason, price: number) => {
      res.closeLong = true;
      res.closeLongReason = reason;
      res.closeLongPrice = price;
      this.longCount = 0;
      this.long = null;
      this.exits++;
    };
    const closeShort = (reason: MacdCloseReason, price: number) => {
      res.closeShort = true;
      res.closeShortReason = reason;
      res.closeShortPrice = price;
      this.shortCount = 0;
      this.short = null;
      this.exits++;
    };

    // ① ATR SL / TP ของไม้ที่ถืออยู่ (levels ตั้งจากแท่งก่อนหน้า) — แท่งเดียวโดนทั้งคู่ = นับ SL
    const L = this.long;
    if (this.longCount > 0 && L) {
      if (bar.low <= L.sl) closeLong("atr_sl", Math.min(bar.open, L.sl));
      else if (L.tp !== null && bar.high >= L.tp) closeLong("atr_tp", bar.close);
    }
    const S = this.short;
    if (this.shortCount > 0 && S) {
      if (bar.high >= S.sl) closeShort("atr_sl", Math.max(bar.open, S.sl));
      else if (S.tp !== null && bar.low <= S.tp) closeShort("atr_tp", bar.close);
    }

    if (p && ok(v.hist) && ok(p.hist)) {
      const thr = s.macd_hist_threshold;
      // ② ออก: MACD Line วิ่งลงใต้ 0 → ปิด LONG ทั้งหมด / วิ่งขึ้นเหนือ 0 → ปิด SHORT ทั้งหมด
      const longExit = v.macd < 0 && v.macd < p.macd;
      const shortExit = v.macd > 0 && v.macd > p.macd;
      if (longExit && this.longCount > 0) closeLong("macd_down_below_zero", bar.close);
      if (shortExit && this.shortCount > 0) closeShort("macd_up_above_zero", bar.close);

      // ③ เข้า: Histogram ตัดผ่าน ±threshold (แท่งก่อนยังไม่ถึง) + trend ตรงทิศ + ADX + ATR พร้อม
      const adxReady = !s.use_adx || (ok(dmi.adx) && dmi.adx >= s.adx_min);
      const adxLong = adxReady && (!s.use_adx || !s.adx_di_confirm || dmi.plus > dmi.minus);
      const adxShort = adxReady && (!s.use_adx || !s.adx_di_confirm || dmi.minus > dmi.plus);
      const atrOk = !s.use_atr_sl || (ok(atr) && atr > 0);

      if (
        s.allow_long && trend === "UP" && v.hist >= thr && p.hist < thr && !longExit &&
        adxLong && atrOk && (s.macd_pyramid || this.longCount === 0)
      ) {
        res.buy = true;
        this.longCount++;
        this.entries++;
        // ซ้อนไม้: SL บน Binance เป็นแบบปิดทั้งฝั่ง → ใช้ levels ของไม้ล่าสุด
        this.long = s.use_atr_sl
          ? { entry: bar.close, sl: bar.close - s.atr_sl_mult * atr, tp: s.atr_tp_mult > 0 ? bar.close + s.atr_tp_mult * atr : null }
          : null;
      }
      if (
        s.allow_short && trend === "DOWN" && v.hist <= -thr && p.hist > -thr && !shortExit &&
        adxShort && atrOk && (s.macd_pyramid || this.shortCount === 0)
      ) {
        res.sell = true;
        this.shortCount++;
        this.entries++;
        this.short = s.use_atr_sl
          ? { entry: bar.close, sl: bar.close + s.atr_sl_mult * atr, tp: s.atr_tp_mult > 0 ? bar.close - s.atr_tp_mult * atr : null }
          : null;
      }
    }

    this.snap = this.buildSnapshot(bar, v, trend, trendInfo?.barTime ?? null, trendInfo?.value, dmi, atr);
    return res;
  }

  get levels() {
    return { long: this.long, short: this.short };
  }

  // หลัง warm-up: ใช้ position จริงบน Binance แทน state จากการ replay
  syncPositions(hasLong: boolean, hasShort: boolean) {
    this.longCount = hasLong ? Math.max(this.longCount, 1) : 0;
    this.shortCount = hasShort ? Math.max(this.shortCount, 1) : 0;
    if (!hasLong) this.long = null;
    if (!hasShort) this.short = null;
    this.snap = {
      ...this.snap,
      longCount: this.longCount,
      shortCount: this.shortCount,
      long: this.long,
      short: this.short,
    };
  }

  snapshot(): MacdSnapshot {
    return this.snap;
  }

  private buildSnapshot(
    bar: Bar | null,
    v: MacdValue | null,
    trend: MacdTrend,
    trendBarTime: number | null,
    tv: MacdValue | undefined,
    dmi: DmiValue,
    atr: number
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
      adx: num(dmi.adx),
      plusDi: num(dmi.plus),
      minusDi: num(dmi.minus),
      atr: num(atr),
      long: this.longCount > 0 ? this.long : null,
      short: this.shortCount > 0 ? this.short : null,
      longCount: this.longCount,
      shortCount: this.shortCount,
      entries: this.entries,
      exits: this.exits,
    };
  }
}
