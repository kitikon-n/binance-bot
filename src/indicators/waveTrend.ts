import { Ema, Sma } from "./ta.js";
import type { Bar } from "./emaCross.js";

// ─── Pine port: "BTC Margin Sniper w/ Alerts" (Phillycheese) — WaveTrend + โซน OB/OS ───
// ap = hlc3, esa = ema(ap,n1), d = ema(|ap-esa|,n1), ci = (ap-esa)/(0.015*d)
// wt1 = ema(ci,n2), wt2 = sma(wt1,4)
// สัญญาณ = wt1 อยู่ในโซน + cross(wt1, wt2)
//   Pine เดิม cross() นับทั้งตัดขึ้นและตัดลง → directional = true บังคับทิศ
//   (Short เฉพาะตัดลง, Long เฉพาะตัดขึ้น)

export interface WaveTrendSettings {
  wt_n1: number; // Channel Length (8)
  wt_n2: number; // Average Length (16)
  wt_mild_ob: number; // 40
  wt_major_ob: number; // 60
  wt_mild_os: number; // -40
  wt_major_os: number; // -60
  wt_directional: boolean;
}

export interface WaveTrendValue {
  wt1: number;
  wt2: number;
  crossUp: boolean;
  crossDown: boolean;
  long: 0 | 1 | 2; // 1 = mild (5x), 2 = major (10x)
  short: 0 | 1 | 2;
}

const ok = (v: number) => Number.isFinite(v);

export class WaveTrend {
  private esa: Ema;
  private d: Ema;
  private tci: Ema;
  private wt2Sma = new Sma(4);
  private prev: { wt1: number; wt2: number } | null = null;

  constructor(private readonly s: WaveTrendSettings) {
    this.esa = new Ema(s.wt_n1);
    this.d = new Ema(s.wt_n1);
    this.tci = new Ema(s.wt_n2);
  }

  update(bar: Bar): WaveTrendValue {
    const s = this.s;
    const ap = (bar.high + bar.low + bar.close) / 3;
    const esa = this.esa.update(ap);

    // ป้อนเฉพาะค่าที่มีแล้ว (Pine ข้าม na ช่วงแรก)
    let wt1 = NaN;
    let wt2 = NaN;
    if (ok(esa)) {
      const d = this.d.update(Math.abs(ap - esa));
      if (ok(d) && d !== 0) {
        wt1 = this.tci.update((ap - esa) / (0.015 * d));
        if (ok(wt1)) wt2 = this.wt2Sma.update(wt1);
      }
    }

    const p = this.prev;
    const valid = ok(wt1) && ok(wt2) && p !== null && ok(p.wt1) && ok(p.wt2);
    const crossUp = valid && wt1 > wt2 && p!.wt1 <= p!.wt2;
    const crossDown = valid && wt1 < wt2 && p!.wt1 >= p!.wt2;
    this.prev = { wt1, wt2 };

    const shortCross = s.wt_directional ? crossDown : crossUp || crossDown;
    const longCross = s.wt_directional ? crossUp : crossUp || crossDown;

    let short: 0 | 1 | 2 = 0;
    let long: 0 | 1 | 2 = 0;
    if (shortCross) {
      if (wt1 > s.wt_major_ob) short = 2;
      else if (wt1 > s.wt_mild_ob && wt1 < s.wt_major_ob) short = 1;
    }
    if (longCross) {
      if (wt1 < s.wt_major_os) long = 2;
      else if (wt1 < s.wt_mild_os && wt1 > s.wt_major_os) long = 1;
    }

    return { wt1, wt2, crossUp, crossDown, long, short };
  }
}
