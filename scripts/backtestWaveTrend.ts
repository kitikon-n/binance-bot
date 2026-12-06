// Backtest ของ "BTC Margin Sniper" (WaveTrend + OB/OS) — src/indicators/waveTrend.ts
//
//   npm run backtest:wt -- --symbol ETHUSDT --days 365
//   npm run backtest:wt ETHUSDT days=365          (รูปแบบนี้ใช้ได้บน PowerShell)
//   npm run backtest:wt ETHUSDT tf=5m sl=0.4 tp=0.6   (รันเฉพาะ TF / SL-TP ที่ระบุ)
//
// ถือทีละ 1 position, สัญญาณทิศเดียวกันซ้ำ = ข้าม, สัญญาณตรงข้าม = ปิด + กลับฝั่ง (ทุกโหมด)
// โหมดออกเพิ่มเติม
//   reverse   : ออกด้วยสัญญาณตรงข้ามอย่างเดียว
//   slX/tpY   : SL/TP % (เช็คด้วย high/low, แท่งเดียวโดนทั้งคู่ = นับ SL)
//   wtx       : wt1 ตัด wt2 สวนทาง position (long → ตัดลง, short → ตัดขึ้น)
//   zero+sl   : wt1 กลับถึง 0 (mean reversion) + SL 1.5%
// เข้า/ออกจากสัญญาณที่ราคาปิดแท่ง, fee ต่อข้าง default 0.05%

import type { Bar } from "../src/indicators/emaCross.js";
import { WaveTrend } from "../src/indicators/waveTrend.js";
import { intervalMs } from "../src/market/klines.js";
import { WARMUP_BARS, loadKlines } from "./backtestCore.js";

interface WtTrade {
  side: "long" | "short";
  tier: 1 | 2;
  entryTime: number;
  exitTime: number;
  pct: number;
}

interface Exit {
  name: string;
  sl?: number;
  tp?: number;
  wtx?: boolean;
  zero?: boolean;
}

function parseArgs() {
  const a = process.argv.slice(2);
  const out = { symbol: "ETHUSDT", days: 365, fee: 0.05, tf: "", sl: NaN, tp: NaN };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--symbol") out.symbol = a[++i];
    else if (a[i] === "--days") out.days = Number(a[++i]);
    else if (a[i] === "--fee") out.fee = Number(a[++i]);
    else if (a[i].startsWith("days=")) out.days = Number(a[i].slice(5));
    else if (a[i].startsWith("fee=")) out.fee = Number(a[i].slice(4));
    else if (a[i].startsWith("tf=")) out.tf = a[i].slice(3);
    else if (a[i].startsWith("sl=")) out.sl = Number(a[i].slice(3));
    else if (a[i].startsWith("tp=")) out.tp = Number(a[i].slice(3));
    else if (/^[A-Z0-9]+$/.test(a[i])) out.symbol = a[i];
  }
  return out;
}

function simulate(bars: Bar[], start: number, directional: boolean, ex: Exit, feePct: number): WtTrade[] {
  const wt = new WaveTrend({
    wt_n1: 8, wt_n2: 16, wt_mild_ob: 40, wt_major_ob: 60, wt_mild_os: -40, wt_major_os: -60,
    wt_directional: directional,
  });
  const fee = (feePct / 100) * 2;
  const trades: WtTrade[] = [];
  let pos: { side: "long" | "short"; tier: 1 | 2; px: number; t: number } | null = null;

  const close = (px: number, t: number) => {
    if (!pos) return;
    const dir = pos.side === "long" ? 1 : -1;
    if (pos.t >= start) {
      trades.push({ side: pos.side, tier: pos.tier, entryTime: pos.t, exitTime: t, pct: (dir * (px - pos.px) / pos.px - fee) * 100 });
    }
    pos = null;
  };

  for (const b of bars) {
    if (pos && ex.sl && b.openTime > pos.t) {
      const long = pos.side === "long";
      const slPx = pos.px * (1 + ((long ? -1 : 1) * ex.sl) / 100);
      const hitSl = long ? b.low <= slPx : b.high >= slPx;
      const tpPx = ex.tp ? pos.px * (1 + ((long ? 1 : -1) * ex.tp) / 100) : NaN;
      const hitTp = ex.tp ? (long ? b.high >= tpPx : b.low <= tpPx) : false;
      if (hitSl) close(slPx, b.closeTime);
      else if (hitTp) close(tpPx, b.closeTime);
    }

    const v = wt.update(b);

    if (pos) {
      const long = pos.side === "long";
      if (ex.wtx && (long ? v.crossDown : v.crossUp)) close(b.close, b.closeTime);
      else if (ex.zero && (long ? v.wt1 >= 0 : v.wt1 <= 0)) close(b.close, b.closeTime);
    }

    if (v.long) {
      if (pos?.side === "short") close(b.close, b.closeTime);
      if (!pos) pos = { side: "long", tier: v.long as 1 | 2, px: b.close, t: b.closeTime };
    } else if (v.short) {
      if (pos?.side === "long") close(b.close, b.closeTime);
      if (!pos) pos = { side: "short", tier: v.short as 1 | 2, px: b.close, t: b.closeTime };
    }
  }
  const last = bars[bars.length - 1];
  close(last.close, last.closeTime);
  return trades;
}

function summarize(trades: WtTrade[], start: number, end: number) {
  const n = trades.length;
  const sum = (a: WtTrade[]) => a.reduce((s, t) => s + t.pct, 0);
  const avg = (a: WtTrade[]) => (a.length ? sum(a) / a.length : NaN);
  const wins = trades.filter((t) => t.pct > 0);
  const gl = -sum(trades.filter((t) => t.pct <= 0));
  let eq = 0, peak = 0, dd = 0;
  for (const t of trades) {
    eq += t.pct;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  const half = (start + end) / 2;
  return {
    n,
    perWk: n / ((end - start) / 86_400_000 / 7),
    win: n ? (wins.length / n) * 100 : 0,
    total: sum(trades),
    avg: avg(trades),
    pf: gl ? sum(wins) / gl : Infinity,
    dd,
    h1: sum(trades.filter((t) => t.entryTime < half)),
    h2: sum(trades.filter((t) => t.entryTime >= half)),
    mild: avg(trades.filter((t) => t.tier === 1)),
    major: avg(trades.filter((t) => t.tier === 2)),
    holdMin: n ? trades.reduce((s, t) => s + (t.exitTime - t.entryTime), 0) / n / 60_000 : 0,
  };
}

const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "-");

async function main() {
  const { symbol, days, fee, tf: onlyTf, sl, tp } = parseArgs();
  const end = Math.floor(Date.now() / 60_000) * 60_000;
  const start = end - days * 86_400_000;

  const exits: Exit[] = Number.isFinite(sl) && Number.isFinite(tp) ? [{ name: `sl${sl}/tp${tp}`, sl, tp }] : [
    { name: "reverse" },
    { name: "sl1/tp2", sl: 1, tp: 2 },
    { name: "sl1.5/tp3", sl: 1.5, tp: 3 },
    { name: "wtx", wtx: true },
    { name: "zero+sl1.5", zero: true, sl: 1.5 },
  ];

  console.log(`\n${symbol} ${days} วัน, fee ${fee}%/ข้าง — % ต่อ notional ของแต่ละไม้ (รวมแบบไม่ทบต้น)`);
  console.log(
    "config".padEnd(30) + "n".padStart(5) + "/wk".padStart(6) + "win%".padStart(7) + "sum%".padStart(8) + "avg%".padStart(7) +
      "PF".padStart(6) + "DD%".padStart(7) + "H1%".padStart(8) + "H2%".padStart(8) + "mild".padStart(7) + "major".padStart(7) + "holdm".padStart(7)
  );

  let pos = 0, both = 0, total = 0;
  for (const tf of onlyTf ? [onlyTf] : ["5m", "15m", "1h", "4h"]) {
    const bars = await loadKlines(symbol, tf, start - WARMUP_BARS * intervalMs(tf), end);
    for (const directional of [false, true])
      for (const ex of exits) {
        const r = summarize(simulate(bars, start, directional, ex, fee), start, end);
        total++;
        if (r.total > 0) pos++;
        if (r.n >= 20 && r.h1 > 0 && r.h2 > 0) both++;
        console.log(
          `${tf} ${directional ? "dir" : "any"} ${ex.name}`.padEnd(30) + String(r.n).padStart(5) + f(r.perWk, 1).padStart(6) +
            f(r.win, 1).padStart(7) + f(r.total).padStart(8) + f(r.avg, 3).padStart(7) + f(r.pf).padStart(6) + f(r.dd).padStart(7) +
            f(r.h1).padStart(8) + f(r.h2).padStart(8) + f(r.mild, 3).padStart(7) + f(r.major, 3).padStart(7) + f(r.holdMin, 0).padStart(7)
        );
      }
  }
  console.log(`\nชุดที่กำไร ${pos}/${total}, กำไรทั้ง 2 ครึ่ง (≥20 ไม้) ${both}/${total}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
