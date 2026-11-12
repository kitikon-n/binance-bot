// ─── 1m Session Scalp strategy ────────────────────────────────────────
// กฎจาก skill binance-1m-scalping:
//   A — Trend Pullback            (หมวด 5)    B — VWAP Mean Reversion (หมวด 5)
//   C — Squeeze Breakout + Volume (หมวด 5)    D — Opening Range Breakout (หมวด 13.4)
//   E — Session Sweep & Reversal  (หมวด 13.4) F — Session Continuation (หมวด 13.4)
//   ตัวกรองตามลำดับความสำคัญ (หมวด 0.5): hard stop → เวลาห้ามเข้า → setup → ต้นทุน
// รับเฉพาะแท่ง 1m ที่ "ปิดแล้ว" ทีละแท่ง — ใช้ตัวเดียวกันทั้ง live engine และ backtest
// ทุก setup เข้าได้เฉพาะในหน้าต่าง session ที่เปิดใช้ และถือได้ทีละ 1 position

import { Atr, Ema, Sma } from "../indicators/ta.js";
import type { Bar, Levels } from "../indicators/emaCross.js";
import { Adx, Bollinger, PercentRank, Rsi, StochRsi, TfAggregator, TrendBias } from "./indicators.js";
import { DAY_MS, MIN_MS, fmtBkk, isNyseHoliday, minutesToFunding, sessionsForDay, type SessionName } from "./sessions.js";
import type { ScalpSettings } from "./settings.js";

export type Setup = "pullback" | "meanrev" | "squeeze" | "orb" | "sweep" | "cont";
export const SETUP_LABEL: Record<Setup, string> = {
  pullback: "A pullback",
  meanrev: "B meanrev",
  squeeze: "C squeeze",
  orb: "D orb",
  sweep: "E sweep",
  cont: "F cont",
};
export type ExitReason = "sl" | "tp" | "invalid" | "time";
type Side = "long" | "short";

// เงื่อนไข invalidate ของแต่ละ setup (ปิดก่อนถึง SL)
type Invalidation =
  | { kind: "ema50" } // A / F: แท่งปิดผ่าน EMA50 ฝั่งตรงข้าม
  | { kind: "meanrev"; outside: number } // B: ADX พุ่ง หรือปิดนอก BB ต่อเนื่อง 2 แท่ง
  | { kind: "box"; level: number } // C: ปิดกลับเข้ากรอบ squeeze
  | { kind: "none" };

interface Position {
  side: Side;
  setup: Setup;
  session: SessionName;
  entry: number;
  sl: number;
  tp: number;
  risk: number; // ระยะ stop เป็นหน่วยราคา (1R)
  entryBar: number; // openTime ของแท่งที่เข้า
  windowEnd: number;
  inv: Invalidation;
}

interface SweepState {
  active: boolean;
  done: boolean;
  bars: number;
  extreme: number;
}

interface SessionState {
  name: SessionName;
  open: number;
  orEnd: number;
  windowEnd: number;
  orHigh: number;
  orLow: number;
  pv: number; // session-anchored VWAP
  vv: number;
  orbLongDone: boolean;
  orbShortDone: boolean;
  sweepHigh: SweepState; // เจาะ high → short
  sweepLow: SweepState; // เจาะ low → long
  trades: number;
  r: number;
  reported: Set<string>; // กัน blocked reason ซ้ำใน session เดียว
}

export interface ClosedTrade {
  side: Side;
  setup: Setup;
  session: SessionName;
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  sl: number;
  tp: number;
  reason: ExitReason;
  r: number; // หลังหัก fee + slippage
}

export interface ScalpResult {
  buy: boolean;
  sell: boolean;
  closeLong: boolean;
  closeShort: boolean;
  closeLongReason?: ExitReason;
  closeShortReason?: ExitReason;
  entry?: { setup: Setup; session: SessionName };
  exitTrade?: ClosedTrade;
  blocked: string[];
}

export interface ScalpSnapshot {
  barTime: number | null;
  close: number | null;
  vwap: number | null;
  atrPct: number | null;
  atr5: number | null;
  bePct: number;
  bias15: number;
  adx: number | null;
  rsi: number | null;
  stochK: number | null;
  squeeze: { bars: number; boxHigh: number | null; boxLow: number | null };
  londonTrend: number;
  ranges: { asiaHigh: number | null; asiaLow: number | null; londonHigh: number | null; londonLow: number | null };
  sessions: {
    name: SessionName;
    openBkk: string;
    endBkk: string;
    phase: "รอเปิด" | "OR" | "เทรด" | "จบ";
    orHigh: number | null;
    orLow: number | null;
    trades: number;
    r: number;
  }[];
  dailyR: number;
  consecLosses: number;
  position: (Levels & { side: Side; setup: Setup; session: SessionName }) | null;
  stats: { n: number; wins: number; totalR: number };
}

interface Ctx {
  bar: Bar;
  now: number;
  atr: number;
  vwap: number;
  volAvg: number;
}

interface Candidate {
  side: Side;
  setup: Setup;
  entry: number;
  sl: number;
  tp: number;
  why: string[]; // เหตุผลที่ setup ไม่ผ่าน (ส่งต่อให้ tryEnter รวมกับตัวกรองอื่น)
  inv: Invalidation;
  onEnter?: () => void;
}

const num = (v: number) => (Number.isFinite(v) ? v : null);
const newSweep = (): SweepState => ({ active: false, done: false, bars: 0, extreme: NaN });

// เก็บค่าย้อนหลังแบบ index ตรง (ago = 0 คือแท่งล่าสุด)
class Series {
  private buf: number[] = [];
  constructor(private readonly max: number) {}
  push(v: number) {
    this.buf.push(v);
    if (this.buf.length > this.max) this.buf.shift();
  }
  get(ago: number) {
    const i = this.buf.length - 1 - ago;
    return i >= 0 ? this.buf[i] : NaN;
  }
  get length() {
    return this.buf.length;
  }
}

export class ScalpStrategy {
  // indicators 1m
  private atr: Atr;
  private volSma: Sma;
  private ema21 = new Ema(21);
  private ema50 = new Ema(50);
  private rsiInd = new Rsi(14);
  private stoch = new StochRsi(14, 14, 3, 3);
  private bb = new Bollinger(20, 2);
  private adxInd = new Adx(14);
  private bbRank: PercentRank;
  // higher timeframes (รวมจาก 1m)
  private atr5Ind = new Atr(14);
  private atr5 = NaN;
  private agg5: TfAggregator;
  private bias: TrendBias;
  private agg15: TfAggregator;

  // history
  private i = 0; // ลำดับแท่ง
  private hLow: Series;
  private hHigh: Series;
  private hClose: Series;
  private hRsi: Series;
  private hBbLo: Series;
  private hBbHi: Series;
  private prevK = NaN;
  private prevD = NaN;
  private stochUpAt = -Infinity;
  private stochDnAt = -Infinity;
  private usedStochUp = -Infinity;
  private usedStochDn = -Infinity;
  private usedMrLow = NaN;
  private usedMrHigh = NaN;
  // squeeze (C)
  private sqCount = 0;
  private sqHi = NaN;
  private sqLo = NaN;
  private box: { hi: number; lo: number; lastSq: number } | null = null;
  // ค่าปัจจุบันไว้ใช้ใน setup / snapshot
  private cur = { ema21: NaN, ema50: NaN, rsi: NaN, k: NaN, d: NaN, bbMid: NaN, bbUp: NaN, bbLo: NaN, adx: NaN };

  // day state
  private dayStart = NaN;
  private londonOpen = NaN;
  private nyOpen = NaN;
  private holiday = false;
  private pv = 0;
  private vv = 0;
  private asiaHigh = NaN;
  private asiaLow = NaN;
  private londonHigh = NaN;
  private londonLow = NaN;
  private londonFirst = NaN; // ราคาเปิดแท่งแรกของ London
  private londonLast = NaN; // ราคาปิดแท่งสุดท้ายก่อน NY
  private sessions: SessionState[] = [];
  private dailyR = 0;
  private consecLosses = 0;

  private pos: Position | null = null;
  private newsMs: number[];
  private stats = { n: 0, wins: 0, totalR: 0 };
  private snap: ScalpSnapshot;

  readonly bePct: number; // breakeven move % = fee ไป-กลับ + slippage
  readonly trades: ClosedTrade[] = [];

  constructor(
    private readonly s: ScalpSettings,
    private readonly opts: { recordTrades?: boolean } = {}
  ) {
    this.atr = new Atr(s.atr_len);
    this.volSma = new Sma(s.vol_len);
    this.bbRank = new PercentRank(s.sq_lookback);
    this.agg5 = new TfAggregator(5 * MIN_MS, (_o, h, l, c) => {
      this.atr5 = this.atr5Ind.update(h, l, c);
    });
    this.bias = new TrendBias(s.bias_ema_fast, s.bias_ema_slow);
    this.agg15 = new TfAggregator(15 * MIN_MS, (_o, _h, _l, c) => this.bias.update(c));
    const histLen = Math.max(s.div_lookback, s.pb_touch_bars, 5) + 5;
    this.hLow = new Series(histLen);
    this.hHigh = new Series(histLen);
    this.hClose = new Series(histLen);
    this.hRsi = new Series(histLen);
    this.hBbLo = new Series(histLen);
    this.hBbHi = new Series(histLen);
    this.bePct = 2 * s.fee_pct + s.slippage_pct;
    this.newsMs = s.news_times.map((t) => Date.parse(t)).filter((t) => Number.isFinite(t));
    this.snap = this.buildSnapshot(null, NaN, NaN);
  }

  onBar(bar: Bar): ScalpResult {
    const s = this.s;
    const res: ScalpResult = { buy: false, sell: false, closeLong: false, closeShort: false, blocked: [] };
    const t = bar.openTime;
    const now = bar.closeTime + 1; // เวลาที่ order จะถูกส่งจริง (แท่งปิด)

    const day = Math.floor(t / DAY_MS) * DAY_MS;
    if (day !== this.dayStart) this.newDay(day);

    // ── indicators ──
    this.i++;
    const atr = this.atr.update(bar.high, bar.low, bar.close);
    const volAvg = this.volSma.update(bar.volume);
    this.agg5.update(t, bar.open, bar.high, bar.low, bar.close);
    this.agg15.update(t, bar.open, bar.high, bar.low, bar.close);
    const c = this.cur;
    c.ema21 = this.ema21.update(bar.close);
    c.ema50 = this.ema50.update(bar.close);
    c.rsi = this.rsiInd.update(bar.close);
    const st = this.stoch.update(bar.close);
    c.k = st.k;
    c.d = st.d;
    if (this.prevK <= this.prevD && c.k > c.d && this.prevK <= s.stoch_zone) this.stochUpAt = this.i;
    if (this.prevK >= this.prevD && c.k < c.d && this.prevK >= 100 - s.stoch_zone) this.stochDnAt = this.i;
    this.prevK = c.k;
    this.prevD = c.d;
    const band = this.bb.update(bar.close);
    c.bbMid = band.mid;
    c.bbUp = band.upper;
    c.bbLo = band.lower;
    c.adx = this.adxInd.update(bar.high, bar.low, bar.close);
    const rank = this.bbRank.update(band.width);
    this.hLow.push(bar.low);
    this.hHigh.push(bar.high);
    this.hClose.push(bar.close);
    this.hRsi.push(c.rsi);
    this.hBbLo.push(band.lower);
    this.hBbHi.push(band.upper);

    const typical = (bar.high + bar.low + bar.close) / 3;
    this.pv += typical * bar.volume;
    this.vv += bar.volume;
    const dayVwap = this.vv > 0 ? this.pv / this.vv : bar.close;

    // ── ranges ──
    if (t < this.londonOpen) {
      this.asiaHigh = Number.isNaN(this.asiaHigh) ? bar.high : Math.max(this.asiaHigh, bar.high);
      this.asiaLow = Number.isNaN(this.asiaLow) ? bar.low : Math.min(this.asiaLow, bar.low);
    } else if (t < this.nyOpen) {
      this.londonHigh = Number.isNaN(this.londonHigh) ? bar.high : Math.max(this.londonHigh, bar.high);
      this.londonLow = Number.isNaN(this.londonLow) ? bar.low : Math.min(this.londonLow, bar.low);
      if (Number.isNaN(this.londonFirst)) this.londonFirst = bar.open;
      this.londonLast = bar.close;
    }
    for (const ss of this.sessions) {
      if (t >= ss.open) {
        ss.pv += typical * bar.volume;
        ss.vv += bar.volume;
      }
      if (t >= ss.open && t < ss.orEnd) {
        ss.orHigh = Number.isNaN(ss.orHigh) ? bar.high : Math.max(ss.orHigh, bar.high);
        ss.orLow = Number.isNaN(ss.orLow) ? bar.low : Math.min(ss.orLow, bar.low);
      }
    }

    // ── exit ──
    let exited = false;
    const p = this.pos;
    if (p && t > p.entryBar) {
      const reason = this.exitReason(p, bar, now);
      if (reason) {
        const exit = reason === "sl" ? p.sl : bar.close; // SL วางบน Binance → fill ที่ระดับ SL
        const trade = this.closePosition(p, exit, t, reason);
        exited = true;
        res.exitTrade = trade;
        if (p.side === "long") {
          res.closeLong = true;
          res.closeLongReason = reason;
        } else {
          res.closeShort = true;
          res.closeShortReason = reason;
        }
      }
    }

    // ── entry ──
    const boxBefore = this.box; // กรอบ squeeze จากแท่งก่อนหน้า (ไม่รวมแท่งนี้)
    for (const ss of this.sessions) {
      if (t < ss.open || now >= ss.windowEnd) continue;
      const vwap = s.vwap_anchor === "session" && ss.vv > 0 ? ss.pv / ss.vv : dayVwap;
      const ctx: Ctx = { bar, now, atr, vwap, volAvg };

      // sweep ต้องเดิน state ทุกแท่งในหน้าต่าง แม้มี position อยู่
      const sweepCands = s.use_sweep ? this.sweepCandidates(ss, ctx) : [];
      if (this.pos || exited) continue;

      // ลำดับ: E → D → F → A → C → B (setup เฉพาะ session ก่อน แล้วค่อย setup ทั่วไป)
      const cands: Candidate[] = [...sweepCands];
      if (s.use_orb) cands.push(...this.orbCandidates(ss, ctx));
      if (s.use_continuation && ss.name === "NY") cands.push(...this.pullbackCandidates(ctx, "cont", this.londonTrend(), ss));
      if (s.use_pullback) cands.push(...this.pullbackCandidates(ctx, "pullback", this.bias.value, ss));
      if (s.use_squeeze) cands.push(...this.squeezeCandidates(ctx, boxBefore));
      if (s.use_meanrev) cands.push(...this.meanrevCandidates(ctx));

      for (const cd of cands) {
        if (this.tryEnter(cd, ss, ctx, res)) {
          cd.onEnter?.();
          break;
        }
      }
    }

    this.updateSqueeze(bar, rank);
    this.snap = this.buildSnapshot(bar, dayVwap, atr);
    return res;
  }

  private exitReason(p: Position, bar: Bar, now: number): ExitReason | null {
    const long = p.side === "long";
    if (long ? bar.low <= p.sl : bar.high >= p.sl) return "sl"; // แตะทั้ง SL/TP ในแท่งเดียว → ถือว่า SL
    if (long ? bar.high >= p.tp : bar.low <= p.tp) return "tp"; // engine ปิด MARKET ตอนแท่งปิด
    const c = this.cur;
    const inv = p.inv;
    if (inv.kind === "ema50" && (long ? bar.close < c.ema50 : bar.close > c.ema50)) return "invalid";
    if (inv.kind === "box" && (long ? bar.close < inv.level : bar.close > inv.level)) return "invalid";
    if (inv.kind === "meanrev") {
      const outside = long ? bar.close < c.bbLo : bar.close > c.bbUp;
      inv.outside = outside ? inv.outside + 1 : 0;
      if (c.adx > this.s.mr_adx_exit || inv.outside >= 2) return "invalid";
    }
    if (now >= p.windowEnd) return "time";
    return null;
  }

  // ─── Setup D: Opening Range Breakout ──────────────────────
  private orbCandidates(ss: SessionState, c: Ctx): Candidate[] {
    const s = this.s;
    const { bar } = c;
    if (bar.openTime < ss.orEnd || Number.isNaN(ss.orHigh)) return [];
    const width = ss.orHigh - ss.orLow;
    const mid = (ss.orHigh + ss.orLow) / 2;
    const widthPct = (width / mid) * 100;

    const why: string[] = [];
    if (widthPct < this.bePct * s.min_or_be_mult) why.push(`OR แคบ ${widthPct.toFixed(3)}% < ${s.min_or_be_mult}× breakeven`);
    if (Number.isNaN(this.atr5)) why.push("ATR 5m ยังไม่พร้อม");
    else if (width > this.atr5 * s.max_or_atr5_mult) why.push(`OR กว้างเกิน ${s.max_or_atr5_mult}× ATR(5m)`);
    if (!(bar.volume >= c.volAvg * s.vol_mult)) why.push(`volume < ${s.vol_mult}× MA`);

    if (!ss.orbLongDone && bar.close > ss.orHigh) {
      const w = [...why];
      if (s.use_vwap && !(bar.close > c.vwap)) w.push("ราคาใต้ VWAP");
      if (s.use_bias && this.bias.value !== 1) w.push("bias 15m ไม่ใช่ขาขึ้น");
      return [{
        side: "long", setup: "orb", entry: bar.close, sl: s.orb_stop === "mid" ? mid : ss.orLow,
        tp: bar.close + width * s.orb_target_mult, why: w, inv: { kind: "none" }, onEnter: () => (ss.orbLongDone = true),
      }];
    }
    if (!ss.orbShortDone && bar.close < ss.orLow) {
      const w = [...why];
      if (s.use_vwap && !(bar.close < c.vwap)) w.push("ราคาเหนือ VWAP");
      if (s.use_bias && this.bias.value !== -1) w.push("bias 15m ไม่ใช่ขาลง");
      return [{
        side: "short", setup: "orb", entry: bar.close, sl: s.orb_stop === "mid" ? mid : ss.orHigh,
        tp: bar.close - width * s.orb_target_mult, why: w, inv: { kind: "none" }, onEnter: () => (ss.orbShortDone = true),
      }];
    }
    return [];
  }

  // ─── Setup E: Session Sweep & Reversal ────────────────────
  // London เจาะ Asian range / NY เจาะ London range แล้วปิดกลับเข้ากรอบภายใน N แท่ง
  private sweepCandidates(ss: SessionState, c: Ctx): Candidate[] {
    const s = this.s;
    const { bar } = c;
    const ref =
      ss.name === "LONDON"
        ? { hi: this.asiaHigh, lo: this.asiaLow }
        : ss.name === "NY"
          ? { hi: this.londonHigh, lo: this.londonLow }
          : null;
    if (!ref || Number.isNaN(ref.hi) || Number.isNaN(ref.lo)) return [];
    const mid = (ref.hi + ref.lo) / 2;
    const out: Candidate[] = [];

    const step = (sw: SweepState, side: Side) => {
      if (sw.done) return;
      const short = side === "short";
      const pierced = short ? bar.high > ref.hi : bar.low < ref.lo;
      if (!sw.active && pierced) {
        sw.active = true;
        sw.bars = 0;
        sw.extreme = short ? bar.high : bar.low;
      }
      if (!sw.active) return;
      sw.extreme = short ? Math.max(sw.extreme, bar.high) : Math.min(sw.extreme, bar.low);
      sw.bars++;
      const back = short ? bar.close < ref.hi : bar.close > ref.lo;
      if (back) {
        sw.active = false;
        sw.done = true;
        const why: string[] = [];
        if (s.sweep_need_rejection && !(short ? bar.close < bar.open : bar.close > bar.open)) {
          why.push(short ? "แท่งยืนยันไม่ใช่แท่งแดง" : "แท่งยืนยันไม่ใช่แท่งเขียว");
        }
        const buf = c.atr * s.sweep_stop_atr;
        out.push({
          side, setup: "sweep", entry: bar.close,
          sl: short ? sw.extreme + buf : sw.extreme - buf,
          tp: s.sweep_target === "mid" ? mid : short ? ref.lo : ref.hi,
          why, inv: { kind: "none" },
        });
      } else if (sw.bars >= s.sweep_max_bars) {
        sw.active = false;
        sw.done = true; // ไม่กลับเข้ากรอบ = breakout จริง ไม่ใช่ sweep
      }
    };
    step(ss.sweepHigh, "short");
    step(ss.sweepLow, "long");
    return out;
  }

  // ─── Setup A: Trend Pullback / Setup F: Session Continuation ──
  // dir = bias 15m (A) หรือทิศ London (F)
  private pullbackCandidates(c: Ctx, setup: "pullback" | "cont", dir: number, ss: SessionState): Candidate[] {
    const s = this.s;
    const { bar, atr, vwap } = c;
    const k = this.cur;
    if (Number.isNaN(k.ema50) || Number.isNaN(k.k)) return [];
    if (setup === "cont" && bar.openTime < ss.open) return [];
    const n = s.pb_touch_bars;
    const out: Candidate[] = [];
    const label = setup === "cont" ? "London trend" : "bias 15m";

    // long: เหนือ VWAP + EMA50, ย่อแตะ EMA21/VWAP, Stoch RSI ตัดขึ้นจากโซนล่าง, แท่งยืนยันเขียวปิดเหนือ EMA21
    if (this.i - this.stochUpAt < n && this.stochUpAt !== this.usedStochUp && bar.close > bar.open) {
      const why: string[] = [];
      if (dir !== 1) why.push(`${label} ไม่ใช่ขาขึ้น`);
      if (!(bar.close > vwap && bar.close > k.ema50)) why.push("ราคาไม่อยู่เหนือ VWAP + EMA50");
      let lowN = Infinity;
      for (let a = 0; a < n; a++) lowN = Math.min(lowN, this.hLow.get(a));
      if (!(lowN <= Math.max(k.ema21, vwap))) why.push("ยังไม่ย่อแตะ EMA21/VWAP");
      if (!(bar.close > k.ema21)) why.push("แท่งยืนยันปิดใต้ EMA21");
      let swing = Infinity;
      for (let a = 0; a < 5; a++) swing = Math.min(swing, this.hLow.get(a));
      const sl = s.pb_stop === "swing" ? swing - 0.1 * atr : bar.close - s.pb_stop_atr * atr;
      const risk = bar.close - sl;
      const used = this.stochUpAt;
      out.push({
        side: "long", setup, entry: bar.close, sl, tp: bar.close + s.pb_target_rr * risk, why,
        inv: { kind: "ema50" }, onEnter: () => (this.usedStochUp = used),
      });
    }
    if (this.i - this.stochDnAt < n && this.stochDnAt !== this.usedStochDn && bar.close < bar.open) {
      const why: string[] = [];
      if (dir !== -1) why.push(`${label} ไม่ใช่ขาลง`);
      if (!(bar.close < vwap && bar.close < k.ema50)) why.push("ราคาไม่อยู่ใต้ VWAP + EMA50");
      let highN = -Infinity;
      for (let a = 0; a < n; a++) highN = Math.max(highN, this.hHigh.get(a));
      if (!(highN >= Math.min(k.ema21, vwap))) why.push("ยังไม่เด้งแตะ EMA21/VWAP");
      if (!(bar.close < k.ema21)) why.push("แท่งยืนยันปิดเหนือ EMA21");
      let swing = -Infinity;
      for (let a = 0; a < 5; a++) swing = Math.max(swing, this.hHigh.get(a));
      const sl = s.pb_stop === "swing" ? swing + 0.1 * atr : bar.close + s.pb_stop_atr * atr;
      const risk = sl - bar.close;
      const used = this.stochDnAt;
      out.push({
        side: "short", setup, entry: bar.close, sl, tp: bar.close - s.pb_target_rr * risk, why,
        inv: { kind: "ema50" }, onEnter: () => (this.usedStochDn = used),
      });
    }
    return out;
  }

  // ทิศของ London ณ ตอนนี้: วิ่ง ≥ N × ATR(5m) และปิดอยู่ 1/3 บน/ล่างของกรอบ
  private londonTrend(): number {
    const { londonFirst: o, londonLast: c, londonHigh: hi, londonLow: lo } = this;
    if ([o, c, hi, lo, this.atr5].some(Number.isNaN) || hi <= lo) return 0;
    const move = c - o;
    if (Math.abs(move) < this.s.cont_min_atr5 * this.atr5) return 0;
    const pos = (c - lo) / (hi - lo);
    if (move > 0 && pos >= 2 / 3) return 1;
    if (move < 0 && pos <= 1 / 3) return -1;
    return 0;
  }

  // ─── Setup C: Squeeze Breakout with Volume ────────────────
  private squeezeCandidates(c: Ctx, box: ScalpStrategy["box"]): Candidate[] {
    const s = this.s;
    const { bar } = c;
    if (!box || this.i - box.lastSq > s.sq_expire_bars) return [];
    const h = box.hi - box.lo;
    const mid = (box.hi + box.lo) / 2;
    const volWhy = !(bar.volume >= c.volAvg * s.sq_vol_mult) ? [`volume < ${s.sq_vol_mult}× MA`] : [];
    const consume = () => (this.box = null);
    if (bar.close > box.hi) {
      const why = [...volWhy];
      if (s.use_bias && this.bias.value !== 1) why.push("bias 15m ไม่ใช่ขาขึ้น");
      return [{
        side: "long", setup: "squeeze", entry: bar.close, sl: s.sq_stop === "mid" ? mid : box.lo,
        tp: box.hi + h * s.sq_target_mult, why, inv: { kind: "box", level: box.hi }, onEnter: consume,
      }];
    }
    if (bar.close < box.lo) {
      const why = [...volWhy];
      if (s.use_bias && this.bias.value !== -1) why.push("bias 15m ไม่ใช่ขาลง");
      return [{
        side: "short", setup: "squeeze", entry: bar.close, sl: s.sq_stop === "mid" ? mid : box.hi,
        tp: box.lo - h * s.sq_target_mult, why, inv: { kind: "box", level: box.lo }, onEnter: consume,
      }];
    }
    return [];
  }

  private updateSqueeze(bar: Bar, rank: number) {
    if (rank <= this.s.sq_pct) {
      if (this.sqCount === 0) {
        this.sqHi = bar.high;
        this.sqLo = bar.low;
      } else {
        this.sqHi = Math.max(this.sqHi, bar.high);
        this.sqLo = Math.min(this.sqLo, bar.low);
      }
      this.sqCount++;
      if (this.sqCount >= this.s.sq_min_bars) this.box = { hi: this.sqHi, lo: this.sqLo, lastSq: this.i };
    } else {
      this.sqCount = 0;
    }
  }

  // ─── Setup B: VWAP Mean Reversion ─────────────────────────
  private meanrevCandidates(c: Ctx): Candidate[] {
    const s = this.s;
    const { bar, atr, vwap } = c;
    const k = this.cur;
    if (Number.isNaN(k.adx) || Number.isNaN(k.bbLo) || this.hLow.length < s.div_lookback + 5) return [];
    const regime: string[] = [];
    if (!(k.adx < s.mr_adx_max)) regime.push(`ADX ${k.adx.toFixed(1)} ≥ ${s.mr_adx_max}`);
    if (this.bias.value !== 0) regime.push("15m มีเทรนด์");
    const target = s.mr_target === "vwap" ? vwap : k.bbMid;
    const out: Candidate[] = [];

    // จุด extreme ใน 3 แท่งล่าสุด
    let jLo = 0, jHi = 0;
    for (let a = 1; a < 3; a++) {
      if (this.hLow.get(a) < this.hLow.get(jLo)) jLo = a;
      if (this.hHigh.get(a) > this.hHigh.get(jHi)) jHi = a;
    }

    // long: ยืดลงใต้ VWAP ≥ N ATR + แตะ BB ล่าง + bullish divergence + แท่งเขียว
    const lo = this.hLow.get(jLo);
    if (vwap - lo >= s.mr_stretch_atr * atr && lo !== this.usedMrLow && bar.close > bar.open) {
      const why = [...regime];
      let touched = false;
      for (let a = 0; a < 3; a++) if (this.hLow.get(a) <= this.hBbLo.get(a)) touched = true;
      if (!touched) why.push("ไม่แตะ BB ล่าง");
      if (s.mr_need_div && !this.divergence("bull", jLo)) why.push("ไม่มี bullish divergence");
      out.push({
        side: "long", setup: "meanrev", entry: bar.close, sl: lo - s.mr_stop_atr * atr, tp: target, why,
        inv: { kind: "meanrev", outside: 0 }, onEnter: () => (this.usedMrLow = lo),
      });
    }
    const hi = this.hHigh.get(jHi);
    if (hi - vwap >= s.mr_stretch_atr * atr && hi !== this.usedMrHigh && bar.close < bar.open) {
      const why = [...regime];
      let touched = false;
      for (let a = 0; a < 3; a++) if (this.hHigh.get(a) >= this.hBbHi.get(a)) touched = true;
      if (!touched) why.push("ไม่แตะ BB บน");
      if (s.mr_need_div && !this.divergence("bear", jHi)) why.push("ไม่มี bearish divergence");
      out.push({
        side: "short", setup: "meanrev", entry: bar.close, sl: hi + s.mr_stop_atr * atr, tp: target, why,
        inv: { kind: "meanrev", outside: 0 }, onEnter: () => (this.usedMrHigh = hi),
      });
    }
    return out;
  }

  // RSI divergence: ราคาทำ low ใหม่ (ต่ำกว่า swing ก่อนหน้า) แต่ RSI ไม่ทำ low ใหม่ (และกลับกัน)
  private divergence(kind: "bull" | "bear", j: number): boolean {
    const L = this.s.div_lookback;
    let p = -1;
    for (let a = j + 5; a <= j + L; a++) {
      if (p < 0) p = a;
      else if (kind === "bull" ? this.hLow.get(a) < this.hLow.get(p) : this.hHigh.get(a) > this.hHigh.get(p)) p = a;
    }
    if (p < 0) return false;
    const rNow = this.hRsi.get(j), rPrev = this.hRsi.get(p);
    if (Number.isNaN(rNow) || Number.isNaN(rPrev)) return false;
    return kind === "bull"
      ? this.hLow.get(j) < this.hLow.get(p) && rNow > rPrev
      : this.hHigh.get(j) > this.hHigh.get(p) && rNow < rPrev;
  }

  // ─── ตัวกรองตามลำดับความสำคัญ (skill หมวด 0.5) แล้วเปิด position ───
  private tryEnter(cd: Candidate, ss: SessionState, c: Ctx, res: ScalpResult): boolean {
    const s = this.s;
    const why: string[] = [];
    const { side, entry, sl, tp } = cd;

    // 1) hard stop
    if (this.dailyR <= -s.daily_loss_r) why.push(`daily loss limit (${this.dailyR.toFixed(2)}R)`);
    if (this.consecLosses >= s.max_consec_losses) why.push(`แพ้ติด ${this.consecLosses} ไม้`);
    if (ss.r <= -s.session_loss_r) why.push(`session loss limit (${ss.r.toFixed(2)}R)`);
    if (ss.trades >= s.max_trades_per_session) why.push(`ครบ ${s.max_trades_per_session} ไม้/session`);

    // 2) เวลาห้ามเข้า
    const dow = new Date(c.now).getUTCDay();
    if (s.skip_weekend && (dow === 0 || dow === 6)) why.push("วันหยุดสุดสัปดาห์");
    if (this.holiday) why.push("วันหยุด NYSE");
    if (c.now < ss.open + s.skip_first_minutes * MIN_MS) why.push(`${s.skip_first_minutes} นาทีแรกหลังเปิด`);
    if (s.funding_block_min > 0 && minutesToFunding(c.now, s.funding_hours) <= s.funding_block_min) {
      why.push(`±${s.funding_block_min} นาทีรอบ funding`);
    }
    if (s.news_block_min > 0 && this.newsMs.some((n) => Math.abs(c.now - n) <= s.news_block_min * MIN_MS)) {
      why.push(`±${s.news_block_min} นาทีรอบข่าว`);
    }
    if (side === "long" ? !s.allow_long : !s.allow_short) why.push(`ปิด ${side}`);

    // 3) setup
    why.push(...cd.why);

    // 4) ต้นทุน
    const risk = side === "long" ? entry - sl : sl - entry;
    const reward = side === "long" ? tp - entry : entry - tp;
    if (!(risk > 0) || !(reward > 0)) {
      why.push("stop/target ผิดฝั่ง");
    } else {
      const stopPct = (risk / entry) * 100;
      const tgtPct = (reward / entry) * 100;
      const atrPct = (c.atr / entry) * 100;
      const rrNet = (tgtPct - this.bePct) / (stopPct + this.bePct);
      if (!(atrPct >= this.bePct * s.min_atr_be_mult)) why.push(`ATR ${atrPct.toFixed(3)}% < breakeven ${this.bePct.toFixed(3)}%`);
      if (stopPct < this.bePct * s.min_stop_be_mult) why.push(`stop ${stopPct.toFixed(3)}% < ${s.min_stop_be_mult}× breakeven`);
      if (tgtPct < this.bePct * s.min_target_be_mult) why.push(`target ${tgtPct.toFixed(3)}% < ${s.min_target_be_mult}× breakeven`);
      if (rrNet < s.min_rr) why.push(`RR หลัง fee ${rrNet.toFixed(2)} < ${s.min_rr}`);
    }

    if (why.length) {
      const key = `${cd.setup}:${side}:${why[0].replace(/[\d.]+/g, "#")}`; // ตัดตัวเลขออก กัน ADX/ATR ที่เปลี่ยนทุกแท่งทำให้ซ้ำ
      if (!ss.reported.has(key)) {
        ss.reported.add(key);
        res.blocked.push(`${ss.name} ${SETUP_LABEL[cd.setup]} ${side} @ ${entry}: ${why.join(", ")}`);
      }
      return false;
    }

    this.pos = { side, setup: cd.setup, session: ss.name, entry, sl, tp, risk, entryBar: c.bar.openTime, windowEnd: ss.windowEnd, inv: cd.inv };
    ss.trades++;
    if (side === "long") res.buy = true;
    else res.sell = true;
    res.entry = { setup: cd.setup, session: ss.name };
    return true;
  }

  private closePosition(p: Position, exit: number, exitTime: number, reason: ExitReason): ClosedTrade {
    const dir = p.side === "long" ? 1 : -1;
    const costR = ((this.bePct / 100) * p.entry) / p.risk;
    const r = ((exit - p.entry) * dir) / p.risk - costR;

    this.dailyR += r;
    const ss = this.sessions.find((x) => x.name === p.session);
    if (ss) ss.r += r;
    this.consecLosses = r < 0 ? this.consecLosses + 1 : 0;
    this.stats.n++;
    if (r > 0) this.stats.wins++;
    this.stats.totalR += r;
    this.pos = null;

    const trade: ClosedTrade = {
      side: p.side, setup: p.setup, session: p.session, entryTime: p.entryBar, exitTime,
      entry: p.entry, exit, sl: p.sl, tp: p.tp, reason, r,
    };
    if (this.opts.recordTrades) this.trades.push(trade);
    return trade;
  }

  // ─── day / session state ──────────────────────────────────
  private newDay(day: number) {
    const s = this.s;
    const { opens } = sessionsForDay(day, { ny: s.ny_open, asia: s.asia_open });
    this.dayStart = day;
    this.londonOpen = opens.LONDON;
    this.nyOpen = opens.NY;
    this.holiday = s.skip_us_holidays && isNyseHoliday(day);
    this.pv = 0; // VWAP reset 00:00 UTC (07:00 ไทย)
    this.vv = 0;
    this.asiaHigh = this.asiaLow = this.londonHigh = this.londonLow = NaN;
    this.londonFirst = this.londonLast = NaN;
    this.dailyR = 0;
    this.consecLosses = 0;

    const enabled: SessionName[] = [];
    if (s.use_asia) enabled.push("ASIA");
    if (s.use_london) enabled.push("LONDON");
    if (s.use_ny) enabled.push("NY");
    this.sessions = enabled.map((name) => ({
      name,
      open: opens[name],
      orEnd: opens[name] + s.or_minutes * MIN_MS,
      windowEnd: opens[name] + s.window_minutes * MIN_MS,
      orHigh: NaN,
      orLow: NaN,
      pv: 0,
      vv: 0,
      orbLongDone: false,
      orbShortDone: false,
      sweepHigh: newSweep(),
      sweepLow: newSweep(),
      trades: 0,
      r: 0,
      reported: new Set(),
    }));
  }

  get position() {
    return this.pos;
  }

  levelsOf(): Levels | null {
    const p = this.pos;
    return p ? { entry: p.entry, sl: p.sl, tp1: p.tp, tp2: p.tp, risk: p.risk, be: false } : null;
  }

  snapshot(): ScalpSnapshot {
    return this.snap;
  }

  private buildSnapshot(bar: Bar | null, vwap: number, atr: number): ScalpSnapshot {
    const now = bar ? bar.closeTime + 1 : Date.now();
    const p = this.pos;
    const c = this.cur;
    return {
      barTime: bar?.openTime ?? null,
      close: bar?.close ?? null,
      vwap: num(vwap),
      atrPct: bar && Number.isFinite(atr) ? (atr / bar.close) * 100 : null,
      atr5: num(this.atr5),
      bePct: this.bePct,
      bias15: this.bias?.value ?? 0,
      adx: num(c.adx),
      rsi: num(c.rsi),
      stochK: num(c.k),
      squeeze: { bars: this.sqCount, boxHigh: this.box ? this.box.hi : null, boxLow: this.box ? this.box.lo : null },
      londonTrend: this.dayStart ? this.londonTrend() : 0,
      ranges: {
        asiaHigh: num(this.asiaHigh),
        asiaLow: num(this.asiaLow),
        londonHigh: num(this.londonHigh),
        londonLow: num(this.londonLow),
      },
      sessions: this.sessions.map((ss) => ({
        name: ss.name,
        openBkk: fmtBkk(ss.open),
        endBkk: fmtBkk(ss.windowEnd),
        phase: now <= ss.open ? "รอเปิด" : now <= ss.orEnd ? "OR" : now <= ss.windowEnd ? "เทรด" : "จบ",
        orHigh: num(ss.orHigh),
        orLow: num(ss.orLow),
        trades: ss.trades,
        r: ss.r,
      })),
      dailyR: this.dailyR,
      consecLosses: this.consecLosses,
      position: p
        ? { entry: p.entry, sl: p.sl, tp1: p.tp, tp2: p.tp, risk: p.risk, be: false, side: p.side, setup: p.setup, session: p.session }
        : null,
      stats: { ...this.stats },
    };
  }
}
