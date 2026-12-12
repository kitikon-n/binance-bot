import crypto from "node:crypto";

const BINANCE_BASE_URL = process.env.BINANCE_BASE_URL!;
const API_KEY = process.env.BINANCE_API_KEY!;
const API_SECRET = process.env.BINANCE_API_SECRET!;

// ─── HMAC SHA256 sign ─────────────────────────────────────────

function sign(queryString: string): string {
  return crypto
    .createHmac("sha256", API_SECRET)
    .update(queryString)
    .digest("hex");
}

// ─── Signed HTTP request ──────────────────────────────────────

async function signedRequest(
  method: "GET" | "POST" | "DELETE",
  endpoint: string,
  params: Record<string, string | number> = {}
) {
  const timestamp = Date.now();
  const query = new URLSearchParams({
    ...params,
    timestamp: timestamp.toString(),
    recvWindow: "5000",
  } as Record<string, string>).toString();

  const signature = sign(query);
  const url = `${BINANCE_BASE_URL}${endpoint}?${query}&signature=${signature}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(url, {
      method,
      headers: { "X-MBX-APIKEY": API_KEY },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const data = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(data));
    return data;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Binance API timeout (>10s)");
    }
    throw err;
  }
}

// ─── Public APIs ──────────────────────────────────────────────

export async function getPositions(symbol: string) {
  const positions = await signedRequest("GET", "/fapi/v2/positionRisk", {
    symbol,
  });
  // รวมทุกแถวของแต่ละฝั่ง เผื่อ Binance คืนหลาย position ต่อ positionSide
  const sumSide = (side: string) =>
    positions
      .filter((p: any) => p.positionSide === side)
      .reduce(
        (acc: number, p: any) => acc + Math.abs(parseFloat(p.positionAmt) || 0),
        0
      );

  return {
    longAmt: sumSide("LONG"),
    shortAmt: sumSide("SHORT"),
  };
}

// ภาพรวมพอร์ต Futures: ยอดรวม (USDT-M) + position ที่เปิดอยู่ทุก symbol
export async function getAccountSummary() {
  const [account, risks] = await Promise.all([
    signedRequest("GET", "/fapi/v2/account"),
    signedRequest("GET", "/fapi/v2/positionRisk"),
  ]);
  const num = (v: any) => parseFloat(v) || 0;

  return {
    walletBalance: num(account.totalWalletBalance),
    unrealizedPnl: num(account.totalUnrealizedProfit),
    marginBalance: num(account.totalMarginBalance),
    availableBalance: num(account.availableBalance),
    positionMargin: num(account.totalPositionInitialMargin),
    orderMargin: num(account.totalOpenOrderInitialMargin),
    maintMargin: num(account.totalMaintMargin),
    assets: (account.assets ?? [])
      .filter((a: any) => num(a.walletBalance) !== 0 || num(a.unrealizedProfit) !== 0)
      .map((a: any) => ({
        asset: a.asset,
        walletBalance: num(a.walletBalance),
        unrealizedPnl: num(a.unrealizedProfit),
        marginBalance: num(a.marginBalance),
        availableBalance: num(a.availableBalance),
      })),
    positions: (risks as any[])
      .filter((p) => num(p.positionAmt) !== 0)
      .map((p) => ({
        symbol: p.symbol,
        positionSide: p.positionSide,
        amount: num(p.positionAmt),
        entryPrice: num(p.entryPrice),
        markPrice: num(p.markPrice),
        liquidationPrice: num(p.liquidationPrice),
        notional: num(p.notional),
        unrealizedPnl: num(p.unRealizedProfit),
        leverage: num(p.leverage),
        marginType: p.marginType,
      })),
    updatedAt: Date.now(),
  };
}

export async function placeFuturesOrder(
  params: Record<string, string | number>
) {
  return await signedRequest("POST", "/fapi/v1/order", params);
}

// ─── Stop loss (Algo / conditional order) ─────────────────────
// ตั้งแต่ 2025-12-09 STOP_MARKET ต้องส่งผ่าน /fapi/v1/algoOrder
// (/fapi/v1/order จะตอบ -4120) และแก้ไข order ที่ยังไม่ trigger ไม่ได้ → ต้องวางใหม่แล้วยกเลิกตัวเก่า

// ─── exchangeInfo (ของ endpoint ที่เทรดจริง) — cache 1 ชม. ─────────

export interface SymbolInfo {
  symbol: string;
  status: string;
  contractType: string;
  baseAsset: string;
  quoteAsset: string;
  tickSize: number;
  stepSize: number; // MARKET_LOT_SIZE (fallback LOT_SIZE)
  minQty: number;
  minNotional: number;
}

let exchangeCache: { at: number; map: Map<string, SymbolInfo> } | null = null;

export async function getExchangeSymbols(): Promise<Map<string, SymbolInfo>> {
  if (exchangeCache && Date.now() - exchangeCache.at < 3_600_000) return exchangeCache.map;
  const res = await fetch(`${BINANCE_BASE_URL}/fapi/v1/exchangeInfo`);
  if (!res.ok) throw new Error(`exchangeInfo HTTP ${res.status}`);
  const info = await res.json();
  const map = new Map<string, SymbolInfo>();
  for (const s of info.symbols ?? []) {
    const filter = (t: string) => s.filters?.find((x: any) => x.filterType === t) ?? {};
    const lot = filter("MARKET_LOT_SIZE").stepSize ? filter("MARKET_LOT_SIZE") : filter("LOT_SIZE");
    map.set(s.symbol, {
      symbol: s.symbol,
      status: s.status,
      contractType: s.contractType,
      baseAsset: s.baseAsset,
      quoteAsset: s.quoteAsset,
      tickSize: parseFloat(filter("PRICE_FILTER").tickSize) || 0,
      stepSize: parseFloat(lot.stepSize) || 0,
      minQty: parseFloat(lot.minQty) || 0,
      minNotional: parseFloat(filter("MIN_NOTIONAL").notional) || 0,
    });
  }
  exchangeCache = { at: Date.now(), map };
  return map;
}

export async function getSymbolInfo(symbol: string): Promise<SymbolInfo | null> {
  return (await getExchangeSymbols()).get(symbol) ?? null;
}

export async function getPrice(symbol: string): Promise<number> {
  const res = await fetch(`${BINANCE_BASE_URL}/fapi/v1/ticker/price?symbol=${encodeURIComponent(symbol)}`);
  if (!res.ok) throw new Error(`ticker/price HTTP ${res.status}`);
  return parseFloat((await res.json()).price);
}

async function getTickSize(symbol: string): Promise<number> {
  const tick = (await getSymbolInfo(symbol))?.tickSize;
  if (!tick) throw new Error(`tickSize not found for ${symbol}`);
  return tick;
}

function roundToTick(price: number, tick: number): string {
  const decimals = Math.max(0, Math.round(-Math.log10(tick)));
  return (Math.round(price / tick) * tick).toFixed(decimals);
}

export interface StopOrder {
  algoId: number;
  triggerPrice: number;
  positionSide: string;
}

export async function getStopLosses(symbol: string, positionSide: "LONG" | "SHORT"): Promise<StopOrder[]> {
  const orders = await signedRequest("GET", "/fapi/v1/openAlgoOrders", { symbol });
  const list: any[] = Array.isArray(orders) ? orders : orders?.orders ?? [];
  return list
    .filter(
      (o) =>
        o.positionSide === positionSide &&
        (o.orderType ?? o.type) === "STOP_MARKET" &&
        String(o.clientAlgoId ?? "").startsWith("bot_sl_")
    )
    .map((o) => ({ algoId: o.algoId, triggerPrice: parseFloat(o.triggerPrice), positionSide: o.positionSide }));
}

export async function cancelAlgoOrder(algoId: number) {
  return await signedRequest("DELETE", "/fapi/v1/algoOrder", { algoId });
}

function postStopMarket(symbol: string, positionSide: "LONG" | "SHORT", triggerPrice: string) {
  return signedRequest("POST", "/fapi/v1/algoOrder", {
    algoType: "CONDITIONAL",
    symbol,
    side: positionSide === "LONG" ? "SELL" : "BUY",
    positionSide,
    type: "STOP_MARKET",
    triggerPrice,
    closePosition: "true", // ปิดทั้งฝั่ง + Binance ยกเลิกให้เองเมื่อ position ปิด
    workingType: "CONTRACT_PRICE", // ตรงกับ engine/backtest ที่ใช้ high/low ของ last price
    priceProtect: "true",
    clientAlgoId: `bot_sl_${positionSide[0]}_${Date.now()}`,
  });
}

// Binance ให้มี closePosition-stop ได้ฝั่งละ 1 ตัว (-4130) → ยกเลิกตัวเก่าก่อน แล้ววางใหม่
// ถ้าวางใหม่ไม่ผ่าน (เช่น -2021 ราคาเลยจุด trigger ไปแล้ว) → วาง SL เดิมกลับ ไม่ปล่อย position โล่ง
export async function placeStopLoss(
  symbol: string,
  positionSide: "LONG" | "SHORT",
  stopPrice: number
): Promise<{ algoId: number; triggerPrice: string; canceled: number[] }> {
  const tick = await getTickSize(symbol);
  const triggerPrice = roundToTick(stopPrice, tick);
  const old = await getStopLosses(symbol, positionSide);

  const canceled: number[] = [];
  for (const o of old) {
    await cancelAlgoOrder(o.algoId);
    canceled.push(o.algoId);
  }

  try {
    const order = await postStopMarket(symbol, positionSide, triggerPrice);
    return { algoId: order.algoId, triggerPrice, canceled };
  } catch (err) {
    const prev = old[0];
    if (prev) {
      try {
        await postStopMarket(symbol, positionSide, roundToTick(prev.triggerPrice, tick));
        console.error(`[binance] new SL ${triggerPrice} rejected — restored previous SL ${prev.triggerPrice}`);
      } catch (restoreErr) {
        console.error(`[binance] restore SL ${prev.triggerPrice} FAILED: ${restoreErr}`);
      }
    }
    throw err;
  }
}

export async function cancelStopLosses(symbol: string, positionSide: "LONG" | "SHORT"): Promise<number[]> {
  const old = await getStopLosses(symbol, positionSide);
  const canceled: number[] = [];
  for (const o of old) {
    try {
      await cancelAlgoOrder(o.algoId);
      canceled.push(o.algoId);
    } catch (err) {
      console.error(`[binance] cancel SL ${o.algoId} failed: ${err}`);
    }
  }
  return canceled;
}

export function actionToOrder(action: string) {
  switch (action) {
    case "open_long":
      return { side: "BUY", positionSide: "LONG" };
    case "close_long":
      return { side: "SELL", positionSide: "LONG" };
    case "open_short":
      return { side: "SELL", positionSide: "SHORT" };
    case "close_short":
      return { side: "BUY", positionSide: "SHORT" };
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}
