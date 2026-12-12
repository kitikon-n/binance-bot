// Backtest / grid search ของ MACD 2 TF (+ ADX filter + ATR SL/TP) — replay ผ่าน MacdStrategy ตัวเดียวกับ engine
//
//   npm run optimize:macd macd-eth interval=5m days=365 test-days=90     (grid search)
//   npm run backtest:macd macd-eth interval=5m use_adx=true adx_min=25    (รันค่าเดียว + รายละเอียด)
//
// k=v ที่ไม่ใช่ option (days, test-days, fee, top, min-train, min-test) = override setting จาก DB
// ผลแต่ละไม้คิดต่อ 1 หน่วย (fixed_quantity) — ซ้อนไม้ = หลายหน่วย, fee ต่อข้าง default 0.05% (taker)
// SL = ราคา stop บน Binance (gap เลย → ราคา open), TP / MACD exit = ราคาปิดแท่ง (engine ส่ง MARKET)
// ผล grid บันทึกที่ .cache/optimize_macd_<strategy>_<interval>.json

import { writeFileSync } from "node:fs";
import type { IndicatorSettingsRow } from "../src/engine.js";
import type { Bar } from "../src/indicators/emaCross.js";
import { MacdStrategy, MacdTrendFilter, type MacdTrend } from "../src/indicators/macd.js";
import { intervalMs } from "../src/market/klines.js";
import { WARMUP_BARS, applyOverrides, fmt as f, loadKlines, loadStrategy } from "./backtestCore.js";

const TREND_WARMUP = 500;

const GRID = {
  trend: [
    ["1h", 12, 26, 9],
    ["1h", 34, 144, 9],
    ["4h", 12, 26, 9],
    ["4h", 34, 144, 9],
  ] as [string, number, number, number][],
  entry: [
    [12, 26, 9],
    [19, 39, 9],
    [8, 21, 5],
  ],
  // หน่วยเป็น × median true range ของแท่ง (แปลงเป็นราคา) — ใช้ได้ข้าม symbol / ช่วงราคา
  thrAtr: [0, 0.05, 0.1, 0.2],
  adx: [null, [20, false], [20, true], [25, true], [30, true]] as ([number, boolean] | null)[],
  atr: [null, [1.5, 0], [1.5, 3], [2, 0], [2, 4], [3, 0], [3, 6], [1, 2]] as ([number, number] | null)[],
  pyramid: [true, false],
};

// ─── args ─────────────────────────────────────────────────────

function parseArgs() {
  const out = { strategy: "", single: false, days: 365, testDays: 90, fee: 0.05, top: 20, minTrain: 80, minTest: 20, sets: [] as string[] };
  for (const raw of process.argv.slice(2)) {
    const a = raw.replace(/^--/, "");
    const [k, v] = a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, ""];
    if (k === "single") out.single = true;
    else if (k === "days") out.days = Number(v);
    else if (k === "test-days") out.testDays = Number(v);
    else if (k === "fee") out.fee = Number(v);
    else if (k === "top") out.top = Number(v);
    else if (k === "min-train") out.minTrain = Number(v);
    else if (k === "min-test") out.minTest = Number(v);
    else if (v) out.sets.push(`${k}=${v}`);
    else out.strategy ||= k;
  }
  if (!out.strategy) throw new Error("ต้องระบุชื่อ strategy");
  return out;
}

// ─── simulation ───────────────────────────────────────────────

interface Trade {
  side: "long" | "short";
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  reason: string;
  stacked: boolean;
}

// trend ของแท่ง TF ใหญ่ล่าสุดที่ปิดก่อนแท่งเข้าเปิด (เหมือน MacdRunner.trendAt)
function trendSeries(main: Bar[], trendBars: Bar[], fast: number, slow: number, signal: number): MacdTrend[] {
  const filter = new MacdTrendFilter(fast, slow, signal);
  const out: MacdTrend[] = [];
  let j = 0;
  let cur: MacdTrend = "NEUTRAL";
  for (const bar of main) {
    while (j < trendBars.length && trendBars[j].closeTime < bar.openTime) cur = filter.update(trendBars[j++]).trend;
    out.push(cur);
  }
  return out;
}

function simulate(s: IndicatorSettingsRow, main: Bar[], trend: MacdTrend[], measureFrom: number): Trade[] {
  const strat = new MacdStrategy(s);
  const open: Record<"long" | "short", { entry: number; time: number; stacked: boolean }[]> = { long: [], short: [] };
  const trades: Trade[] = [];

  const close = (side: "long" | "short", bar: Bar, price: number, reason: string) => {
    for (const p of open[side]) {
      if (p.time < measureFrom) continue;
      trades.push({ side, entryTime: p.time, exitTime: bar.openTime, entry: p.entry, exit: price, reason, stacked: p.stacked });
    }
    open[side] = [];
  };

  for (let i = 0; i < main.length; i++) {
    const bar = main[i];
    const res = strat.onBar(bar, trend[i]);
    // ลำดับเดียวกับ MacdRunner.dispatch: close ก่อน open
    if (res.closeLong) close("long", bar, res.closeLongPrice!, res.closeLongReason!);
    if (res.closeShort) close("short", bar, res.closeShortPrice!, res.closeShortReason!);
    if (res.buy) open.long.push({ entry: bar.close, time: bar.openTime, stacked: open.long.length > 0 });
    if (res.sell) open.short.push({ entry: bar.close, time: bar.openTime, stacked: open.short.length > 0 });
  }
  return trades;
}

// ─── stats ────────────────────────────────────────────────────

interface Stats {
  n: number;
  winRate: number;
  avgPct: number;
  totalPct: number;
  pf: number;
  maxDd: number;
}

function pnl(t: Trade, fee: number) {
  return ((t.exit - t.entry) / t.entry) * 100 * (t.side === "long" ? 1 : -1) - 2 * fee;
}

function stats(trades: Trade[], fee: number): Stats {
  const sorted = [...trades].sort((a, b) => a.exitTime - b.exitTime);
  const ps = sorted.map((t) => pnl(t, fee));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const wins = ps.filter((p) => p > 0);
  const losses = ps.filter((p) => p <= 0);
  let eq = 0, peak = 0, maxDd = 0;
  for (const p of ps) {
    eq += p;
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, peak - eq);
  }
  return {
    n: ps.length,
    winRate: ps.length ? (wins.length / ps.length) * 100 : 0,
    avgPct: ps.length ? sum(ps) / ps.length : 0,
    totalPct: sum(ps),
    pf: losses.length ? sum(wins) / Math.abs(sum(losses)) : Infinity,
    maxDd,
  };
}

const label = (s: IndicatorSettingsRow) =>
  `trend ${s.macd_trend_interval} ${s.macd_trend_fast}/${s.macd_trend_slow}/${s.macd_trend_signal} | ` +
  `entry ${s.macd_entry_fast}/${s.macd_entry_slow}/${s.macd_entry_signal} thr ${f(s.macd_hist_threshold, 3)} | ` +
  `ADX ${s.use_adx ? `≥${s.adx_min}${s.adx_di_confirm ? "+DI" : ""}` : "off"} | ` +
  `ATR ${s.use_atr_sl ? `SL×${s.atr_sl_mult} TP×${s.atr_tp_mult || "-"}` : "off"} | pyr ${s.macd_pyramid ? "on" : "off"}`;

// ─── main ─────────────────────────────────────────────────────

async function main() {
  const args = parseArgs();
  const { settings: dbRow, symbol } = await loadStrategy(args.strategy);
  // คอลัมน์ใหม่ (sql/004) อาจยังไม่มีใน DB → เติม default ก่อน override
  const defaults: Partial<IndicatorSettingsRow> = {
    macd_pyramid: true, use_adx: false, adx_len: 14, adx_smooth: 14, adx_min: 20, adx_di_confirm: true,
    use_atr_sl: false, atr_len: 14, atr_sl_mult: 2, atr_tp_mult: 0,
  };
  const base = { ...defaults, ...dbRow } as IndicatorSettingsRow;
  applyOverrides(base, args.sets);

  const mainMs = intervalMs(base.interval);
  const end = Math.floor(Date.now() / mainMs) * mainMs;
  const measureFrom = end - args.days * 86_400_000;
  const testFrom = end - args.testDays * 86_400_000;
  const start = measureFrom - WARMUP_BARS * mainMs;

  console.log(`MACD ${args.single ? "backtest" : "optimize"} ${args.strategy} ${symbol} ${base.interval} | fee ${args.fee}%/ข้าง`);
  console.log(`  วัดผล ${new Date(measureFrom).toISOString().slice(0, 10)} → ${new Date(end).toISOString().slice(0, 10)}` +
    (args.single ? "" : ` (test ตั้งแต่ ${new Date(testFrom).toISOString().slice(0, 10)})`));

  const main = await loadKlines(symbol, base.interval, start, end);
  const trendData = new Map<string, Bar[]>();
  const getTrendBars = async (tf: string) => {
    if (!trendData.has(tf)) trendData.set(tf, await loadKlines(symbol, tf, start - TREND_WARMUP * intervalMs(tf), end));
    return trendData.get(tf)!;
  };

  if (args.single) {
    const trend = trendSeries(main, await getTrendBars(base.macd_trend_interval), base.macd_trend_fast, base.macd_trend_slow, base.macd_trend_signal);
    const trades = simulate(base, main, trend, measureFrom);
    report(base, trades, args.fee, testFrom);
    return;
  }

  // threshold เป็น × median TR ของช่วงวัดผล → ราคา
  const atrRef = medianTr(main.filter((b) => b.openTime >= measureFrom));
  console.log(`  median TR ${base.interval} = ${f(atrRef, 3)} → threshold ${GRID.thrAtr.map((x) => f(x * atrRef, 3)).join(" / ")}`);

  const trends = new Map<string, MacdTrend[]>();
  for (const [tf, a, b, c] of GRID.trend) {
    if (intervalMs(tf) <= mainMs) continue;
    trends.set(`${tf}_${a}_${b}_${c}`, trendSeries(main, await getTrendBars(tf), a, b, c));
  }

  const results: { s: IndicatorSettingsRow; train: Stats; test: Stats; all: Stats }[] = [];
  const t0 = Date.now();
  let i = 0;
  for (const [tf, tFast, tSlow, tSig] of GRID.trend) {
    const trend = trends.get(`${tf}_${tFast}_${tSlow}_${tSig}`);
    if (!trend) continue;
    for (const [eFast, eSlow, eSig] of GRID.entry)
      for (const thr of GRID.thrAtr)
        for (const adx of GRID.adx)
          for (const atr of GRID.atr)
            for (const pyramid of GRID.pyramid) {
              const s: IndicatorSettingsRow = {
                ...base,
                macd_trend_interval: tf, macd_trend_fast: tFast, macd_trend_slow: tSlow, macd_trend_signal: tSig,
                macd_entry_fast: eFast, macd_entry_slow: eSlow, macd_entry_signal: eSig,
                macd_hist_threshold: +(thr * atrRef).toPrecision(3),
                use_adx: !!adx, adx_min: adx?.[0] ?? base.adx_min, adx_di_confirm: adx?.[1] ?? base.adx_di_confirm,
                use_atr_sl: !!atr, atr_sl_mult: atr?.[0] ?? base.atr_sl_mult, atr_tp_mult: atr?.[1] ?? base.atr_tp_mult,
                macd_pyramid: pyramid,
              };
              const trades = simulate(s, main, trend, measureFrom);
              results.push({
                s,
                train: stats(trades.filter((t) => t.entryTime < testFrom), args.fee),
                test: stats(trades.filter((t) => t.entryTime >= testFrom), args.fee),
                all: stats(trades, args.fee),
              });
              if (++i % 200 === 0) process.stdout.write(`\r  ${i} combos (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
            }
  }
  process.stdout.write(`\r  ${i} combos เสร็จใน ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
  writeFileSync(`.cache/optimize_macd_${args.strategy}_${base.interval}.json`, JSON.stringify(results));

  // จัดอันดับจาก train เท่านั้น — test ไว้ดูว่ารอดนอกช่วงที่ใช้เลือกไหม
  const ranked = results
    .filter((r) => r.train.n >= args.minTrain && r.test.n >= args.minTest)
    .sort((a, b) => b.train.pf - a.train.pf);
  const pos = ranked.filter((r) => r.train.totalPct > 0);
  const both = pos.filter((r) => r.test.totalPct > 0);
  console.log(`\nผ่านเกณฑ์จำนวนไม้ ${ranked.length} | train กำไร ${pos.length} | train+test กำไรทั้งคู่ ${both.length}`);

  const show = (title: string, rows: typeof ranked) => {
    console.log(`\n${title}`);
    console.log(`${"#".padStart(3)}  ${"train: n".padStart(8)} ${"win%".padStart(5)} ${"PF".padStart(5)} ${"Σ%".padStart(7)} ${"DD%".padStart(6)}   ${"test: n".padStart(7)} ${"win%".padStart(5)} ${"PF".padStart(5)} ${"Σ%".padStart(7)} ${"DD%".padStart(6)}   setting`);
    rows.slice(0, args.top).forEach((r, k) => {
      const a = r.train, b = r.test;
      console.log(
        `${String(k + 1).padStart(3)}  ${String(a.n).padStart(8)} ${f(a.winRate, 1).padStart(5)} ${f(a.pf).padStart(5)} ${f(a.totalPct, 1).padStart(7)} ${f(a.maxDd, 1).padStart(6)}   ` +
          `${String(b.n).padStart(7)} ${f(b.winRate, 1).padStart(5)} ${f(b.pf).padStart(5)} ${f(b.totalPct, 1).padStart(7)} ${f(b.maxDd, 1).padStart(6)}   ${label(r.s)}`
      );
    });
  };
  show(`Top ${args.top} ตาม PF ช่วง train`, ranked);
  show(`Top ${args.top} ตาม PF train ที่ test ก็กำไร (PF test ≥ 1.1)`, both.filter((r) => r.test.pf >= 1.1));
  // ทนทาน: PF ต่ำสุดของ 2 ช่วงสูงสุด
  show(`Top ${args.top} ตาม min(PF train, PF test)`, [...ranked].sort((a, b) => Math.min(b.train.pf, b.test.pf) - Math.min(a.train.pf, a.test.pf)));

  const cur = results.find((r) => label(r.s) === label(base));
  if (cur) console.log(`\nค่าปัจจุบันใน DB: train PF ${f(cur.train.pf)} Σ${f(cur.train.totalPct, 1)}% | test PF ${f(cur.test.pf)} Σ${f(cur.test.totalPct, 1)}%`);
}

function medianTr(bars: Bar[]) {
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], pc = bars[i - 1].close;
    trs.push(Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)));
  }
  const sorted = trs.sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function report(s: IndicatorSettingsRow, trades: Trade[], fee: number, testFrom: number) {
  console.log(`  ${label(s)}`);
  const all = stats(trades, fee);
  const line = (name: string, st: Stats) =>
    console.log(`  ${name.padEnd(14)} n ${String(st.n).padStart(5)} | win ${f(st.winRate, 1).padStart(5)}% | PF ${f(st.pf).padStart(5)} | avg ${f(st.avgPct, 3).padStart(7)}% | Σ ${f(st.totalPct, 1).padStart(7)}% | maxDD ${f(st.maxDd, 1)}%`);
  console.log("");
  line("ทั้งหมด", all);
  line("long", stats(trades.filter((t) => t.side === "long"), fee));
  line("short", stats(trades.filter((t) => t.side === "short"), fee));
  line("ไม้ซ้อน", stats(trades.filter((t) => t.stacked), fee));
  line("90 วันล่าสุด", stats(trades.filter((t) => t.entryTime >= testFrom), fee));
  console.log("\n  ปิดด้วย");
  for (const r of [...new Set(trades.map((t) => t.reason))]) line(`  ${r}`, stats(trades.filter((t) => t.reason === r), fee));
  console.log("\n  รายเดือน");
  const months = new Map<string, Trade[]>();
  for (const t of trades) {
    const m = new Date(t.entryTime).toISOString().slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), t]);
  }
  for (const [m, ts] of [...months].sort()) line(`  ${m}`, stats(ts, fee));
  const hold = trades.map((t) => (t.exitTime - t.entryTime) / 60_000);
  console.log(`\n  ถือเฉลี่ย ${f(hold.reduce((a, b) => a + b, 0) / (hold.length || 1), 0)} นาที`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
