// ─── Scalp engine: 1 runner ต่อแถว scalp_settings ที่ enabled ─────────────
// แยกจาก EMA engine (src/engine.ts) — ใช้ร่วมแค่ kline stream และ processSignal()

import { supabase } from "../supabase.js";
import { processSignal } from "../processor.js";
import type { Bar } from "../indicators/emaCross.js";
import { fetchKlines, subscribeKlines, type KlineSubscription } from "../market/klines.js";
import { MIN_MS } from "./sessions.js";
import { SCALP_DEFAULTS, type ScalpSettingsRow } from "./settings.js";
import { SETUP_LABEL, ScalpStrategy, type ScalpResult, type ScalpSnapshot } from "./strategy.js";
import { riskQuantity } from "./sizing.js";

const INTERVAL = "1m";
const BACKFILL = 1500; // ~25 ชม. — ครอบคลุม VWAP / Asian range ตั้งแต่ 00:00 UTC
const RETRY_MS = 60_000;

export interface ScalpEvent {
  time: string;
  barTime: number;
  action: string;
  price: number;
  reason?: string;
}

export interface ScalpRunnerStatus {
  strategy: string;
  symbol: string;
  state: "starting" | "running" | "error" | "stopped";
  error: string | null;
  connected: boolean;
  startedAt: string | null;
  snapshot: ScalpSnapshot | null;
  events: ScalpEvent[];
}

class ScalpRunner {
  private strat: ScalpStrategy;
  private last = 0;
  private sub: KlineSubscription | null = null;
  private chain: Promise<void> = Promise.resolve();
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  state: ScalpRunnerStatus["state"] = "starting";
  error: string | null = null;
  startedAt: string | null = null;
  events: ScalpEvent[] = [];

  constructor(
    readonly settings: ScalpSettingsRow,
    readonly symbol: string,
    private readonly secret: string
  ) {
    this.strat = new ScalpStrategy(settings);
  }

  private log(msg: string) {
    console.log(`[scalp:${this.settings.strategy_name}] ${msg}`);
  }

  async start() {
    this.state = "starting";
    try {
      // warm-up: replay เพื่อสร้าง ATR / VWAP / range / state ของวันนี้ (ไม่ส่ง order)
      const bars = await fetchKlines(this.symbol, INTERVAL, { limit: BACKFILL });
      for (const b of bars) this.apply(b);
      if (this.stopped) return;
      this.log(`warm-up done: ${bars.length} × ${INTERVAL}`);

      this.sub = subscribeKlines(
        [{ symbol: this.symbol, interval: INTERVAL }],
        (_symbol, _interval, bar) => {
          this.chain = this.chain
            .then(() => this.onLiveBar(bar))
            .catch((err) => this.log(`bar handler error: ${err}`));
        },
        (msg) => this.log(msg)
      );
      this.state = "running";
      this.error = null;
      this.startedAt = new Date().toISOString();
    } catch (err) {
      this.state = "error";
      this.error = err instanceof Error ? err.message : String(err);
      this.log(`start failed: ${this.error} — retry in ${RETRY_MS / 1000}s`);
      if (!this.stopped) this.retryTimer = setTimeout(() => this.restart(), RETRY_MS);
    }
  }

  private restart() {
    if (this.stopped) return;
    this.strat = new ScalpStrategy(this.settings);
    this.last = 0;
    void this.start();
  }

  stop() {
    this.stopped = true;
    this.state = "stopped";
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.sub?.close();
  }

  status(): ScalpRunnerStatus {
    return {
      strategy: this.settings.strategy_name,
      symbol: this.symbol,
      state: this.state,
      error: this.error,
      connected: this.sub?.connected ?? false,
      startedAt: this.startedAt,
      snapshot: this.strat.snapshot(),
      events: this.events,
    };
  }

  private apply(bar: Bar): ScalpResult | null {
    if (bar.openTime <= this.last) return null;
    this.last = bar.openTime;
    return this.strat.onBar(bar);
  }

  private async onLiveBar(bar: Bar) {
    if (this.stopped) return;
    // เติมแท่งที่หายระหว่าง WS หลุด
    if (this.last && bar.openTime > this.last + MIN_MS) {
      this.log(`gap: ${(bar.openTime - this.last) / MIN_MS - 1} bars, backfilling`);
      const gap = await fetchKlines(this.symbol, INTERVAL, {
        startTime: this.last + MIN_MS,
        endTime: bar.openTime - 1,
        limit: 1500,
      });
      for (const b of gap) {
        const r = this.apply(b);
        if (r) await this.dispatch(b, r);
      }
    }
    const res = this.apply(bar);
    if (res) await this.dispatch(bar, res);
  }

  private async dispatch(bar: Bar, res: ScalpResult) {
    const nowIso = new Date().toISOString();
    for (const reason of res.blocked) {
      this.pushEvent({ time: nowIso, barTime: bar.openTime, action: "blocked", price: bar.close, reason });
    }

    const actions: { action: string; reason?: string }[] = [];
    if (res.closeLong) actions.push({ action: "close_long", reason: res.closeLongReason });
    if (res.closeShort) actions.push({ action: "close_short", reason: res.closeShortReason });
    const entryLabel = res.entry ? `${res.entry.session} ${SETUP_LABEL[res.entry.setup]}` : "";
    if (res.buy) actions.push({ action: "open_long", reason: entryLabel });
    if (res.sell) actions.push({ action: "open_short", reason: entryLabel });
    if (!actions.length) return;

    // แท่งเก่า (เติมหลัง WS หลุดนาน) → อัปเดต state อย่างเดียว ไม่ส่ง order
    const age = Date.now() - bar.closeTime;
    const stale = age > MIN_MS + 30_000;

    for (const { action, reason } of actions) {
      const isOpen = action.startsWith("open");
      const levels = isOpen ? this.strat.levelsOf() : null;
      const exitR = !isOpen && res.exitTrade ? ` ${res.exitTrade.r.toFixed(2)}R` : "";

      if (stale) {
        this.pushEvent({ time: nowIso, barTime: bar.openTime, action, price: bar.close, reason: `stale (${Math.round(age / 1000)}s) — not sent` });
        this.log(`skip stale ${action} @ ${bar.close}`);
        continue;
      }

      // ขนาด position
      let quantity: string | undefined;
      if (isOpen && this.settings.sizing === "risk" && levels) {
        try {
          const q = await riskQuantity(this.symbol, this.settings, levels.entry, levels.sl);
          if (!q.ok) {
            this.pushEvent({ time: nowIso, barTime: bar.openTime, action, price: bar.close, reason: `sizing: ${q.error} — not sent` });
            this.log(`skip ${action}: sizing ${q.error}`);
            continue;
          }
          quantity = q.quantity;
        } catch (err) {
          this.pushEvent({ time: nowIso, barTime: bar.openTime, action, price: bar.close, reason: `sizing error: ${err} — not sent` });
          this.log(`skip ${action}: sizing error ${err}`);
          continue;
        }
      }

      this.pushEvent({
        time: nowIso,
        barTime: bar.openTime,
        action,
        price: bar.close,
        reason: `${reason ?? ""}${exitR}${quantity ? ` qty=${quantity}` : ""}`.trim(),
      });
      this.log(`${action} @ ${bar.close} (${reason ?? ""}${exitR})`);

      await processSignal(
        {
          strategy: this.settings.strategy_name,
          secret: this.secret,
          symbol: this.symbol,
          action,
          use_trend_filter: false, // ตัวกรองของ scalp อยู่ใน ScalpStrategy แล้ว
          source: "scalp",
          bar_time: new Date(bar.openTime).toISOString(),
          price: bar.close,
          close_reason: isOpen ? null : reason ?? null,
          setup: res.entry?.setup ?? res.exitTrade?.setup ?? null,
          session: res.entry?.session ?? res.exitTrade?.session ?? null,
          levels,
        },
        { quantity }
      );
    }
  }

  private pushEvent(e: ScalpEvent) {
    this.events.unshift(e);
    if (this.events.length > 100) this.events.pop();
  }
}

// ─── registry ─────────────────────────────────────────────────

const runners = new Map<string, ScalpRunner>();

// Hedge Mode: position เป็นของ "บัญชี × symbol" — สอง engine เทรด symbol เดียวกันจะปิดไม้กันเอง
async function findSymbolConflict(strategyName: string, symbol: string): Promise<string | null> {
  for (const r of runners.values()) {
    if (r.symbol === symbol && r.settings.strategy_name !== strategyName) {
      return `scalp strategy "${r.settings.strategy_name}" ใช้ ${symbol} อยู่แล้ว`;
    }
  }
  const { data: same } = await supabase.from("strategies").select("name").eq("symbol", symbol);
  const names = (same ?? []).map((s) => s.name);
  if (!names.length) return null;
  const { data: ema } = await supabase
    .from("indicator_settings")
    .select("strategy_name")
    .in("strategy_name", names)
    .eq("enabled", true);
  if (ema?.length) {
    return `EMA engine (${ema.map((e) => e.strategy_name).join(", ")}) เทรด ${symbol} อยู่ — position จะชนกัน ปิด EMA engine ของ symbol นี้ก่อน หรือใช้ symbol อื่น`;
  }
  return null;
}

async function loadAndStart(strategyName: string) {
  const { data: row, error } = await supabase
    .from("scalp_settings")
    .select("*")
    .eq("strategy_name", strategyName)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row || !row.enabled) return;

  const { data: strat, error: stratErr } = await supabase
    .from("strategies")
    .select("name, symbol, webhook_secret")
    .eq("name", strategyName)
    .single();
  if (stratErr || !strat) throw new Error(`Strategy not found: ${strategyName}`);

  // merge กับ default: คอลัมน์ที่ยังไม่มี (ยังไม่ได้รัน migration ใหม่) จะใช้ค่า default แทน undefined
  const settings: ScalpSettingsRow = { ...SCALP_DEFAULTS, ...(row as ScalpSettingsRow), news_times: row.news_times ?? [] };
  const runner = new ScalpRunner(settings, strat.symbol, strat.webhook_secret);
  runners.set(strategyName, runner);

  const conflict = await findSymbolConflict(strategyName, strat.symbol);
  if (conflict) {
    runner.state = "error";
    runner.error = conflict;
    console.error(`[scalp] ${strategyName} not started: ${conflict}`);
    return;
  }
  void runner.start();
}

export async function startScalpEngine() {
  const { data, error } = await supabase.from("scalp_settings").select("strategy_name").eq("enabled", true);
  if (error) {
    // ยังไม่ได้รัน sql/003_scalp_settings.sql → ข้ามไปเงียบ ๆ ไม่ให้ server ล้ม
    console.error(`[scalp] cannot load scalp_settings: ${error.message}`);
    return;
  }
  for (const { strategy_name } of data ?? []) {
    await loadAndStart(strategy_name).catch((err) => console.error(`[scalp] start ${strategy_name} failed: ${err}`));
  }
  console.log(`[scalp] started ${runners.size} runner(s)`);
}

export async function reloadScalpEngine(strategyName: string) {
  runners.get(strategyName)?.stop();
  runners.delete(strategyName);
  await loadAndStart(strategyName);
  console.log(`[scalp] reloaded ${strategyName}`);
}

export function scalpStatus(): ScalpRunnerStatus[] {
  return [...runners.values()].map((r) => r.status());
}
