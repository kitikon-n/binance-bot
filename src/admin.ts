import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { supabase } from "./supabase.js";
import { engineStatus, reloadEngine } from "./engine.js";
import { VALID_INTERVALS, fetchKlines, intervalMs } from "./market/klines.js";
import { getAccountSummary, getExchangeSymbols, getPrice, getSymbolInfo, type SymbolInfo } from "./binance.js";

// ค่า default = ชุดหลัก "MACD 5m + ADX + ATR" (optimize ETHUSDT 5m ย้อนหลัง 1 ปี, 2026-12)
// ใช้ได้ทุกเหรียญ: threshold = 0 และ SL คิดเป็น × ATR (ไม่ผูกกับราคา)
// ค่า EMA Cross = ค่าเดียวกับ input ใน Pine Script
export const DEFAULT_SETTINGS = {
  enabled: false,
  strategy_type: "macd",
  interval: "5m",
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
  macd_trend_interval: "1h",
  macd_trend_fast: 34,
  macd_trend_slow: 144,
  macd_trend_signal: 9,
  macd_entry_fast: 19,
  macd_entry_slow: 39,
  macd_entry_signal: 9,
  macd_hist_threshold: 0,
  macd_pyramid: false,
  use_adx: true,
  adx_len: 14,
  adx_smooth: 14,
  adx_min: 25,
  adx_di_confirm: true,
  use_atr_sl: true,
  atr_len: 14,
  atr_sl_mult: 4,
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

// ─── เหรียญ / ขนาดออเดอร์ ─────────────────────────────────────

// เหรียญที่เพิ่มได้: USDⓈ-M perpetual ที่ยังเทรดอยู่
const tradable = (i: SymbolInfo | null): i is SymbolInfo =>
  !!i && i.status === "TRADING" && i.contractType === "PERPETUAL";

function validateQty(info: SymbolInfo, qty: number, price: number): string | null {
  if (!(qty > 0)) return "จำนวนต้องมากกว่า 0";
  if (qty < info.minQty) return `จำนวนขั้นต่ำ ${info.minQty} ${info.baseAsset}`;
  if (info.stepSize > 0) {
    const steps = qty / info.stepSize;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) return `จำนวนต้องเป็นทวีคูณของ ${info.stepSize}`;
  }
  if (info.minNotional > 0 && qty * price < info.minNotional)
    return `มูลค่าต่อไม้ต้อง ≥ ${info.minNotional} ${info.quoteAsset} (ตอนนี้ ≈ ${(qty * price).toFixed(2)})`;
  return null;
}

// engine 2 ตัวบน symbol เดียวกันจะแย่ง position ฝั่งเดียวกัน (Hedge Mode ปิดทั้งฝั่ง) → ห้าม
async function symbolConflict(symbol: string, exceptName: string): Promise<string | null> {
  const { data: strats } = await supabase.from("strategies").select("name").eq("symbol", symbol).neq("name", exceptName);
  const names = (strats ?? []).map((s) => s.name);
  if (!names.length) return null;
  const { data: running } = await supabase
    .from("indicator_settings")
    .select("strategy_name")
    .in("strategy_name", names)
    .eq("enabled", true);
  return running?.length ? running[0].strategy_name : null;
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
      supabase.from("strategies").select("name, symbol, enabled, fixed_quantity").order("name"),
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
      if (body.enabled) {
        const { data: strat } = await supabase.from("strategies").select("symbol").eq("name", strategy).maybeSingle();
        const other = strat && (await symbolConflict(strat.symbol, strategy));
        if (other)
          return reply.code(409).send({ ok: false, error: `${strat.symbol} มี engine ของ ${other} เปิดอยู่แล้ว — ปิดตัวนั้นก่อน` });
      }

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

  // รายชื่อเหรียญ futures ที่เพิ่มได้ (ใช้ทำ autocomplete)
  fastify.get("/api/symbols", async (_req, reply) => {
    try {
      const list = [...(await getExchangeSymbols()).values()].filter(tradable);
      return list.map((i) => ({ symbol: i.symbol, base: i.baseAsset, quote: i.quoteAsset })).sort((a, b) => a.symbol.localeCompare(b.symbol));
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  fastify.get<{ Params: { symbol: string } }>("/api/symbol-info/:symbol", async (req, reply) => {
    const symbol = req.params.symbol.toUpperCase();
    const info = await getSymbolInfo(symbol);
    if (!tradable(info)) return reply.code(404).send({ error: `ไม่พบ ${symbol} ใน USDⓈ-M perpetual ที่เทรดได้` });
    const price = await getPrice(symbol);
    const { data: used } = await supabase.from("strategies").select("name").eq("symbol", symbol);
    return { ...info, price, strategies: (used ?? []).map((s) => s.name) };
  });

  // เพิ่มเหรียญ: สร้าง strategies + indicator_settings (ชุดค่าหลัก) แล้วเริ่ม engine ถ้าเลือกเปิด
  fastify.post<{ Body: { symbol: string; quantity: number; name?: string; enabled?: boolean } }>(
    "/api/coins",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["symbol", "quantity"],
          properties: {
            symbol: { type: "string", pattern: "^[A-Za-z0-9]{2,30}$" },
            quantity: { type: "number", exclusiveMinimum: 0 },
            name: { type: "string", pattern: "^[a-z0-9_-]{2,40}$" },
            enabled: bool,
          },
        },
      },
    },
    async (req, reply) => {
      const symbol = req.body.symbol.toUpperCase();
      const { quantity, enabled = false } = req.body;
      const fail = (code: number, error: string) => reply.code(code).send({ ok: false, error });

      const info = await getSymbolInfo(symbol);
      if (!tradable(info)) return fail(400, `ไม่พบ ${symbol} ใน USDⓈ-M perpetual ที่เทรดได้`);
      const bad = validateQty(info, quantity, await getPrice(symbol));
      if (bad) return fail(400, bad);
      // engine ดึงกราฟจาก market data endpoint (mainnet) → ต้องมีข้อมูลด้วย (limit 2: แท่งล่าสุดยังไม่ปิดจะถูกตัด)
      try {
        if (!(await fetchKlines(symbol, DEFAULT_SETTINGS.interval, { limit: 2 })).length) throw new Error("no data");
      } catch {
        return fail(400, `ดึงกราฟ ${symbol} จาก market data ไม่ได้`);
      }

      const name = req.body.name || `macd-${info.baseAsset.toLowerCase()}`;
      const { data: exists } = await supabase.from("strategies").select("name").eq("name", name).maybeSingle();
      if (exists) return fail(409, `มี strategy ชื่อ ${name} อยู่แล้ว`);
      if (enabled) {
        const other = await symbolConflict(symbol, name);
        if (other) return fail(409, `${symbol} มี engine ของ ${other} เปิดอยู่แล้ว — เพิ่มแบบปิดไว้ก่อน หรือปิดตัวนั้น`);
      }

      const { error: sErr } = await supabase.from("strategies").insert({
        name,
        symbol,
        enabled: true, // ระดับ processSignal — การเปิด/ปิดเทรดอัตโนมัติคุมด้วย indicator_settings.enabled
        webhook_secret: crypto.randomBytes(16).toString("hex"),
        fixed_quantity: quantity,
      });
      if (sErr) return fail(400, `สร้าง strategy ไม่สำเร็จ: ${sErr.message}`);

      const { data: settings, error: iErr } = await supabase
        .from("indicator_settings")
        .insert({ strategy_name: name, ...DEFAULT_SETTINGS, enabled, updated_at: new Date().toISOString() })
        .select()
        .single();
      if (iErr) {
        await supabase.from("strategies").delete().eq("name", name);
        return fail(400, `สร้าง settings ไม่สำเร็จ: ${iErr.message}`);
      }

      if (enabled) await reloadEngine(name);
      return { ok: true, name, settings };
    }
  );

  // แก้ขนาดออเดอร์ต่อไม้ (strategies.fixed_quantity) — มีผลกับไม้ถัดไป
  fastify.patch<{ Params: { name: string }; Body: { fixed_quantity: number } }>(
    "/api/strategies/:name",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["fixed_quantity"],
          properties: { fixed_quantity: { type: "number", exclusiveMinimum: 0 } },
        },
      },
    },
    async (req, reply) => {
      const { data: strat } = await supabase.from("strategies").select("symbol").eq("name", req.params.name).maybeSingle();
      if (!strat) return reply.code(404).send({ ok: false, error: "ไม่พบ strategy" });
      const info = await getSymbolInfo(strat.symbol);
      if (info) {
        const bad = validateQty(info, req.body.fixed_quantity, await getPrice(strat.symbol));
        if (bad) return reply.code(400).send({ ok: false, error: bad });
      }
      const { error } = await supabase
        .from("strategies")
        .update({ fixed_quantity: req.body.fixed_quantity })
        .eq("name", req.params.name);
      if (error) return reply.code(400).send({ ok: false, error: error.message });
      return { ok: true };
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
