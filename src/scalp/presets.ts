// ─── ค่าเริ่มต้นต่อ symbol (ทับ SCALP_DEFAULTS) ─────────────────────────
// ที่มาของค่า (ตรวจเมื่อ 2026-11-12):
//   • GET /fapi/v1/exchangeInfo → ทั้งคู่เป็น TRADIFI_PERPETUAL (XAU = COMMODITY, NVDA = EQUITY)
//   • GET /fapi/v1/fundingInfo  → XAUUSDT funding ทุก 4 ชม., NVDAUSDT ทุก 8 ชม.
//   • GET /fapi/v1/commissionRate (testnet) → XAU maker 0% / taker 0.04%, NVDA maker 0% / taker 0.025%
//     — ค่า mainnet อาจต่าง ตรวจของบัญชีจริงก่อนใช้
//   • volume 1m ย้อน 60 วัน: ทั้งคู่คึกสุด 12–16 UTC (ข่าว US / COMEX / NYSE), เสาร์–อาทิตย์เหลือ ~10%
//     XAU มีอีกช่วงที่ 01 UTC (Shanghai Gold Exchange เปิด) / NVDA ช่วงนอกเวลา NYSE บาง (แท่ง volume 0 มีบ้าง)
// เป็นจุดเริ่มต้นสำหรับ backtest เท่านั้น ไม่ใช่ค่าที่พิสูจน์แล้วว่าได้กำไร

import type { ScalpSettings } from "./settings.js";

export const SCALP_PRESETS: Record<string, { label: string; symbol: string; values: Partial<ScalpSettings> }> = {
  xau: {
    label: "XAUUSDT (ทอง) — Shanghai / London / COMEX",
    symbol: "XAUUSDT",
    values: {
      use_asia: true,
      asia_open: "shanghai",
      use_london: true,
      use_ny: true,
      ny_open: "08:20", // COMEX gold เปิด 08:20 ET + ข่าว US 08:30
      skip_us_holidays: true,
      vwap_anchor: "utc",
      fee_pct: 0.04,
      slippage_pct: 0.01,
      funding_hours: 4,
    },
  },
  nvda: {
    label: "NVDAUSDT (หุ้น NVIDIA) — NYSE เท่านั้น",
    symbol: "NVDAUSDT",
    values: {
      use_asia: false,
      use_london: false,
      use_ny: true,
      ny_open: "09:30", // ตลาดหุ้นจริงเปิด — นอกเวลานี้ราคา perp ไม่มี underlying
      skip_us_holidays: true,
      vwap_anchor: "session", // VWAP แบบหุ้น: เริ่มนับที่ NYSE open
      use_sweep: true, // เจาะ high/low ช่วง pre-market (London → NY)
      fee_pct: 0.025,
      slippage_pct: 0.02,
      funding_hours: 8,
    },
  },
};
