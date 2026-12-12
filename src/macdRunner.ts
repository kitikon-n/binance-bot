import { processSignal } from "./processor.js";
import { getPositions } from "./binance.js";
import type { Bar } from "./indicators/emaCross.js";
import {
  MacdStrategy,
  MacdTrendFilter,
  type MacdResult,
  type MacdTrend,
  type MacdValue,
} from "./indicators/macd.js";
import {
  fetchKlines,
  intervalMs,
  subscribeKlines,
  type KlineSubscription,
} from "./market/klines.js";
import type { EngineEvent, IndicatorSettingsRow, Runner, RunnerStatus } from "./engine.js";

const ENTRY_BACKFILL = 1000;
const TREND_BACKFILL = 500;
const RETRY_MS = 60_000;

// ─── MACD 2 TF: trend จาก TF ใหญ่ (macd_trend_interval), เข้า/ออกจาก TF เล็ก (interval) ───

export class MacdRunner implements Runner {
  private strat: MacdStrategy;
  private trendFilter: MacdTrendFilter;
  private trendHist: { openTime: number; closeTime: number; trend: MacdTrend; value: MacdValue }[] = [];
  private lastEntry = 0;
  private lastTrend = 0;
  private sub: KlineSubscription | null = null;
  private chain: Promise<void> = Promise.resolve();
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private entryMs: number;
  private trendMs: number;

  state: RunnerStatus["state"] = "starting";
  error: string | null = null;
  startedAt: string | null = null;
  events: EngineEvent[] = [];

  constructor(
    readonly settings: IndicatorSettingsRow,
    readonly symbol: string,
    private readonly secret: string
  ) {
    this.strat = this.newStrategy();
    this.trendFilter = this.newTrendFilter();
    this.entryMs = intervalMs(settings.interval);
    this.trendMs = intervalMs(settings.macd_trend_interval);
  }

  private newStrategy() {
    return new MacdStrategy(this.settings);
  }

  private newTrendFilter() {
    const s = this.settings;
    return new MacdTrendFilter(s.macd_trend_fast, s.macd_trend_slow, s.macd_trend_signal);
  }

  private log(msg: string) {
    console.log(`[macd:${this.settings.strategy_name}] ${msg}`);
  }

  async start() {
    const s = this.settings;
    this.state = "starting";
    try {
      // 1) warm-up: replay TF ใหญ่ก่อน แล้วค่อย TF เล็ก
      const trendBars = await fetchKlines(this.symbol, s.macd_trend_interval, { limit: TREND_BACKFILL });
      for (const b of trendBars) this.applyTrend(b);
      const entryBars = await fetchKlines(this.symbol, s.interval, { limit: ENTRY_BACKFILL });
      for (const b of entryBars) this.applyEntry(b);
      if (this.stopped) return;

      // 2) position จริงบน Binance สำคัญกว่า state จาก replay (SL อาจโดนไปแล้ว / ไม่มี SL → ต้องปิดให้ได้)
      try {
        const { longAmt, shortAmt } = await getPositions(this.symbol);
        this.strat.syncPositions(longAmt > 0, shortAmt > 0);
        this.log(`positions synced: LONG ${longAmt}, SHORT ${shortAmt}`);
      } catch (err) {
        this.log(`position sync failed (ใช้ state จาก replay): ${err}`);
      }

      this.log(
        `warm-up done: ${entryBars.length} × ${s.interval}, ${trendBars.length} × ${s.macd_trend_interval}` +
          `, trend = ${this.trendAt(Date.now())?.trend ?? "NEUTRAL"}`
      );

      // 3) live stream
      this.sub = subscribeKlines(
        [
          { symbol: this.symbol, interval: s.macd_trend_interval },
          { symbol: this.symbol, interval: s.interval },
        ],
        (symbol, interval, bar) => {
          this.chain = this.chain
            .then(() => this.onLiveBar(symbol, interval, bar))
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
    this.strat = this.newStrategy();
    this.trendFilter = this.newTrendFilter();
    this.trendHist = [];
    this.lastEntry = 0;
    this.lastTrend = 0;
    void this.start();
  }

  stop() {
    this.stopped = true;
    this.state = "stopped";
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.sub?.close();
  }

  status(): RunnerStatus {
    return {
      type: "macd",
      strategy: this.settings.strategy_name,
      symbol: this.symbol,
      interval: this.settings.interval,
      state: this.state,
      error: this.error,
      connected: this.sub?.connected ?? false,
      startedAt: this.startedAt,
      indicator: this.strat.snapshot(),
      events: this.events,
    };
  }

  // ─── bar handling ───────────────────────────────────────────

  private async onLiveBar(symbol: string, interval: string, bar: Bar) {
    if (this.stopped || symbol !== this.symbol) return;
    const s = this.settings;

    if (interval === s.macd_trend_interval) {
      await this.fillGap(interval, this.lastTrend, this.trendMs, bar.openTime, (b) => this.applyTrend(b));
      this.applyTrend(bar);
    }

    if (interval === s.interval) {
      await this.fillGap(interval, this.lastEntry, this.entryMs, bar.openTime, async (b) => {
        const res = this.applyEntry(b);
        if (res) await this.dispatch(b, res);
      });
      const res = this.applyEntry(bar);
      if (res) await this.dispatch(bar, res);
    }
  }

  private async fillGap(
    interval: string,
    last: number,
    ms: number,
    nextOpen: number,
    apply: (b: Bar) => void | Promise<void>
  ) {
    if (!last || nextOpen <= last + ms) return;
    this.log(`gap ${interval}: ${(nextOpen - last) / ms - 1} bars, backfilling`);
    const bars = await fetchKlines(this.symbol, interval, {
      startTime: last + ms,
      endTime: nextOpen - 1,
      limit: 1000,
    });
    for (const b of bars) await apply(b);
  }

  private applyTrend(bar: Bar) {
    if (bar.openTime <= this.lastTrend) return;
    this.lastTrend = bar.openTime;
    const { trend, value } = this.trendFilter.update(bar);
    this.trendHist.push({ openTime: bar.openTime, closeTime: bar.closeTime, trend, value });
    if (this.trendHist.length > 1000) this.trendHist.shift();
  }

  // trend ของแท่ง TF ใหญ่ล่าสุดที่ "ปิดก่อน" เวลานี้ (ไม่ repaint)
  private trendAt(time: number) {
    for (let i = this.trendHist.length - 1; i >= 0; i--) {
      if (this.trendHist[i].closeTime < time) return this.trendHist[i];
    }
    return null;
  }

  private applyEntry(bar: Bar): MacdResult | null {
    if (bar.openTime <= this.lastEntry) return null; // กันแท่งซ้ำ
    this.lastEntry = bar.openTime;
    const t = this.trendAt(bar.openTime);
    return this.strat.onBar(
      bar,
      t?.trend ?? "NEUTRAL",
      t ? { barTime: t.openTime, value: t.value } : undefined
    );
  }

  // ─── ส่งสัญญาณเข้า processSignal ────────────────────────────

  private async dispatch(bar: Bar, res: MacdResult) {
    const actions: { action: string; reason?: string }[] = [];
    if (res.closeLong) actions.push({ action: "close_long", reason: res.closeLongReason });
    if (res.closeShort) actions.push({ action: "close_short", reason: res.closeShortReason });
    if (res.buy) actions.push({ action: "open_long" });
    if (res.sell) actions.push({ action: "open_short" });
    if (!actions.length) return;

    const age = Date.now() - bar.closeTime;
    const stale = age > this.entryMs + 30_000;

    const { long, short } = this.strat.levels;
    for (const { action, reason } of actions) {
      const isClose = action.startsWith("close");
      // เปิดไม้ + use_atr_sl → processSignal วาง STOP_MARKET ที่ levels.sl บน Binance
      const levels = isClose ? undefined : (action === "open_long" ? long : short) ?? undefined;
      // แท่งเก่า: ไม่เปิดไม้ใหม่ แต่ยังปิดไม้ (ไม่มี SL → ปิดช้าดีกว่าไม่ปิด)
      const skip = stale && !isClose;
      const note = stale ? `stale (${Math.round(age / 1000)}s)${skip ? " — not sent" : ""}` : undefined;
      this.pushEvent({
        time: new Date().toISOString(),
        barTime: bar.openTime,
        action,
        price: bar.close,
        reason: [reason, note].filter(Boolean).join(" · ") || undefined,
      });
      if (skip) {
        this.log(`skip stale ${action} @ ${bar.close} (bar closed ${Math.round(age / 1000)}s ago)`);
        continue;
      }

      this.log(`${action} @ ${bar.close}${reason ? ` (${reason})` : ""}${levels ? ` SL ${levels.sl.toFixed(4)}` : ""}`);
      await processSignal({
        strategy: this.settings.strategy_name,
        secret: this.secret,
        symbol: this.symbol,
        action,
        use_trend_filter: false,
        source: "engine",
        bar_time: new Date(bar.openTime).toISOString(),
        price: bar.close,
        close_reason: reason ?? null,
        levels,
      });
    }
  }

  private pushEvent(e: EngineEvent) {
    this.events.unshift(e);
    if (this.events.length > 50) this.events.pop();
  }
}
