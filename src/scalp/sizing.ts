// ─── Risk-based position sizing (skill หมวด 7) ────────────────────────
// position = risk_amount / (stop_distance + fee ไป-กลับ + slippage)

import { getAccountSummary } from "../binance.js";
import type { ScalpSettings } from "./settings.js";

const BINANCE_BASE_URL = process.env.BINANCE_BASE_URL!;

interface LotFilters {
  step: number;
  minQty: number;
  minNotional: number;
}

const lotCache = new Map<string, LotFilters>();

async function getLotFilters(symbol: string): Promise<LotFilters> {
  const hit = lotCache.get(symbol);
  if (hit) return hit;
  const res = await fetch(`${BINANCE_BASE_URL}/fapi/v1/exchangeInfo`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`exchangeInfo HTTP ${res.status}`);
  const info = await res.json();
  for (const s of info.symbols ?? []) {
    const f = (type: string) => s.filters?.find((x: any) => x.filterType === type);
    const market = f("MARKET_LOT_SIZE");
    const lot = f("LOT_SIZE");
    // order เป็น MARKET → ใช้ MARKET_LOT_SIZE ก่อน (ถ้า step = 0 ใช้ LOT_SIZE)
    const step = parseFloat(market?.stepSize) || parseFloat(lot?.stepSize) || 0;
    if (!step) continue;
    lotCache.set(s.symbol, {
      step,
      minQty: parseFloat(market?.minQty) || parseFloat(lot?.minQty) || step,
      minNotional: parseFloat(f("MIN_NOTIONAL")?.notional) || 0,
    });
  }
  const out = lotCache.get(symbol);
  if (!out) throw new Error(`LOT_SIZE not found for ${symbol}`);
  return out;
}

export type SizingResult =
  | { ok: true; quantity: string; notional: number; equity: number }
  | { ok: false; error: string };

export async function riskQuantity(
  symbol: string,
  s: ScalpSettings,
  entry: number,
  sl: number
): Promise<SizingResult> {
  const { walletBalance: equity } = await getAccountSummary();
  if (!(equity > 0)) return { ok: false, error: `wallet balance = ${equity}` };

  const stopFrac = Math.abs(entry - sl) / entry;
  const costFrac = (2 * s.fee_pct + s.slippage_pct) / 100;
  let notional = (equity * s.risk_pct) / 100 / (stopFrac + costFrac);
  if (s.max_notional > 0) notional = Math.min(notional, s.max_notional);

  const f = await getLotFilters(symbol);
  const decimals = Math.max(0, Math.round(-Math.log10(f.step)));
  const qty = Math.floor(notional / entry / f.step + 1e-9) * f.step;
  if (qty < f.minQty) return { ok: false, error: `qty ${qty} < minQty ${f.minQty} (notional ${notional.toFixed(2)})` };
  if (qty * entry < f.minNotional) {
    return { ok: false, error: `notional ${(qty * entry).toFixed(2)} < minNotional ${f.minNotional}` };
  }
  return { ok: true, quantity: qty.toFixed(decimals), notional: qty * entry, equity };
}
