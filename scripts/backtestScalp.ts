// Backtest ของ 1m Session Scalp — replay klines 1m ผ่าน ScalpStrategy ตัวเดียวกับ engine
//
//   npm run backtest:scalp -- --strategy scalp_btc --days 90
//   npm run backtest:scalp -- --symbol BTCUSDT --days 60 --set use_sweep=false --set or_minutes=30
//   npm run backtest:scalp scalp_btc days=90 use_pullback=true       (รูปแบบนี้ใช้ได้บน PowerShell)
//   npm run backtest:scalp symbol=ETHUSDT days=30                    (ไม่ต้องมีแถวใน DB — ใช้ค่า default)
//   npm run backtest:scalp symbol=XAUUSDT preset=xau                 (preset ค่าเริ่มต้นต่อ symbol — ดู PRESETS)
//
// --strategy  โหลด settings จาก scalp_settings (+ symbol จาก strategies)
// --symbol    ไม่ใช้ DB: ใช้ SCALP_DEFAULTS กับ symbol นี้
// --days      ช่วงที่วัดผล (default 90) — ก่อนหน้านั้น warm-up อีก 1500 แท่ง
// --set k=v   override ค่า setting (ใส่ได้หลายครั้ง)
//
// fee + slippage ใช้ค่า fee_pct / slippage_pct ใน settings (override ได้ด้วย --set)
// klines cache ไว้ที่ .cache/klines/

import { createClient } from "@supabase/supabase-js";
import { fmt as f, loadKlines } from "./backtestCore.js";
import { SCALP_DEFAULTS, type ScalpSettings } from "../src/scalp/settings.js";
import { SETUP_LABEL, ScalpStrategy, type ClosedTrade } from "../src/scalp/strategy.js";
import { SCALP_PRESETS } from "../src/scalp/presets.js";

const WARMUP = 1500;
const MIN = 60_000;

function parseArgs() {
  const a = process.argv.slice(2);
  const out = { strategy: "", symbol: "", preset: "", days: 90, sets: [] as string[] };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--strategy") out.strategy = a[++i];
    else if (a[i] === "--preset") out.preset = a[++i];
    else if (a[i].startsWith("preset=")) out.preset = a[i].slice(7);
    else if (a[i] === "--symbol") out.symbol = a[++i];
    else if (a[i] === "--days") out.days = Number(a[++i]);
    else if (a[i] === "--set") out.sets.push(a[++i]);
    else if (a[i].startsWith("days=")) out.days = Number(a[i].slice(5));
    else if (a[i].startsWith("symbol=")) out.symbol = a[i].slice(7);
    else if (a[i].includes("=")) out.sets.push(a[i]);
    else out.strategy ||= a[i];
  }
  if (out.preset && !SCALP_PRESETS[out.preset]) throw new Error(`ไม่รู้จัก preset: ${out.preset} (มี ${Object.keys(SCALP_PRESETS).join(", ")})`);
  if (out.preset && !out.symbol && !out.strategy) out.symbol = SCALP_PRESETS[out.preset].symbol;
  if (!out.strategy && !out.symbol) throw new Error("ต้องระบุ --strategy <name>, --symbol <SYMBOL> หรือ --preset <name>");
  return out;
}

async function loadSettings(args: ReturnType<typeof parseArgs>): Promise<{ s: ScalpSettings; symbol: string }> {
  if (!args.strategy) {
    const preset = args.preset ? SCALP_PRESETS[args.preset].values : {};
    return { s: { ...SCALP_DEFAULTS, ...preset }, symbol: args.symbol.toUpperCase() };
  }
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data: row, error } = await db.from("scalp_settings").select("*").eq("strategy_name", args.strategy).single();
  if (error || !row) throw new Error(`scalp_settings ไม่พบ ${args.strategy}: ${error?.message}`);
  const { data: strat } = await db.from("strategies").select("symbol").eq("name", args.strategy).single();
  if (!strat) throw new Error(`strategies ไม่พบ ${args.strategy}`);
  const s = { ...SCALP_DEFAULTS } as any;
  for (const k of Object.keys(SCALP_DEFAULTS)) if (row[k] !== undefined && row[k] !== null) s[k] = row[k];
  return { s, symbol: args.symbol || strat.symbol };
}

function applyOverrides(s: ScalpSettings, sets: string[]) {
  for (const kv of sets) {
    const [k, v] = kv.split("=");
    if (!(k in s)) throw new Error(`ไม่รู้จัก setting: ${k}`);
    const cur = (s as any)[k];
    (s as any)[k] =
      typeof cur === "boolean" ? v === "true" : typeof cur === "number" ? Number(v) : Array.isArray(cur) ? v.split(",") : v;
  }
}

function stats(ts: ClosedTrade[]) {
  const rs = ts.map((t) => t.r);
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const wins = rs.filter((r) => r > 0);
  const losses = rs.filter((r) => r <= 0);
  let eq = 0, peak = 0, dd = 0;
  for (const r of rs) {
    eq += r;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  return {
    n: rs.length,
    win: rs.length ? (wins.length / rs.length) * 100 : 0,
    avg: rs.length ? sum(rs) / rs.length : 0,
    total: sum(rs),
    pf: losses.length ? sum(wins) / Math.abs(sum(losses)) : Infinity,
    dd,
  };
}

function table(title: string, groups: Map<string, ClosedTrade[]>) {
  console.log(`\n${title}`);
  console.log(`  ${"".padEnd(16)}${"ไม้".padStart(6)}${"win%".padStart(8)}${"avg R".padStart(9)}${"รวม R".padStart(9)}${"PF".padStart(7)}${"maxDD R".padStart(9)}`);
  for (const [k, ts] of groups) {
    const st = stats(ts);
    const flag = st.n >= 100 ? (st.avg > 0 ? " ✓" : " ✗") : " (ไม้ < 100 — ยังสรุปไม่ได้)";
    console.log(
      `  ${k.padEnd(16)}${String(st.n).padStart(6)}${f(st.win, 1).padStart(8)}${f(st.avg, 3).padStart(9)}${f(st.total, 1).padStart(9)}${f(st.pf, 2).padStart(7)}${f(st.dd, 1).padStart(9)}${flag}`
    );
  }
}

const groupBy = (ts: ClosedTrade[], key: (t: ClosedTrade) => string) => {
  const m = new Map<string, ClosedTrade[]>();
  for (const t of ts) m.set(key(t), [...(m.get(key(t)) ?? []), t]);
  return new Map([...m.entries()].sort(([a], [b]) => a.localeCompare(b)));
};

async function main() {
  const args = parseArgs();
  const { s, symbol } = await loadSettings(args);
  applyOverrides(s, args.sets);

  const end = Math.floor(Date.now() / MIN) * MIN;
  const measureFrom = end - args.days * 86_400_000;
  const start = measureFrom - WARMUP * MIN;

  const be = 2 * s.fee_pct + s.slippage_pct;
  const sessions = [s.use_asia && `Asia(${s.asia_open})`, s.use_london && "London", s.use_ny && `NY(${s.ny_open} ET)`].filter(Boolean).join("/");
  const setups = [
    s.use_pullback && "A", s.use_meanrev && "B", s.use_squeeze && "C", s.use_orb && "D", s.use_sweep && "E", s.use_continuation && "F",
  ].filter(Boolean).join("");
  console.log(
    `Scalp backtest ${args.strategy || args.preset || "(defaults)"} ${symbol} 1m  ${new Date(measureFrom).toISOString().slice(0, 10)} → ${new Date(end).toISOString().slice(0, 10)}`
  );
  console.log(
    `setups ${setups} | ${sessions} window ${s.window_minutes}m | bias ${s.use_bias ? "on" : "off"} | VWAP ${s.vwap_anchor} | ` +
      `fee ${s.fee_pct}%×2 + slip ${s.slippage_pct}% = BE ${f(be, 3)}% | min RR ${s.min_rr} | funding ${s.funding_hours}h`
  );

  const bars = await loadKlines(symbol, "1m", start, end);
  const strat = new ScalpStrategy(s, { recordTrades: true });
  const blocked = new Map<string, number>();
  for (const b of bars) {
    const res = strat.onBar(b);
    if (b.openTime < measureFrom) continue;
    for (const line of res.blocked) {
      // นับเฉพาะเหตุผลแรก (ตัวที่ priority สูงสุด) โดยตัดราคา/ค่าตัวเลขออก
      const reason = line.split(": ")[1]?.split(", ")[0]?.replace(/[\d.]+/g, "#") ?? line;
      blocked.set(reason, (blocked.get(reason) ?? 0) + 1);
    }
  }
  const trades = strat.trades.filter((t) => t.entryTime >= measureFrom);

  const all = stats(trades);
  const by = (r: string) => trades.filter((t) => t.reason === r).length;
  console.log(`\nไม้ทั้งหมด ${all.n}  (long ${trades.filter((t) => t.side === "long").length} / short ${trades.filter((t) => t.side === "short").length})  TP ${by("tp")} | SL ${by("sl")} | invalid ${by("invalid")} | time ${by("time")}`);
  console.log(`Win rate ${f(all.win, 1)}% | Expectancy ${f(all.avg, 3)}R/ไม้ | รวม ${f(all.total, 1)}R | PF ${f(all.pf, 2)} | Max DD ${f(all.dd, 1)}R`);
  console.log(`(R หลังหัก fee + slippage แล้ว; TP ปิดที่ราคา close ของแท่งเหมือน engine, SL ที่ระดับ SL)`);

  table("แยก session × setup (skill หมวด 13.6: เก็บเฉพาะ combo ที่ expectancy > 0 หลัง ≥ 100 ไม้)", groupBy(trades, (t) => `${t.session} ${SETUP_LABEL[t.setup]}`));
  table("แยก setup", groupBy(trades, (t) => SETUP_LABEL[t.setup]));
  table("แยก session", groupBy(trades, (t) => t.session));
  table("รายเดือน", groupBy(trades, (t) => new Date(t.entryTime).toISOString().slice(0, 7)));

  if (blocked.size) {
    console.log(`\nสัญญาณที่ถูกกรองทิ้ง (เหตุผลแรกตามลำดับความสำคัญ)`);
    for (const [r, n] of [...blocked.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
      console.log(`  ${String(n).padStart(5)}  ${r}`);
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
