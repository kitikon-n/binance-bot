import { supabase } from "./supabase.js";
import {
  actionToOrder,
  cancelStopLosses,
  getPositions,
  placeFuturesOrder,
  placeStopLoss,
} from "./binance.js";
import { getTrends, checkTrendRule } from "./trend.js";

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

// วาง SL บน Binance (ลองซ้ำ 1 ครั้ง) — คืนผลไว้บันทึกลง trades.binance_response
async function setStopLoss(symbol: string, positionSide: "LONG" | "SHORT", sl: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await placeStopLoss(symbol, positionSide, sl);
      console.log(`[stopLoss] ${symbol} ${positionSide} SL @ ${res.triggerPrice} algoId=${res.algoId}`);
      return { ok: true, ...res };
    } catch (err) {
      if (attempt >= 2) {
        console.error(`[stopLoss] ${symbol} ${positionSide} SL @ ${sl} FAILED: ${errMsg(err)}`);
        return { ok: false, error: errMsg(err), stop_price: sl };
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function clearStopLoss(symbol: string, positionSide: "LONG" | "SHORT") {
  try {
    return { canceled: await cancelStopLosses(symbol, positionSide) };
  } catch (err) {
    console.error(`[stopLoss] cancel ${symbol} ${positionSide} failed: ${errMsg(err)}`);
    return { error: errMsg(err) };
  }
}

// เลื่อน SL (เช่น breakeven) — ทำเฉพาะเมื่อยังมี position ฝั่งนั้นอยู่จริง
export async function moveStopLoss(
  strategy: string,
  symbol: string,
  positionSide: "LONG" | "SHORT",
  sl: number
): Promise<void> {
  try {
    const { data: strat } = await supabase
      .from("strategies")
      .select("enabled")
      .eq("name", strategy)
      .single();
    if (!strat?.enabled) return;

    const { longAmt, shortAmt } = await getPositions(symbol);
    if ((positionSide === "LONG" ? longAmt : shortAmt) === 0) return;

    await setStopLoss(symbol, positionSide, sl);
  } catch (err) {
    console.error(`[stopLoss] move ${symbol} ${positionSide} failed: ${errMsg(err)}`);
  }
}

// opts.quantity: ขนาดตอนเปิด (เช่น scalp engine คำนวณจาก % ทุน) — webhook ส่งค่านี้ไม่ได้
// ถ้าไม่ระบุใช้ strategies.fixed_quantity ตามเดิม, ตอนปิดใช้ขนาด position จริงเสมอ
export async function processSignal(
  payload: any,
  opts: { quantity?: string | number } = {}
): Promise<void> {
  const { strategy, secret, action, symbol, use_trend_filter = true } = payload;
  let signalRowId: string | undefined;

  try {
    // 1) Insert signal
    const { data: signalRow, error: insertErr } = await supabase
      .from("signals")
      .insert({
        strategy_name: strategy,
        symbol,
        action,
        raw_payload: payload,
      })
      .select()
      .single();

    if (insertErr || !signalRow) {
      console.error("[processSignal] Failed to insert signal:", insertErr);
      return;
    }

    signalRowId = signalRow.id;

    // 2) ดึง strategy + verify
    const { data: strat, error } = await supabase
      .from("strategies")
      .select("*")
      .eq("name", strategy)
      .single();

    if (error || !strat) throw new Error("Strategy not found");
    if (!strat.enabled) throw new Error("Strategy disabled");
    if (strat.webhook_secret !== secret) throw new Error("Invalid secret");
    if (strat.symbol !== symbol) throw new Error("Symbol mismatch");

    const { side, positionSide } = actionToOrder(action);

    // 3) เช็ค trend filter
    const { trend: currentTrend, small_trend: currentSmallTrend } = await getTrends(symbol);

    let trendCheck: { allowed: boolean; reason?: string };
    if (!use_trend_filter || action === "close_long" || action === "close_short") {
      trendCheck = { allowed: true };
    } else if (action === "open_long") {
      const allowed = currentTrend === "UP" && currentSmallTrend === "UP";
      trendCheck = allowed
        ? { allowed: true }
        : { allowed: false, reason: `open_long requires trend=UP and small_trend=UP, got trend=${currentTrend} small_trend=${currentSmallTrend}` };
    } else if (action === "open_short") {
      const allowed = currentTrend === "DOWN" && currentSmallTrend === "DOWN";
      trendCheck = allowed
        ? { allowed: true }
        : { allowed: false, reason: `open_short requires trend=DOWN and small_trend=DOWN, got trend=${currentTrend} small_trend=${currentSmallTrend}` };
    } else {
      trendCheck = checkTrendRule(action, currentTrend);
    }

    if (!trendCheck.allowed) {
      await supabase.from("trades").insert({
        signal_id: signalRowId,
        strategy_name: strategy,
        symbol,
        side,
        position_side: positionSide,
        status: "blocked",
        binance_response: {
          reason: trendCheck.reason,
          current_trend: currentTrend,
          current_small_trend: currentSmallTrend,
        },
      });
      await supabase
        .from("signals")
        .update({ processed: true, error: trendCheck.reason })
        .eq("id", signalRowId);
      console.log(`[processSignal] Blocked: ${trendCheck.reason}`);
      return;
    }

    // 4) เช็ค position ก่อนปิด
    const isCloseAction = action === "close_long" || action === "close_short";
    let quantityToUse = opts.quantity ?? strat.fixed_quantity;

    if (isCloseAction) {
      const { longAmt, shortAmt } = await getPositions(symbol);
      const currentAmt = action === "close_long" ? longAmt : shortAmt;

      if (currentAmt === 0) {
        // position อาจโดน SL บน Binance ไปแล้ว → เก็บ SL ที่ค้าง (ถ้ามี)
        const stopLoss = await clearStopLoss(symbol, positionSide as "LONG" | "SHORT");
        await supabase.from("trades").insert({
          signal_id: signalRowId,
          strategy_name: strategy,
          symbol,
          side,
          position_side: positionSide,
          status: "skipped",
          binance_response: {
            reason: `No ${positionSide} position to close`,
            longAmt,
            shortAmt,
            stop_loss: stopLoss,
          },
        });
        await supabase
          .from("signals")
          .update({ processed: true })
          .eq("id", signalRowId);
        console.log(
          `[processSignal] Skipped: No ${positionSide} position to close`
        );
        return;
      }

      quantityToUse = currentAmt;
    }

    // 5) ส่งคำสั่ง
    // ตอนปิด: ส่ง quantity ที่ดึงสดจาก Binance (ทั้งฝั่ง)
    // ใน Hedge Mode การ SELL positionSide=LONG จะลด LONG ฝั่งเดียวอยู่แล้ว
    // (closePosition=true ใช้กับ MARKET ไม่ได้ → error -4136)
    const order = await placeFuturesOrder({
      symbol,
      side,
      positionSide,
      type: "MARKET",
      quantity: quantityToUse,
    });

    // 5.5) SL บน Binance: เปิด → วาง STOP_MARKET ที่ levels.sl, ปิด → ยกเลิก SL ฝั่งนั้น
    const levelSl = Number(payload.levels?.sl);
    const stopLoss = isCloseAction
      ? await clearStopLoss(symbol, positionSide as "LONG" | "SHORT")
      : Number.isFinite(levelSl) && levelSl > 0
        ? await setStopLoss(symbol, positionSide as "LONG" | "SHORT", levelSl)
        : null;

    // 6) บันทึก success
    await supabase.from("trades").insert({
      signal_id: signalRowId,
      strategy_name: strategy,
      symbol,
      side,
      position_side: positionSide,
      quantity: quantityToUse,
      binance_order_id: order.orderId,
      status: "success",
      binance_response: {
        ...order,
        trend_at_execution: currentTrend,
        small_trend_at_execution: currentSmallTrend,
        ...(stopLoss ? { stop_loss: stopLoss } : {}),
        ...(isCloseAction
          ? { close_mode: "reduce_by_quantity", position_amt_at_signal: quantityToUse }
          : {}),
      },
    });

    await supabase
      .from("signals")
      .update({ processed: true })
      .eq("id", signalRowId);

    console.log(
      `[processSignal] Success: ${action} ${symbol} qty=${quantityToUse} orderId=${order.orderId}`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[processSignal] Error: ${message}`);

    if (signalRowId) {
      await supabase.from("trades").insert({
        signal_id: signalRowId,
        strategy_name: strategy,
        symbol,
        status: "failed",
        binance_response: { error: message },
      });

      await supabase
        .from("signals")
        .update({ processed: true, error: message })
        .eq("id", signalRowId);
    }
  }
}
