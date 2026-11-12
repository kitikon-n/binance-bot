// ─── Scalp settings: นิยามฟิลด์ครั้งเดียว ใช้ทั้ง DB default, JSON schema และฟอร์มหน้า admin ───
// ค่า default มาจาก skill binance-1m-scalping (หมวด 0.5, 5, 7, 13)
// เพิ่มฟิลด์ใหม่: ใส่ที่ interface + SCALP_DEFAULTS + SCALP_FIELDS + sql/00N_*.sql

import type { AsiaOpen, NyOpen } from "./sessions.js";

export interface ScalpSettings {
  enabled: boolean;
  // ① sessions
  use_asia: boolean;
  use_london: boolean;
  use_ny: boolean;
  asia_open: AsiaOpen;
  ny_open: NyOpen;
  skip_weekend: boolean;
  skip_us_holidays: boolean;
  window_minutes: number;
  skip_first_minutes: number;
  // ② setups ที่เปิดใช้
  use_pullback: boolean; // A
  use_meanrev: boolean; // B
  use_squeeze: boolean; // C
  use_orb: boolean; // D
  use_sweep: boolean; // E
  use_continuation: boolean; // F
  // ③ bias / VWAP
  use_bias: boolean;
  bias_ema_fast: number;
  bias_ema_slow: number;
  vwap_anchor: "utc" | "session";
  // ④ A / F — trend pullback
  pb_touch_bars: number;
  stoch_zone: number;
  pb_stop: "swing" | "atr";
  pb_stop_atr: number;
  pb_target_rr: number;
  cont_min_atr5: number;
  // ⑤ B — VWAP mean reversion
  mr_adx_max: number;
  mr_adx_exit: number;
  mr_stretch_atr: number;
  mr_need_div: boolean;
  div_lookback: number;
  mr_stop_atr: number;
  mr_target: "vwap" | "bb_mid";
  // ⑥ C — squeeze breakout
  sq_lookback: number;
  sq_pct: number;
  sq_min_bars: number;
  sq_vol_mult: number;
  sq_stop: "mid" | "box";
  sq_target_mult: number;
  sq_expire_bars: number;
  // ⑦ D — ORB
  or_minutes: number;
  orb_stop: "mid" | "range";
  orb_target_mult: number;
  use_vwap: boolean;
  vol_len: number;
  vol_mult: number;
  min_or_be_mult: number;
  max_or_atr5_mult: number;
  // ⑧ E — sweep
  sweep_max_bars: number;
  sweep_need_rejection: boolean;
  sweep_stop_atr: number;
  sweep_target: "mid" | "opposite";
  // ⑨ cost
  fee_pct: number;
  slippage_pct: number;
  atr_len: number;
  min_atr_be_mult: number;
  min_stop_be_mult: number;
  min_target_be_mult: number;
  min_rr: number;
  // ⑩ time blocks
  funding_hours: number;
  funding_block_min: number;
  news_block_min: number;
  news_times: string[];
  // ⑪ risk
  sizing: "fixed" | "risk";
  risk_pct: number;
  max_notional: number;
  max_trades_per_session: number;
  session_loss_r: number;
  daily_loss_r: number;
  max_consec_losses: number;
  allow_long: boolean;
  allow_short: boolean;
}

export interface ScalpSettingsRow extends ScalpSettings {
  strategy_name: string;
  updated_at?: string;
}

export const SCALP_DEFAULTS: ScalpSettings = {
  enabled: false,
  use_asia: false,
  use_london: true,
  use_ny: true,
  asia_open: "tokyo",
  ny_open: "09:30",
  skip_weekend: true,
  skip_us_holidays: true,
  window_minutes: 90,
  skip_first_minutes: 3,

  use_pullback: false,
  use_meanrev: false,
  use_squeeze: false,
  use_orb: true,
  use_sweep: true,
  use_continuation: false,

  use_bias: true,
  bias_ema_fast: 20,
  bias_ema_slow: 50,
  vwap_anchor: "utc",

  pb_touch_bars: 3,
  stoch_zone: 20,
  pb_stop: "swing",
  pb_stop_atr: 1.2,
  pb_target_rr: 2,
  cont_min_atr5: 3,

  mr_adx_max: 20,
  mr_adx_exit: 25,
  mr_stretch_atr: 2,
  mr_need_div: true,
  div_lookback: 30,
  mr_stop_atr: 0.5,
  mr_target: "vwap",

  sq_lookback: 120,
  sq_pct: 20,
  sq_min_bars: 15,
  sq_vol_mult: 2,
  sq_stop: "mid",
  sq_target_mult: 1,
  sq_expire_bars: 30,

  or_minutes: 15,
  orb_stop: "mid",
  orb_target_mult: 1.5,
  use_vwap: true,
  vol_len: 20,
  vol_mult: 1.5,
  min_or_be_mult: 2,
  max_or_atr5_mult: 3,

  sweep_max_bars: 3,
  sweep_need_rejection: true,
  sweep_stop_atr: 0.2,
  sweep_target: "mid",

  fee_pct: 0.05,
  slippage_pct: 0.02,
  atr_len: 14,
  min_atr_be_mult: 1,
  min_stop_be_mult: 1,
  min_target_be_mult: 3,
  min_rr: 1.5,

  funding_hours: 8,
  funding_block_min: 2,
  news_block_min: 30,
  news_times: [],

  sizing: "fixed",
  risk_pct: 0.5,
  max_notional: 1000,
  max_trades_per_session: 2,
  session_loss_r: 2,
  daily_loss_r: 4,
  max_consec_losses: 3,
  allow_long: true,
  allow_short: true,
};

type FieldType = "bool" | "int" | "num" | "enum" | "list";

export interface Field {
  key: keyof ScalpSettings;
  label: string;
  group: string;
  type: FieldType;
  min?: number;
  max?: number;
  options?: string[];
  hint?: string;
}

const G = {
  s: "① Sessions",
  set: "② Setups ที่เปิดใช้",
  b: "③ Bias 15m / VWAP",
  a: "④ Setup A / F — Trend Pullback / Continuation",
  mr: "⑤ Setup B — VWAP Mean Reversion",
  sq: "⑥ Setup C — Squeeze Breakout",
  orb: "⑦ Setup D — Opening Range Breakout",
  sw: "⑧ Setup E — Session Sweep",
  c: "⑨ ต้นทุน (fee / RR)",
  t: "⑩ ช่วงเวลาห้ามเข้า",
  r: "⑪ Risk",
};

export const SCALP_FIELDS: Field[] = [
  { key: "enabled", label: "เปิดใช้ scalp engine", group: G.s, type: "bool" },
  { key: "use_asia", label: "Asia", group: G.s, type: "bool", hint: "ไม่มี sweep / continuation (ไม่มี range ก่อนหน้า)" },
  { key: "use_london", label: "London (08:00 London)", group: G.s, type: "bool" },
  { key: "use_ny", label: "New York", group: G.s, type: "bool" },
  { key: "asia_open", label: "Asia open", group: G.s, type: "enum", options: ["tokyo", "shanghai"], hint: "tokyo 09:00 JST / shanghai 09:00 CST (SGE — ทอง)" },
  { key: "ny_open", label: "NY open (ET)", group: G.s, type: "enum", options: ["09:30", "08:30", "08:20"], hint: "09:30 NYSE (หุ้น) / 08:30 ข่าว US / 08:20 COMEX (ทอง)" },
  { key: "skip_weekend", label: "ข้ามเสาร์–อาทิตย์ (UTC)", group: G.s, type: "bool" },
  { key: "skip_us_holidays", label: "ข้ามวันหยุด NYSE", group: G.s, type: "bool", hint: "สำคัญกับหุ้น US เช่น NVDAUSDT" },
  { key: "window_minutes", label: "หน้าต่างเทรด (นาทีหลังเปิด)", group: G.s, type: "int", min: 10, max: 240, hint: "เลยนี้แล้วปิด position ที่ค้าง (time exit)" },
  { key: "skip_first_minutes", label: "ไม่เข้า N นาทีแรกหลังเปิด", group: G.s, type: "int", min: 0, max: 30 },

  { key: "use_pullback", label: "A — Trend Pullback", group: G.set, type: "bool" },
  { key: "use_meanrev", label: "B — VWAP Mean Reversion", group: G.set, type: "bool" },
  { key: "use_squeeze", label: "C — Squeeze Breakout", group: G.set, type: "bool" },
  { key: "use_orb", label: "D — Opening Range Breakout", group: G.set, type: "bool" },
  { key: "use_sweep", label: "E — Session Sweep & Reversal", group: G.set, type: "bool" },
  { key: "use_continuation", label: "F — Session Continuation (NY ตามทิศ London)", group: G.set, type: "bool" },

  { key: "use_bias", label: "D / C ต้องตามทิศ bias 15m", group: G.b, type: "bool", hint: "A ใช้ bias เสมอ, B ต้อง bias = 0, E สวนได้" },
  { key: "bias_ema_fast", label: "Bias EMA fast (15m)", group: G.b, type: "int", min: 2, max: 200 },
  { key: "bias_ema_slow", label: "Bias EMA slow (15m)", group: G.b, type: "int", min: 3, max: 400 },
  { key: "vwap_anchor", label: "VWAP anchor", group: G.b, type: "enum", options: ["utc", "session"], hint: "utc = reset 07:00 ไทย, session = เริ่มที่เวลาเปิด session (เหมาะกับหุ้น)" },

  { key: "pb_touch_bars", label: "แตะ EMA21/VWAP ภายใน (แท่ง)", group: G.a, type: "int", min: 1, max: 10 },
  { key: "stoch_zone", label: "Stoch RSI ตัดจากโซน ≤ / ≥ 100−", group: G.a, type: "num", min: 5, max: 50 },
  { key: "pb_stop", label: "Stop", group: G.a, type: "enum", options: ["swing", "atr"], hint: "swing = low/high 5 แท่ง, atr = × ATR" },
  { key: "pb_stop_atr", label: "Stop (× ATR) เมื่อเลือก atr", group: G.a, type: "num", min: 0.3, max: 5 },
  { key: "pb_target_rr", label: "Target (RR ก่อน fee)", group: G.a, type: "num", min: 0.5, max: 10 },
  { key: "cont_min_atr5", label: "F: London ต้องวิ่ง ≥ × ATR(5m)", group: G.a, type: "num", min: 0.5, max: 20 },

  { key: "mr_adx_max", label: "ADX(1m) ต้อง <", group: G.mr, type: "num", min: 5, max: 50 },
  { key: "mr_adx_exit", label: "ออกเมื่อ ADX >", group: G.mr, type: "num", min: 5, max: 60 },
  { key: "mr_stretch_atr", label: "ห่าง VWAP ≥ × ATR", group: G.mr, type: "num", min: 0.5, max: 10 },
  { key: "mr_need_div", label: "ต้องมี RSI divergence", group: G.mr, type: "bool" },
  { key: "div_lookback", label: "หา divergence ย้อน (แท่ง)", group: G.mr, type: "int", min: 10, max: 120 },
  { key: "mr_stop_atr", label: "Stop เลย extreme + × ATR", group: G.mr, type: "num", min: 0, max: 3 },
  { key: "mr_target", label: "Target", group: G.mr, type: "enum", options: ["vwap", "bb_mid"] },

  { key: "sq_lookback", label: "BB width เทียบย้อน (แท่ง)", group: G.sq, type: "int", min: 30, max: 500 },
  { key: "sq_pct", label: "Squeeze = BB width ≤ percentile", group: G.sq, type: "num", min: 1, max: 50 },
  { key: "sq_min_bars", label: "Squeeze อย่างน้อย (แท่ง)", group: G.sq, type: "int", min: 5, max: 120 },
  { key: "sq_vol_mult", label: "Volume ≥ × MA", group: G.sq, type: "num", min: 0, max: 10 },
  { key: "sq_stop", label: "Stop", group: G.sq, type: "enum", options: ["mid", "box"], hint: "กลางกรอบ / อีกฝั่งของกรอบ" },
  { key: "sq_target_mult", label: "Target (× ความสูงกรอบ)", group: G.sq, type: "num", min: 0.3, max: 5 },
  { key: "sq_expire_bars", label: "กรอบหมดอายุหลัง squeeze จบ (แท่ง)", group: G.sq, type: "int", min: 1, max: 120 },

  { key: "or_minutes", label: "Opening Range (นาที)", group: G.orb, type: "int", min: 1, max: 60 },
  { key: "orb_stop", label: "Stop", group: G.orb, type: "enum", options: ["mid", "range"], hint: "mid = กลาง OR, range = อีกฝั่งของ OR" },
  { key: "orb_target_mult", label: "Target (× OR width)", group: G.orb, type: "num", min: 0.5, max: 5 },
  { key: "use_vwap", label: "Long ต้องเหนือ VWAP / Short ใต้ VWAP", group: G.orb, type: "bool" },
  { key: "vol_len", label: "Volume MA", group: G.orb, type: "int", min: 1, max: 200 },
  { key: "vol_mult", label: "Volume ≥ × MA", group: G.orb, type: "num", min: 0, max: 10 },
  { key: "min_or_be_mult", label: "OR width ≥ × breakeven", group: G.orb, type: "num", min: 0, max: 20 },
  { key: "max_or_atr5_mult", label: "OR width ≤ × ATR(5m)", group: G.orb, type: "num", min: 0.5, max: 20 },

  { key: "sweep_max_bars", label: "ต้องปิดกลับเข้ากรอบภายใน (แท่ง)", group: G.sw, type: "int", min: 1, max: 10 },
  { key: "sweep_need_rejection", label: "แท่งยืนยันต้องเป็นแท่งกลับตัว", group: G.sw, type: "bool" },
  { key: "sweep_stop_atr", label: "Stop เลย wick + × ATR", group: G.sw, type: "num", min: 0, max: 3 },
  { key: "sweep_target", label: "Target", group: G.sw, type: "enum", options: ["mid", "opposite"], hint: "กลางกรอบ / ฝั่งตรงข้ามของกรอบ" },

  { key: "fee_pct", label: "Fee ต่อข้าง %", group: G.c, type: "num", min: 0, max: 1, hint: "ใช้ taker ของ symbol นี้ (GET /fapi/v1/commissionRate)" },
  { key: "slippage_pct", label: "Slippage %", group: G.c, type: "num", min: 0, max: 1 },
  { key: "atr_len", label: "ATR length", group: G.c, type: "int", min: 2, max: 200 },
  { key: "min_atr_be_mult", label: "ATR(1m) ≥ × breakeven", group: G.c, type: "num", min: 0, max: 10 },
  { key: "min_stop_be_mult", label: "ระยะ stop ≥ × breakeven", group: G.c, type: "num", min: 0, max: 20, hint: "stop แคบกว่าต้นทุน → โดน SL เสียเกิน 2R" },
  { key: "min_target_be_mult", label: "ระยะ target ≥ × breakeven", group: G.c, type: "num", min: 0, max: 20 },
  { key: "min_rr", label: "RR หลัง fee ≥", group: G.c, type: "num", min: 0, max: 10 },

  { key: "funding_hours", label: "Funding ทุก (ชม.)", group: G.t, type: "int", min: 1, max: 8, hint: "XAUUSDT = 4, NVDAUSDT = 8 (GET /fapi/v1/fundingInfo)" },
  { key: "funding_block_min", label: "ห้ามเข้า ± นาทีรอบ funding", group: G.t, type: "int", min: 0, max: 15 },
  { key: "news_block_min", label: "ห้ามเข้า ± นาทีรอบข่าว", group: G.t, type: "int", min: 0, max: 120 },
  { key: "news_times", label: "เวลาข่าวแรง / earnings (UTC ISO, บรรทัดละ 1)", group: G.t, type: "list", hint: "เช่น 2026-12-10T13:30:00Z (CPI 08:30 ET)" },

  { key: "sizing", label: "ขนาด position", group: G.r, type: "enum", options: ["fixed", "risk"], hint: "fixed = strategies.fixed_quantity, risk = คำนวณจาก % ทุน (รวม fee)" },
  { key: "risk_pct", label: "Risk ต่อไม้ (% ทุน)", group: G.r, type: "num", min: 0.05, max: 2 },
  { key: "max_notional", label: "Notional สูงสุด (USDT, 0 = ไม่จำกัด)", group: G.r, type: "num", min: 0, max: 10_000_000 },
  { key: "max_trades_per_session", label: "ไม้สูงสุดต่อ session", group: G.r, type: "int", min: 1, max: 20 },
  { key: "session_loss_r", label: "Session loss limit (R)", group: G.r, type: "num", min: 0.5, max: 20 },
  { key: "daily_loss_r", label: "Daily loss limit (R)", group: G.r, type: "num", min: 0.5, max: 50 },
  { key: "max_consec_losses", label: "แพ้ติดกันสูงสุด (ไม้/วัน)", group: G.r, type: "int", min: 1, max: 20 },
  { key: "allow_long", label: "Allow long", group: G.r, type: "bool" },
  { key: "allow_short", label: "Allow short", group: G.r, type: "bool" },
];

// JSON schema สำหรับ Fastify body validation
export const scalpSettingsSchema = {
  type: "object",
  additionalProperties: false,
  required: SCALP_FIELDS.map((f) => f.key),
  properties: Object.fromEntries(
    SCALP_FIELDS.map((f) => {
      switch (f.type) {
        case "bool":
          return [f.key, { type: "boolean" }];
        case "int":
          return [f.key, { type: "integer", minimum: f.min, maximum: f.max }];
        case "num":
          return [f.key, { type: "number", minimum: f.min, maximum: f.max }];
        case "enum":
          return [f.key, { type: "string", enum: f.options }];
        case "list":
          return [f.key, { type: "array", maxItems: 200, items: { type: "string", maxLength: 40 } }];
      }
    })
  ),
};

// ตรวจเงื่อนไขข้ามฟิลด์ — คืนข้อความ error หรือ null
export function validateScalpSettings(s: ScalpSettings): string | null {
  if (s.or_minutes + 1 >= s.window_minutes) return "หน้าต่างเทรดต้องยาวกว่า Opening Range";
  if (s.skip_first_minutes >= s.window_minutes) return "skip N นาทีแรก ต้องน้อยกว่าหน้าต่างเทรด";
  if (s.session_loss_r > s.daily_loss_r) return "Session loss limit ต้องไม่เกิน daily loss limit";
  if (!s.use_asia && !s.use_london && !s.use_ny) return "ต้องเลือกอย่างน้อย 1 session";
  if (![s.use_pullback, s.use_meanrev, s.use_squeeze, s.use_orb, s.use_sweep, s.use_continuation].some(Boolean)) {
    return "ต้องเปิดอย่างน้อย 1 setup";
  }
  if ((s.use_sweep || s.use_continuation) && !s.use_london && !s.use_ny && !s.use_pullback && !s.use_meanrev && !s.use_squeeze && !s.use_orb) {
    return "Sweep / Continuation ใช้ได้กับ London / NY เท่านั้น";
  }
  if (s.use_continuation && !s.use_ny) return "Setup F ต้องเปิด session NY";
  if (s.bias_ema_fast >= s.bias_ema_slow) return "Bias EMA fast ต้องน้อยกว่า slow";
  if (s.mr_adx_exit <= s.mr_adx_max) return "ADX exit ต้องมากกว่า ADX max ของ Setup B";
  for (const t of s.news_times) {
    if (Number.isNaN(Date.parse(t))) return `เวลาข่าวไม่ถูกต้อง: ${t}`;
  }
  return null;
}
