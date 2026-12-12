import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { supabase } from "./supabase.js";
import { engineStatus, reloadEngine } from "./engine.js";
import { VALID_INTERVALS, intervalMs } from "./market/klines.js";
import { getAccountSummary } from "./binance.js";

// ค่า default = ค่าเดียวกับ input ใน Pine Script
export const DEFAULT_SETTINGS = {
  enabled: false,
  strategy_type: "ema_cross",
  interval: "1m",
  ema_fast: 9,
  ema_slow: 21,
  ema_src: "close",
  use_slope: true,
  slope_lookback: 3,
  slope_thresh: 0.05,
  slope_atr_len: 14,
  use_vol: true,
  vol_len: 20,
  vol_mult: 1.2,
  use_htf: true,
  bias_symbol: "BTCUSDT",
  htf_interval: "15m",
  htf_swing_len: 10,
  sl_pct: 0.4,
  rr1: 1.5,
  rr2: 3.0,
  use_breakeven: false,
  be_trigger_r: 0.5,
  be_offset_pct: 0.1,
  use_close_tp1: true,
  use_close_sl: true,
  use_close_opp: true,
  allow_long: true,
  allow_short: true,
  // MACD 2 TF (strategy_type = macd) — TF เข้า = interval
  macd_trend_interval: "15m",
  macd_trend_fast: 12,
  macd_trend_slow: 26,
  macd_trend_signal: 9,
  macd_entry_fast: 12,
  macd_entry_slow: 26,
  macd_entry_signal: 9,
  macd_hist_threshold: 80,
  macd_pyramid: true,
  use_adx: false,
  adx_len: 14,
  adx_smooth: 14,
  adx_min: 20,
  adx_di_confirm: true,
  use_atr_sl: false,
  atr_len: 14,
  atr_sl_mult: 2,
  atr_tp_mult: 0,
};

const int = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const numb = (minimum: number, maximum: number) => ({ type: "number", minimum, maximum });
const bool = { type: "boolean" };

const settingsSchema = {
  type: "object",
  additionalProperties: false,
  required: Object.keys(DEFAULT_SETTINGS),
  properties: {
    enabled: bool,
    strategy_type: { type: "string", enum: ["ema_cross", "macd"] },
    interval: { type: "string", enum: VALID_INTERVALS },
    ema_fast: int(1, 500),
    ema_slow: int(1, 500),
    ema_src: { type: "string", enum: ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"] },
    use_slope: bool,
    slope_lookback: int(1, 100),
    slope_thresh: numb(0, 10),
    slope_atr_len: int(1, 500),
    use_vol: bool,
    vol_len: int(1, 500),
    vol_mult: numb(0, 20),
    use_htf: bool,
    bias_symbol: { type: "string", pattern: "^[A-Z0-9]{2,20}$" },
    htf_interval: { type: "string", enum: VALID_INTERVALS },
    htf_swing_len: int(2, 50),
    sl_pct: numb(0.01, 20),
    rr1: numb(0.1, 20),
    rr2: numb(0.1, 20),
    use_breakeven: bool,
    be_trigger_r: numb(0.1, 20),
    be_offset_pct: numb(0, 5),
    use_close_tp1: bool,
    use_close_sl: bool,
    use_close_opp: bool,
    allow_long: bool,
    allow_short: bool,
    macd_trend_interval: { type: "string", enum: VALID_INTERVALS },
    macd_trend_fast: int(1, 500),
    macd_trend_slow: int(1, 500),
    macd_trend_signal: int(1, 500),
    macd_entry_fast: int(1, 500),
    macd_entry_slow: int(1, 500),
    macd_entry_signal: int(1, 500),
    macd_hist_threshold: numb(0, 1_000_000),
    macd_pyramid: bool,
    use_adx: bool,
    adx_len: int(1, 500),
    adx_smooth: int(1, 500),
    adx_min: numb(0, 100),
    adx_di_confirm: bool,
    use_atr_sl: bool,
    atr_len: int(1, 500),
    atr_sl_mult: numb(0.1, 50),
    atr_tp_mult: numb(0, 100),
  },
};

// คืนข้อความ error หรือ null
function validateSettings(b: typeof DEFAULT_SETTINGS): string | null {
  if (b.strategy_type === "macd") {
    if (b.macd_trend_fast >= b.macd_trend_slow) return "MACD trend: Fast ต้องน้อยกว่า Slow";
    if (b.macd_entry_fast >= b.macd_entry_slow) return "MACD entry: Fast ต้องน้อยกว่า Slow";
    if (intervalMs(b.macd_trend_interval) <= intervalMs(b.interval))
      return "Trend timeframe ต้องใหญ่กว่า timeframe สัญญาณเข้า";
    return null;
  }
  if (b.ema_fast >= b.ema_slow) return "Fast EMA ต้องน้อยกว่า Slow EMA";
  if (b.use_breakeven && b.use_close_tp1 && b.be_trigger_r >= b.rr1)
    return "BE trigger ต้องน้อยกว่า TP1 (RR) ไม่งั้น TP1 ปิดก่อนทุกครั้ง";
  // SL ใหม่ (entry ± offset) ต้องอยู่หลังราคาที่ trigger ไม่งั้นแท่งถัดไปโดนแทบทันที
  if (b.use_breakeven && b.be_offset_pct >= b.be_trigger_r * b.sl_pct)
    return `BE offset ต้องน้อยกว่า trigger × SL% (= ${(b.be_trigger_r * b.sl_pct).toFixed(3)}%)`;
  return null;
}

const ADMIN_HTML = new URL("../public/admin.html", import.meta.url);

export async function adminRoutes(fastify: FastifyInstance) {
  fastify.get("/admin", async (_req, reply) => {
    const html = await readFile(ADMIN_HTML, "utf8");
    return reply.type("text/html; charset=utf-8").send(html);
  });

  // รายชื่อ strategy (ไม่ส่ง secret ออกไป)
  fastify.get("/api/strategies", async () => {
    const [{ data: strats, error }, { data: settings }] = await Promise.all([
      supabase.from("strategies").select("name, symbol, enabled").order("name"),
      supabase.from("indicator_settings").select("strategy_name, enabled, strategy_type"),
    ]);
    if (error) throw new Error(error.message);
    const byName = new Map((settings ?? []).map((s) => [s.strategy_name, s]));
    return (strats ?? []).map((s) => ({
      ...s,
      indicator_configured: byName.has(s.name),
      indicator_enabled: byName.get(s.name)?.enabled ?? false,
      indicator_type: byName.get(s.name)?.strategy_type ?? "ema_cross",
    }));
  });

  fastify.get<{ Params: { strategy: string } }>(
    "/api/indicator-settings/:strategy",
    async (req) => {
      const { data, error } = await supabase
        .from("indicator_settings")
        .select("*")
        .eq("strategy_name", req.params.strategy)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return {
        // merge defaults: แถวเก่าที่ยังไม่มีคอลัมน์ใหม่ก็แสดงค่า default ได้
        settings: { strategy_name: req.params.strategy, ...DEFAULT_SETTINGS, ...(data ?? {}) },
        defaults: DEFAULT_SETTINGS,
        exists: !!data,
      };
    }
  );

  fastify.put<{ Params: { strategy: string }; Body: typeof DEFAULT_SETTINGS }>(
    "/api/indicator-settings/:strategy",
    { schema: { body: settingsSchema } },
    async (req, reply) => {
      const strategy = req.params.strategy;
      const body = req.body;
      const invalid = validateSettings(body);
      if (invalid) return reply.code(400).send({ ok: false, error: invalid });

      const { data, error } = await supabase
        .from("indicator_settings")
        .upsert(
          { strategy_name: strategy, ...body, updated_at: new Date().toISOString() },
          { onConflict: "strategy_name" }
        )
        .select()
        .single();
      if (error) return reply.code(400).send({ ok: false, error: error.message });

      await reloadEngine(strategy);
      return { ok: true, settings: data };
    }
  );

  fastify.get("/api/engine/status", async () => engineStatus());

  // cache สั้น ๆ กัน UI หลายแท็บยิง Binance ถี่เกิน (weight 5+5 ต่อครั้ง)
  let accountCache: { at: number; data: unknown } | null = null;
  fastify.get("/api/account", async (_req, reply) => {
    if (accountCache && Date.now() - accountCache.at < 5000) return accountCache.data;
    try {
      const data = await getAccountSummary();
      accountCache = { at: Date.now(), data };
      return data;
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  fastify.get<{ Querystring: { strategy?: string } }>("/api/signals/recent", async (req) => {
    let q = supabase
      .from("signals")
      .select("id, received_at, strategy_name, symbol, action, error, raw_payload")
      .order("received_at", { ascending: false })
      .limit(50);
    if (req.query.strategy) q = q.eq("strategy_name", req.query.strategy);
    const { data: signals, error } = await q;
    if (error) throw new Error(error.message);

    const ids = (signals ?? []).map((s) => s.id);
    const { data: trades } = ids.length
      ? await supabase
          .from("trades")
          .select("signal_id, status, quantity, binance_order_id, binance_response")
          .in("signal_id", ids)
      : { data: [] as any[] };
    const tradeBySignal = new Map((trades ?? []).map((t) => [t.signal_id, t]));

    return (signals ?? []).map((s) => {
      const t = tradeBySignal.get(s.id);
      return {
        id: s.id,
        created_at: s.received_at,
        strategy: s.strategy_name,
        symbol: s.symbol,
        action: s.action,
        source: s.raw_payload?.source ?? "tradingview",
        price: s.raw_payload?.price ?? null,
        close_reason: s.raw_payload?.close_reason ?? null,
        status: t?.status ?? (s.error ? "error" : "pending"),
        quantity: t?.quantity ?? null,
        order_id: t?.binance_order_id ?? null,
        reason: t?.binance_response?.reason ?? t?.binance_response?.error ?? s.error ?? null,
      };
    });
  });
}
