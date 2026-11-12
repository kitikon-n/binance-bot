---
name: binance-1m-scalping
description: ใช้เมื่อผู้ใช้ต้องการวิเคราะห์ วางแผน หรือ backtest การเทรด Binance USDⓈ-M Futures (Hedge Mode) ใน timeframe 1 นาที ช่วงเปิด session Asia / London / New York ครอบคลุมเวลาเปิดตลาดตาม DST, Opening Range, อินดิเคเตอร์, การจัดการ positionSide, risk management และสถิติ (keywords - 1m scalping, session open, ORB, opening range breakout, liquidity sweep, VWAP, hedge mode, positionSide, algoOrder, stop loss, position sizing, fee breakeven, expectancy, backtest)
---

# Binance 1m Scalping Skill

> **บริบทผู้ใช้:** Binance USDⓈ-M Futures, **Hedge Mode** (dualSidePosition = true), timeframe 1m,
> เทรดเฉพาะช่วงเปิด session Asia / London / New York (เวลาไทย UTC+7) — อ่านหมวด 0.5, 13 และ 14 ก่อนวิเคราะห์ทุกครั้ง

> **ขอบเขต:** skill นี้ใช้สำหรับ "วิเคราะห์และช่วยตัดสินใจ" เท่านั้น ไม่ใช่คำแนะนำการลงทุน
> ผลลัพธ์ทุกครั้งต้องระบุว่าเป็นการวิเคราะห์ตามกฎ ไม่ใช่การรับประกันกำไร
> การเทรด 1 นาทีมี noise สูงมาก และต้นทุน (fee + slippage) กินกำไรได้ง่ายที่สุดในทุก timeframe

---

## 0. กฎเหล็กสำหรับ Claude (Guardrails)

1. **Claude ห้ามส่งคำสั่งซื้อขายเองจากในแชท** หากไม่ได้รับการยืนยันชัดเจนจากผู้ใช้ทีละคำสั่ง
   (กฎนี้ใช้กับ Claude เท่านั้น — bot/indicator engine ใน repo ที่ผู้ใช้ตั้งค่าให้เทรดอัตโนมัติไม่อยู่ในข้อนี้ ดู skill `binance-bot-stack`)
2. **ห้ามขอหรือรับ API Secret ในแชท** — ให้ผู้ใช้เก็บไว้ใน environment variable เท่านั้น
3. แนะนำให้ API key **ปิดสิทธิ์ถอนเงิน** และเปิด **IP whitelist** เสมอ
4. ห้ามใช้คำว่า "กำไรแน่นอน", "win rate 90%" หรือสัญญาผลตอบแทน
5. ถ้าข้อมูลไม่พอ (ไม่มีราคาล่าสุด/ไม่รู้ fee tier) ให้บอกว่าไม่พอ อย่าเดา
6. แนะนำให้ทดสอบบน **Binance Testnet** หรือ paper trade ก่อนเงินจริงทุกครั้ง
7. วันที่/เวลาที่ระบุในไฟล์นี้ (DST, วันหยุด) เป็นตัวอย่าง — **คำนวณจากวันที่ปัจจุบันจริงทุกครั้ง** อย่าถือว่าตารางคือ "ตอนนี้"

---

## 0.5 กฎการเทรด 1m ฉบับสรุป (ใช้ตัดสินเมื่อกฎขัดกัน)

### ลำดับความสำคัญ — เช็คจากบนลงล่าง ข้อบนชนะข้อล่างเสมอ

| ลำดับ | ประเภท | กฎ | ถ้าไม่ผ่าน |
|---|---|---|---|
| 1 | **Hard stop** | ถึง daily loss limit (2–3%), session loss limit (1%), หรือแพ้ติด 3–4 ไม้ | หยุดเทรด (วัน / session) |
| 2 | **ช่วงเวลาห้ามเข้า** | ข่าวแรง ±15–30 นาที, funding ±2 นาที, 1–3 นาทีแรกหลังเปิด session, วันหยุดตลาด, นอกหน้าต่าง session | ไม่เข้าไม้ใหม่ |
| 3 | **ต้นทุน** | ATR(14) 1m ≥ breakeven move, ระยะ target ≥ 3× breakeven, RR ≥ 1.5 **หลัง fee** | ข้าม setup นี้ |
| 4 | **Bias** | เทรดตามทิศ 15m/1h (ยกเว้น Setup B และ E ที่สวนได้ตามเงื่อนไข) | ข้าม |
| 5 | **Setup ครบ** | ทุกช่องของ setup ครบ (เงื่อนไข / entry / stop / target / invalidate) + trigger จาก **แท่งที่ปิดแล้ว** | รอ |
| 6 | **Execution** | side + positionSide ถูก, size ตามสูตรที่รวม fee, SL ผ่าน algoOrder **ทันทีหลัง fill** | ห้ามส่ง |

### กฎหลัก 12 ข้อ
1. Risk ต่อไม้ 0.25–1% ของทุน — คำนวณ size ด้วยสูตรที่ **รวม fee + slippage** (หมวด 7)
2. RR ≥ 1.5 หลังหัก fee และ target ≥ 3× breakeven move
3. ใช้เฉพาะแท่ง 1m ที่ **ปิดแล้ว** เป็น trigger
4. เทรดเฉพาะในหน้าต่าง session (หมวด 13.2) สูงสุด 2–3 ไม้ต่อ session
5. ไม่เข้า 1–3 นาทีแรกหลังเปิด session; ORB ต้องรอ OR ครบ N นาที
6. ไม่เข้า ±2 นาทีรอบ funding และ ±15–30 นาทีรอบข่าวแรง (CPI, NFP, FOMC, Fed)
7. ทุก position ต้องมี SL ในระบบ (ไม่ใช่ mental stop) วางทันทีหลัง fill
8. ไม่ถัวขาดทุน, ไม่ขยับ SL ให้ไกลขึ้น (ขยับเข้าหา breakeven/กำไรได้อย่างเดียว)
9. ไม่ล็อกพอร์ต — เปิดทีละฝั่งต่อเหรียญเป็นค่าเริ่มต้น
10. ใช้ Isolated margin, ราคา liquidation ต้องไกลกว่า SL มาก
11. ใช้ maker (LIMIT) เมื่อทำได้ — ลด breakeven ได้เกือบครึ่ง
12. บันทึก journal ทุกไม้พร้อม tag session × setup; ตัด combo ที่ expectancy ติดลบหลัง 100 ไม้

---

## 1. Market Microstructure (สิ่งที่สำคัญที่สุดใน 1m)

ใน timeframe เล็ก "โครงสร้างตลาด" สำคัญกว่าอินดิเคเตอร์

| หัวข้อ | ทำไมสำคัญ |
|---|---|
| **Spread** | ส่วนต่าง bid/ask = ต้นทุนแฝงทุกครั้งที่เข้า market order |
| **Slippage** | ราคาที่ได้จริงแย่กว่าที่ตั้ง โดยเฉพาะช่วงข่าว/สภาพคล่องต่ำ |
| **Maker vs Taker fee** | Limit order (maker) ถูกกว่า Market order (taker) — ต่างกันมากพอจะเปลี่ยนระบบที่ขาดทุนเป็นกำไรได้ |
| **Order book depth** | ดู liquidity wall, spoofing, ความหนาของ book ก่อนเข้า |
| **Funding rate** (Futures) | จ่าย/รับทุก 8 ชม. (บางคู่ถี่กว่า) ต้องรู้เวลาตัดรอบ |
| **Latency** | 1m ไม่ใช่ HFT แต่ delay ระดับวินาทีก็มีผลกับ fill |

### สูตรจุดคุ้มทุน (ต้องคำนวณทุกครั้ง)

```
Breakeven move (%) = (fee_entry + fee_exit) + slippage_estimate + spread
```

ตัวอย่าง (USDⓈ-M Futures, ค่าสมมติระดับ VIP0 — ต้องเช็คของจริง): taker 0.05% ขาเข้า + 0.05% ขาออก + slippage 0.02%
→ ราคาต้องวิ่ง **≥ 0.12%** แค่เพื่อเท่าทุน
→ ถ้าเข้าด้วย LIMIT (maker 0.02%) + ออก taker 0.05% + slippage 0.01% → เหลือ **~0.08%**
→ ถ้า ATR(14) ของแท่ง 1m อยู่ที่ ~0.08% แปลว่าแท่งเดียวยังไม่พอจ่าย fee แบบ taker ทั้งสองขา ต้องถือหลายแท่ง
→ **ข้อสรุป:**
  - ATR(14) 1m < breakeven move → ตลาดนิ่งเกิน **ไม่เทรด**
  - ระยะ target ต้อง ≥ **3× breakeven move** (fee กินไม่เกิน 1/3 ของกำไรขั้นต้น)

> ⚠️ ค่า taker 0.10% เป็นของ **Spot** — อย่าเอามาใช้กับ Futures

> ค่าธรรมเนียมขึ้นกับ VIP tier, การใช้ BNB ลด fee และประเภทตลาด (Spot/USDⓈ-M/COIN-M) — **ให้ผู้ใช้ตรวจสอบ fee ปัจจุบันของบัญชีตัวเอง** อย่าใช้ค่าจากความจำ

---

## 2. Multi-Timeframe Analysis (MTF)

ห้ามดู 1m อย่างเดียว ใช้โครงสร้าง 3 ชั้น:

| Timeframe | หน้าที่ |
|---|---|
| **15m / 1h** | หา bias หลัก (เทรนด์ขึ้น/ลง/sideway) และแนวรับแนวต้านสำคัญ |
| **5m** | หาโซนที่น่าสนใจ, โครงสร้าง HH/HL หรือ LH/LL |
| **1m** | หาจังหวะเข้า (trigger) และวาง stop ให้แคบ |

**กฎ:** เทรดตามทิศของ timeframe ใหญ่เป็นหลัก การสวนเทรนด์ใน 1m ใช้ได้เฉพาะ setup mean-reversion ที่มีเงื่อนไขชัด

---

## 3. อินดิเคเตอร์ที่ใช้ (และค่าที่นิยมสำหรับ 1m)

### Trend
- **EMA 9 / 21** — momentum ระยะสั้น, จุด pullback
- **EMA 50 / 200** — ทิศทางหลักในกราฟ 1m
- **VWAP** — ราคาเฉลี่ยถ่วงปริมาณ, reset ที่ 00:00 UTC (07:00 เวลาไทย) ใช้เป็นแนวรับต้านแบบ dynamic ที่สถาบันดู

### Momentum / Oscillator
- **RSI (7 หรือ 14)** — 1m นิยม period สั้น; ดู divergence มากกว่าระดับ 70/30
- **Stochastic RSI (14,14,3,3)** — จังหวะ pullback ในเทรนด์
- **MACD (เร็ว เช่น 6,13,5 หรือมาตรฐาน 12,26,9)** — การเปลี่ยน momentum

### Volatility
- **ATR (14)** — ใช้วาง stop, คำนวณขนาด position, กรองช่วงตลาดนิ่ง
- **Bollinger Bands (20, 2)** — squeeze (ก่อน breakout) และ mean reversion ช่วง sideway

### Regime
- **ADX (14)** — วัดความแรงเทรนด์ (ไม่บอกทิศ): < 20 = sideway → เหมาะ mean reversion, > 25 = มีเทรนด์ → เหมาะ pullback/breakout
- **BB width / ATR percentile** — ใช้คู่กับ ADX เพื่อแยก squeeze กับตลาดตาย

### Volume / Order Flow
- **Volume** + **Volume MA(20)** — ยืนยัน breakout (volume ≥ 1.5–2× ค่าเฉลี่ย)
- **CVD (Cumulative Volume Delta)** — แรงซื้อ market vs แรงขาย market
- **Open Interest** (Futures) — OI เพิ่ม + ราคาขึ้น = เงินใหม่เข้า; OI ลด = ปิดสถานะ
- **Liquidation data** — การ squeeze มักทำให้ราคาพุ่งแรงชั่วคราว

> **หลักการ:** ใช้อินดิเคเตอร์ไม่เกิน 3–4 ตัวจากคนละกลุ่ม (trend + momentum + volatility + volume) อินดิเคเตอร์กลุ่มเดียวกันหลายตัวให้ข้อมูลซ้ำกัน (multicollinearity)

---

## 4. Price Action & Market Structure

- **Market structure:** HH/HL = ขาขึ้น, LH/LL = ขาลง, **Break of Structure (BOS)** / **Change of Character (CHoCH)**
- **Support/Resistance:** high/low ของวันก่อน, high/low ของ session (เอเชีย/ยุโรป/อเมริกา), เลขกลม (round numbers)
- **Liquidity sweep:** ราคาเจาะ high/low เดิมเพื่อกิน stop แล้วกลับตัว
- **Breakout & Retest:** ทะลุแนว → ย่อกลับมาทดสอบ → เข้า
- **Candlestick:** engulfing, pin bar/rejection wick, inside bar — ใช้เป็น trigger ที่โซนสำคัญเท่านั้น ไม่ใช่กลางอากาศ

---

## 5. Setup มาตรฐาน (ต้องครบทุกช่องก่อนเข้า)

### Setup A — Trend Pullback
- **Bias:** 15m เป็นขาขึ้น, ราคาอยู่เหนือ VWAP และ EMA 50 ใน 1m
- **Entry:** ราคาย่อมาแตะ EMA 21 หรือ VWAP + Stoch RSI ตัดขึ้นจากโซนล่าง + แท่งยืนยัน (rejection/engulfing)
- **Stop:** ใต้ swing low ล่าสุด หรือ 1–1.5 × ATR
- **Target:** swing high เดิม หรือ RR ≥ 1.5 หลังหัก fee
- **Invalidate:** แท่ง 1m ปิดใต้ EMA 50

### Setup B — VWAP Mean Reversion (ตลาด sideway)
- **เงื่อนไข:** ADX(14) < 20 / BB แคบ / 15m ไม่มีเทรนด์
- **Entry:** ราคายืดออกจาก VWAP ≥ 2 × ATR + แตะ BB ขอบนอก + RSI divergence + แท่งยืนยันกลับตัว (ปิดแล้ว)
- **Stop:** เลย extreme ของการยืด (high/low สุด) + 0.5 × ATR
- **Target:** กลับสู่ VWAP หรือเส้นกลาง BB (ต้องได้ RR ≥ 1.5 หลัง fee — ถ้า VWAP ใกล้เกินไปให้ข้าม)
- **Invalidate:** ADX ขึ้นเกิน 25 หรือแท่ง 1m ปิดนอก BB ต่อเนื่อง 2 แท่งในทิศที่ยืด
- **ห้ามใช้:** เมื่อมีข่าวหรือเทรนด์แรง (mean reversion พังเร็วมากในเทรนด์)

### Setup C — Breakout with Volume
- **เงื่อนไข:** BB squeeze อย่างน้อย 15–30 แท่ง, แนวต้าน/รับชัด
- **Entry:** แท่งปิดทะลุแนว + volume ≥ 2× MA(20) หรือรอ retest
- **Stop:** กลับเข้าในกรอบ (อีกฝั่งของแนวที่ทะลุ หรือ low/high ของแท่ง retest)
- **Target:** measured move = ความสูงของกรอบ squeeze ฉายจากจุดทะลุ หรือแนวสำคัญถัดไป (RR ≥ 1.5 หลัง fee)
- **Invalidate:** แท่ง 1m ปิดกลับเข้ากรอบ → ออกทันที ไม่รอ SL
- **ระวัง:** false breakout บ่อยมากใน 1m — การรอ retest ลด win ที่พลาดแต่เพิ่มคุณภาพ

---

## 6. ตัวกรอง "ห้ามเทรด" (No-Trade Filters)

- ±15–30 นาทีรอบข่าวใหญ่: **CPI, FOMC, NFP, คำแถลง Fed**, ข่าว ETF/regulation — **กฎนี้ชนะหน้าต่าง NY ในหมวด 13.2** (CPI/NFP ออก 08:30 ET ตรงกับต้นหน้าต่างพอดี)
- ช่วง volume ต่ำผิดปกติ (เช่น ช่วงวันหยุด, ระหว่าง session)
- Spread กว้างกว่าปกติ หรือ order book บาง
- ATR(14) 1m ต่ำกว่า breakeven move หรือ target ทำได้ไม่ถึง 3× breakeven
- ใกล้เวลาตัด funding (Futures) หากถือข้ามรอบ
- หลังแพ้ติดกันถึงลิมิต หรือถึง daily loss limit แล้ว
- เหรียญ market cap เล็ก / เพิ่งลิสต์ (manipulation สูง)
- **1–3 นาทีแรกหลังเปิด session** (spread กว้าง, slippage สูง, wick หลอก) — รอให้ Opening Range ก่อตัว
- **นอกหน้าต่าง session** ที่กำหนด (หมวด 13) — ไม่เทรดเพียงเพราะเห็นสัญญาณ
- **วันหยุดตลาดหุ้น** ของประเทศนั้น เช่น US Thanksgiving (พฤหัสที่ 4 ของ พ.ย. NYSE ปิด, วันศุกร์ถัดไปปิด 13:00 ET; ปี 2026 = 26–27 พ.ย.), Christmas, UK bank holiday, วันหยุดญี่ปุ่น — volume ช่วงเปิดจะไม่เป็นไปตามปกติ (ตรวจปฏิทินจริงของปีนั้นทุกครั้ง)
- **เสาร์–อาทิตย์** ไม่มีการเปิดตลาดดั้งเดิม — ข้ามหรือลดขนาด

---

## 7. Risk Management (หัวใจของระบบ)

### Position sizing
```
risk_amount   = equity × risk_per_trade                  (แนะนำ 0.25% – 1%)
stop_distance = |entry - stop| / entry
cost_rt       = fee_entry + fee_exit + slippage_estimate  (ใช้ค่า taker ขาออก เพราะ SL เป็น market)
position_size = risk_amount / (stop_distance + cost_rt)   (notional USDT)
quantity      = position_size / entry  → ปัดลงตาม stepSize ของ symbol
```
ตัวอย่าง: ทุน 1,000 USDT, risk 0.5% = 5 USDT, stop ห่าง 0.25%, cost_rt = 0.05% + 0.05% + 0.02% = 0.12%
→ position = 5 / (0.0025 + 0.0012) = 5 / 0.0037 ≈ **1,351 USDT** (leverage ~1.4x)
→ ตรวจ: โดน SL = 1,351 × 0.25% ≈ 3.38 + ต้นทุน 1,351 × 0.12% ≈ 1.62 → รวม ≈ **5.00 USDT** ✓

> ถ้าไม่รวม cost_rt จะได้ 2,000 USDT และขาดทุนจริงตอนโดน SL ≈ 7.40 USDT (เกินแผน ~48%) — ใน 1m stop แคบ ทำให้ fee มีผลมาก
> ตรวจ `minNotional` / `stepSize` / `tickSize` จาก `GET /fapi/v1/exchangeInfo` ก่อนส่งคำสั่ง

### กฎบังคับ
- **Risk/Reward ≥ 1.5 หลังหักค่าธรรมเนียม**
- **Daily loss limit:** 2–3% ของทุน → หยุดทั้งวัน
- **Max consecutive losses:** 3–4 ไม้ → พัก
- **Leverage:** ใช้เพื่อลดเงินค้ำประกัน ไม่ใช่เพื่อเพิ่มความเสี่ยง; คำนวณ **ราคา liquidation** ต้องอยู่ไกลกว่า stop มาก
- ใช้ **Isolated margin** สำหรับมือใหม่, ตั้ง stop ในระบบทุกครั้ง (ไม่ใช่ mental stop)
- ไม่ถัวขาดทุน (no averaging down)

---

## 8. หลักวิชาการ / สถิติที่ต้องเข้าใจ

### 8.1 Expectancy (ค่าคาดหวัง)
```
E = (WinRate × AvgWin) − (LossRate × AvgLoss) − AvgCostPerTrade
```
ระบบมีกำไรระยะยาวก็ต่อเมื่อ **E > 0 หลังหักต้นทุน** — win rate สูงอย่างเดียวไม่พอ

| RR | Win rate ขั้นต่ำเพื่อเท่าทุน (ไม่รวม fee) |
|---|---|
| 1 : 1 | 50% |
| 1 : 1.5 | 40% |
| 1 : 2 | 33.3% |
| 1 : 3 | 25% |

สูตร: `breakeven_winrate = 1 / (1 + RR)`

### 8.2 ตัวชี้วัดประสิทธิภาพ
- **Profit Factor** = gross profit / gross loss (ควร > 1.3 หลัง fee)
- **Max Drawdown** และระยะเวลา drawdown
- **Sharpe / Sortino ratio**
- **Win rate, Avg win/loss, จำนวนไม้**

### 8.3 Kelly Criterion (ใช้แบบ fractional เท่านั้น)
```
f* = W − (1 − W) / R      (W = win rate, R = avgWin/avgLoss)
```
ใช้ **¼ – ½ Kelly** เพราะค่าประมาณ W และ R มี error เสมอ

### 8.4 ทฤษฎีตลาด
- **Market noise / Random walk:** ใน timeframe เล็ก การเคลื่อนไหวส่วนใหญ่ใกล้เคียงสุ่ม — edge มีขนาดเล็กมาก
- **Efficient Market Hypothesis:** edge ที่ชัดเจนมักถูกใช้จนหมด ต้องหาความได้เปรียบเฉพาะทาง (ต้นทุนต่ำ, การจัดการความเสี่ยง, วินัย)
- **Momentum vs Mean reversion:** ตลาดสลับ regime — ระบบเดียวไม่เวิร์กทุกสภาวะ ต้องมี **regime filter** (เช่น ADX, BB width, slope ของ EMA)
- **Volatility clustering:** ความผันผวนสูงมักตามด้วยความผันผวนสูง (แนวคิด GARCH)

### 8.5 Backtesting ที่ถูกต้อง
- **Look-ahead bias:** ห้ามใช้ข้อมูลแท่งที่ยังไม่ปิด — ใช้เฉพาะแท่งที่ปิดแล้ว
- **Overfitting:** ปรับพารามิเตอร์จนสวยในอดีตแต่พังในอนาคต → พารามิเตอร์ยิ่งน้อยยิ่งดี
- **Out-of-sample / Walk-forward testing:** แบ่งข้อมูล train / test, ทดสอบหลายช่วงตลาด (ขึ้น/ลง/sideway)
- **รวม fee + slippage + spread** ในทุก backtest
- **ขนาดตัวอย่าง:** อย่างน้อย 100–200 เทรดขึ้นไปก่อนสรุปผล
- **Monte Carlo:** สลับลำดับเทรดเพื่อดูช่วง drawdown ที่เป็นไปได้

---

## 9. ข้อมูลและ API ของ Binance (อ้างอิงทางเทคนิค)

- **Kline REST (Spot):** `GET /api/v3/klines?symbol=BTCUSDT&interval=1m&limit=500`
- **Kline REST (USDⓈ-M Futures):** `GET /fapi/v1/klines?symbol=BTCUSDT&interval=1m`
- **Futures WebSocket (market data):** `wss://fstream.binance.com/market` (repo ใช้ค่านี้ใน `src/market/klines.ts` ผ่าน env `BINANCE_MARKET_WS`) stream `btcusdt@kline_1m`, `btcusdt@markPrice@1s`
  - Binance แยก WS ของ Futures เป็น path ตามประเภท (`/public`, `/market`, `/private`) — URL เดิมไม่มี path อาจถูกปิด ตรวจเอกสารล่าสุด
  - combined stream: `wss://fstream.binance.com/market/stream?streams=btcusdt@kline_1m/ethusdt@kline_1m`
- **Funding / mark price:** `GET /fapi/v1/premiumIndex` → ใช้ `nextFundingTime` (ห้ามสมมติว่าทุกคู่ตัดทุก 8 ชม.)
- **Hedge Mode / คำสั่ง Stop-TP:** ดูหมวด 14 — **STOP_MARKET / TAKE_PROFIT_MARKET ต้องส่งผ่าน Algo Order (`POST /fapi/v1/algoOrder`) ไม่ใช่ `/fapi/v1/order`**
- **WebSocket stream:** `<symbol>@kline_1m` (เช่น `btcusdt@kline_1m`)
  - ใช้ค่าเมื่อ `k.x == true` เท่านั้น (แท่งปิดแล้ว) เพื่อเลี่ยง repaint / look-ahead
- **Order book:** `<symbol>@depth` หรือ `@depth20@100ms`
- **Aggregated trades** (สำหรับ CVD): `<symbol>@aggTrade`
- เคารพ **rate limits** (ดู header `X-MBX-USED-WEIGHT-1M` และ `X-MBX-ORDER-COUNT-1M`; โดน 429 แล้วต้องหยุด ไม่งั้นโดน ban IP เป็น 418)
- `GET /fapi/v1/klines` ดึงได้สูงสุด `limit=1500` แท่งต่อครั้ง
- ทดสอบที่ **Testnet** ก่อนเสมอ
- เวลาในข้อมูลเป็น **UTC (milliseconds)** — แปลงเป็นเวลาไทย +7 เมื่อแสดงผล

> endpoint และ limit อาจเปลี่ยน — ตรวจสอบกับเอกสาร Binance API ล่าสุดก่อนเขียนโค้ดจริง

---

## 10. Workflow การวิเคราะห์ (ทำตามลำดับทุกครั้ง)

1. **ตรวจ context:** คู่เหรียญ, fee tier, ทุน, risk per trade, **position ที่เปิดอยู่ทั้งฝั่ง LONG และ SHORT**
2. **ตรวจ session (หมวด 13):** ตอนนี้อยู่ session ไหน, ผ่านเวลาเปิดมากี่นาที, อยู่ในหน้าต่างเทรดหรือไม่, ช่วงนี้เป็น DST หรือเวลามาตรฐาน
3. **No-trade check:** ข่าว, วันหยุด, funding ใกล้ไหม, spread/volume, ATR พอกับ fee ไหม
4. **Key levels:** Asian range, high/low session ก่อนหน้า, high/low วันก่อน, daily open (07:00), weekly open, VWAP
5. **Bias (15m/1h) + โครงสร้าง (5m)**
6. **Opening Range:** รอให้ครบ N นาทีแรก แล้วบันทึก OR high/low/width
7. **เลือก setup** (A/B/C หรือ ORB / Sweep ในหมวด 13.4)
8. **Trigger (1m):** ใช้เฉพาะแท่งที่ปิดแล้ว
9. **คำนวณ:** entry, stop, target, RR หลัง fee, position size, ราคา liquidation, **positionSide + side ของทุกคำสั่ง (หมวด 14)**
10. **สรุปผลตาม template** และรอผู้ใช้ตัดสินใจเอง

### Output Template
```
คู่: BTCUSDT (USDⓈ-M Futures, Hedge Mode)
Session: Asia / London / NY   เปิดเมื่อ: HH:MM (เวลาไทย)   ผ่านมา: .. นาที
DST: US = EST/EDT, UK = GMT/BST
Opening Range (N นาที): High ...  Low ...  Width ...% (= ..× ATR)
Key levels: Asian H/L ... | Prev session H/L ... | Daily open ... | VWAP ...
Funding ถัดไป: HH:MM (อีก .. นาที)
Position ปัจจุบัน: LONG ... / SHORT ...
Regime: เทรนด์ขึ้น / ลง / Sideway  (เหตุผล: ...)
Bias 15m: ...
Setup: A / B / C / D / E / F
เงื่อนไขที่ครบ: [✓] ... [✓] ... [✗] ...
Entry: ...   Stop: ...   Target: ...
RR (หลัง fee): ...
Breakeven move: ...%   ATR(14) 1m: ...%   Target / Breakeven: ..×  (ต้อง ≥ 3×)
Position size: ... (risk ... USDT = ...% ของทุน)
Liquidation price (ถ้ามี): ...
คำสั่ง (Hedge Mode):
  เปิด:  side=... positionSide=...  type=LIMIT/MARKET
  SL:    algoOrder STOP_MARKET        side=... positionSide=... triggerPrice=...
  TP:    algoOrder TAKE_PROFIT_MARKET side=... positionSide=... triggerPrice=...
Invalidation: ...
ข้อควรระวัง: ...
สถานะ: "รอยืนยัน" / "ยังไม่เข้าเงื่อนไข — ไม่ควรเข้า"
⚠️ เป็นการวิเคราะห์ตามกฎ ไม่ใช่คำแนะนำการลงทุน
```

---

## 11. Trading Journal (บังคับสำหรับการพัฒนา)

บันทึกทุกไม้: วันเวลา, คู่, setup, เหตุผลเข้า, entry/stop/target, ผล, fee จริง, slippage จริง, อารมณ์ขณะเทรด, ภาพกราฟ
ทบทวนทุกสัปดาห์: setup ไหนมี expectancy บวก/ลบ → ตัด setup ที่ติดลบทิ้ง

---

## 12. จิตวิทยาการเทรด

- **Overtrading** คือศัตรูอันดับ 1 ของคนเทรด 1m (ไม้เยอะ = fee เยอะ)
- **Revenge trading** หลังขาดทุน → ใช้ daily loss limit บังคับหยุด
- **FOMO** ไล่ราคา → เข้าเฉพาะเมื่อ setup ครบ
- ระบบที่ดีต้อง "น่าเบื่อ" และทำซ้ำได้

---

## 13. Session Open Playbook (Asia / London / New York)

คริปโตเทรด 24/7 แต่ volume และ volatility พุ่งขึ้นชัดเจนตอนตลาดดั้งเดิมเปิด เพราะสถาบัน, market maker และเทรดเดอร์ของแต่ละภูมิภาคเข้ามาพร้อมกัน

### 13.1 เวลาเปิด (เวลาไทย UTC+7) — ต้องคำนึงถึง DST เสมอ

| Session | อ้างอิง | ช่วงเวลามาตรฐาน (ฤดูหนาว) | ช่วง DST (ฤดูร้อน) |
|---|---|---|---|
| **Asia** | Tokyo 09:00 JST = 00:00 UTC (= daily candle open + funding) | **07:00** | 07:00 (ญี่ปุ่นไม่มี DST) |
| Asia (จีน/ฮ่องกง) | HK 09:30 HKT | 08:30 | 08:30 |
| **London** | LSE 08:00 London time | **15:00** (GMT) | **14:00** (BST) |
| **NY — ข่าวเศรษฐกิจ** | 08:30 ET (CPI, NFP, Jobless Claims) | **20:30** (EST) | **19:30** (EDT) |
| **NY — ตลาดหุ้นเปิด** | NYSE 09:30 ET | **21:30** (EST) | **20:30** (EDT) |
| London–NY overlap | — | ~20:30–00:00 | ~19:30–23:00 |

**ช่วงเปลี่ยนเวลา (สำคัญมาก เพราะ US กับ UK เปลี่ยนไม่พร้อมกัน):**

| ช่วง | London เปิด | NYSE เปิด |
|---|---|---|
| 25 ต.ค. – 1 พ.ย. 2026 (UK กลับเวลามาตรฐานแล้ว, US ยัง DST) | 15:00 | 20:30 |
| 1 พ.ย. 2026 – 14 มี.ค. 2027 (ทั้งคู่เวลามาตรฐาน) | 15:00 | 21:30 |
| 14 มี.ค. – 28 มี.ค. 2027 (US เข้า DST ก่อน, UK ยัง) | 15:00 | 20:30 |
| 28 มี.ค. 2027 เป็นต้นไป (ทั้งคู่ DST) | 14:00 | 20:30 |

กฎจำ: **UK** เปลี่ยนวันอาทิตย์สุดท้ายของ มี.ค. / ต.ค. — **US** เปลี่ยนอาทิตย์ที่ 2 ของ มี.ค. / อาทิตย์แรกของ พ.ย.
→ ทุกปีจะมีช่วง ~2–3 สัปดาห์ (มี.ค.) และ ~1 สัปดาห์ (ต.ค.–พ.ย.) ที่ห่างกันผิดปกติ — **ดูจากวันที่จริงเสมอ ว่าตอนนี้อยู่แถวไหน**

> ในโค้ด **ห้าม hardcode offset** — คำนวณจาก timezone จริงทุกครั้ง:

TypeScript (ใช้กับ repo นี้ ไม่ต้องลง library):
```ts
const SESSIONS = {
  ASIA:   { tz: "Asia/Tokyo",       h: 9, m: 0 },
  LONDON: { tz: "Europe/London",    h: 8, m: 0 },
  NY:     { tz: "America/New_York", h: 9, m: 30 },
} as const;

// คืนเวลาเปิด session เป็น Date (UTC instant) ของวันที่ y-mo-d ตามปฏิทินของ timezone นั้น
function sessionOpen(name: keyof typeof SESSIONS, y: number, mo: number, d: number): Date {
  const { tz, h, m } = SESSIONS[name];
  const guess = Date.UTC(y, mo - 1, d, h, m);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }).formatToParts(new Date(guess)).map((x) => [x.type, Number(x.value)]),
  );
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess; // ms
  return new Date(guess - offset);
}
// แสดงเป็นเวลาไทย: sessionOpen("NY", 2026, 11, 12).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })
```

Python (บน Windows ต้อง `pip install tzdata`):
```python
from datetime import datetime, date, time
from zoneinfo import ZoneInfo

BKK = ZoneInfo("Asia/Bangkok")
SESSIONS = {
    "ASIA":   ("Asia/Tokyo",       time(9, 0)),
    "LONDON": ("Europe/London",    time(8, 0)),
    "NY":     ("America/New_York", time(9, 30)),
}

def session_open_bkk(name: str, d: date) -> datetime:
    tz, t = SESSIONS[name]
    return datetime.combine(d, t, tzinfo=ZoneInfo(tz)).astimezone(BKK)
```

### 13.2 หน้าต่างเทรด (Trading Window)

| Session | เตรียมตัว (ไม่เข้าไม้) | หน้าต่างเข้าไม้ | ลักษณะตลาดโดยทั่วไป |
|---|---|---|---|
| Asia | 06:45 – 07:03 | **07:03 – 09:00** | volatility ต่ำกว่า, มักสร้างกรอบ (range) → mean reversion เหมาะกว่า |
| London | เปิด −15 นาที ถึง เปิด | **เปิด +3 ถึง +90 นาที** (ORB: หลัง OR ครบ N นาที) | volume เพิ่มชัด, มักทดสอบ/กวาด high-low ของ Asian range |
| NY | ก่อน 08:30 ET | **08:30 ET ถึง NYSE เปิด +90 นาที** | volatility สูงสุด, สหสัมพันธ์กับ Nasdaq/S&P สูงช่วงเปิด |

**หมายเหตุหน้าต่าง (ใช้ลำดับความสำคัญในหมวด 0.5):**
- **Asia 07:00** = daily open + funding → ห้ามเข้า 07:00 ±2 นาที จึงเริ่ม 07:03
- **London ฤดูหนาว (15:00)** ตรงกับเวลาตัด funding → ห้ามเข้า 14:58–15:03; ฤดูร้อน (14:00) ไม่ชน
- ช่วง "เตรียมตัว" ใช้มาร์ก key levels (13.3) และตั้ง alert เท่านั้น
- **NY วันที่มีข่าวแรง** (CPI, NFP, PCE, GDP): เริ่มหลังข่าว **+15–30 นาที** แทน 08:30 ET; ช่วง 1–3 นาทีแรกหลัง NYSE เปิดก็ห้ามเข้า
- **FOMC** ออก 14:00 ET (02:00/03:00 เวลาไทย) อยู่นอกหน้าต่าง แต่ถ้าถือข้ามคืนต้องระวัง

**กฎ:** จำกัดจำนวนไม้ต่อ session (เช่น สูงสุด 2–3 ไม้) และ **loss limit ต่อ session** (เช่น 1% ของทุน) — แพ้ครบแล้วรอ session ถัดไป

### 13.3 Key Levels ที่ต้องมาร์กก่อนทุก session

- **Asian Range:** high/low ระหว่าง 07:00 – ก่อน London เปิด (14:00/15:00)
- **High/Low ของ session ก่อนหน้า** (London H/L ก่อน NY, NY H/L ก่อน Asia)
- **Previous Day High/Low** (วันของ Binance เริ่ม 07:00 เวลาไทย)
- **Daily Open** (07:00) และ **Weekly Open** (จันทร์ 07:00)
- **VWAP** (reset 07:00) และ **Anchored VWAP** จากเวลาเปิด session
- **CME Gap:** เดิม CME Bitcoin futures หยุดช่วงสุดสัปดาห์ ทำให้เกิดช่องว่างราคาวันจันทร์ — แต่ CME ประกาศเปิด crypto futures เทรด **24/7 ตั้งแต่ปี 2026** ถ้ามีผลแล้ว gap สุดสัปดาห์จะไม่เกิดอีก → **ตรวจสถานะชั่วโมงเทรดของ CME ก่อนใช้**; ถ้ายังมี gap ให้ถือเป็นสมมติฐานที่ต้อง backtest

### 13.4 Setup เฉพาะช่วงเปิด session

#### Setup D — Opening Range Breakout (ORB)
- **OR** = high/low ของ N นาทีแรกหลังเปิด (ค่าเริ่มต้น N = 15; ทดสอบ 5/15/30)
- **กรอง:** OR width ต้อง ≥ breakeven × 2 (คุ้ม fee) และ ≤ ~3 × ATR(14) ของ 5m (กว้างไปแปลว่าวิ่งหมดแรงแล้ว)
- **Long:** แท่ง 1m **ปิด** เหนือ OR high + volume ≥ 1.5× MA(20) + อยู่เหนือ VWAP
  → หรือรอ retest OR high เป็นแนวรับ
- **Stop:** กลับเข้ากรอบ (ใต้ OR mid หรือใต้ low ของแท่ง retest)
- **Target:** 1× – 2× OR width หรือ high ของ session/วันก่อนหน้า
- **Short:** กลับด้านทั้งหมด

#### Setup E — Session Sweep & Reversal (Liquidity Grab)
- ราคาเจาะ **Asian high/low** (ตอน London เปิด) หรือ **London high/low** (ตอน NY เปิด) แล้ว **ปิดกลับเข้ากรอบภายใน 1–3 แท่ง**
- ยืนยันด้วย rejection wick / CHoCH ใน 1m / CVD divergence
- **Entry:** สวนทิศที่เจาะ, **Stop:** เลย wick สุดของการ sweep, **Target:** กลางกรอบ → ฝั่งตรงข้ามของกรอบ
- เป็นสมมติฐานที่นิยมในหมู่เทรดเดอร์ (เช่นแนวคิด "Judas swing") **ไม่ใช่กฎตายตัว** — ต้องพิสูจน์ด้วย backtest ของตัวเอง

#### Setup F — Session Continuation
- London สร้างเทรนด์ชัด → ตอน NY เปิด รอ pullback ไป VWAP/EMA 21 ใน 1m แล้วเข้าตามทิศ London (ใช้กฎของ Setup A)

### 13.5 ปฏิสัมพันธ์กับ Funding

funding มาตรฐานตัดที่ 00:00 / 08:00 / 16:00 UTC = **07:00 / 15:00 / 23:00 เวลาไทย**
- **07:00** ตรงกับ Asia open + daily open
- **15:00** ตรงกับ **London open ในช่วงที่ UK ใช้เวลามาตรฐาน (GMT, ปลาย ต.ค. – ปลาย มี.ค.)**
- บางคู่ตัดทุก 4 ชม. หรือถี่กว่า → ตรวจ `nextFundingTime` ทุกครั้ง
- ช่วง ±2 นาทีรอบ funding มักมี wick แรง/ราคาบิด — ไม่เข้าไม้ใหม่ในช่วงนี้

### 13.6 วัดผลแยกตาม session
บันทึก tag session ในทุกไม้ แล้วคำนวณ expectancy, win rate, profit factor **แยก Asia / London / NY**
→ เก็บไว้เฉพาะ session × setup ที่ expectancy เป็นบวกหลัง fee อย่างน้อย 100 ไม้

---

## 14. Binance Futures Hedge Mode — กฎการจัดการคำสั่ง

### 14.1 พื้นฐาน
- Hedge Mode = ถือ **LONG และ SHORT ในเหรียญเดียวกันแยกกันได้** (`dualSidePosition=true`)
- ตรวจโหมด: `GET /fapi/v1/positionSide/dual` | เปลี่ยน: `POST /fapi/v1/positionSide/dual` (เปลี่ยนไม่ได้ถ้ามี position หรือคำสั่งค้าง)
- **ทุกคำสั่งต้องระบุ `positionSide` = LONG หรือ SHORT**
- **ห้ามส่ง `reduceOnly` ใน Hedge Mode** — การปิดทำด้วย side ตรงข้าม + positionSide เดิม

| การกระทำ | side | positionSide |
|---|---|---|
| เปิด Long | BUY | LONG |
| **ปิด Long** | SELL | LONG |
| เปิด Short | SELL | SHORT |
| **ปิด Short** | BUY | SHORT |

> ⚠️ ข้อผิดพลาดที่พบบ่อยที่สุด: ตั้งใจ "ปิด Long" แต่ส่ง `SELL` + `positionSide=SHORT` → กลายเป็น **เปิด Short ใหม่** ทำให้ถือทั้งสองฝั่ง จ่าย fee สองต่อ และใช้ margin เพิ่ม

### 14.2 Stop Loss / Take Profit (หลังการย้ายไป Algo Service)
- ตั้งแต่ ธ.ค. 2025 คำสั่ง **STOP_MARKET, TAKE_PROFIT_MARKET, STOP, TAKE_PROFIT, TRAILING_STOP_MARKET** ต้องส่งที่ **`POST /fapi/v1/algoOrder`** (`algoType=CONDITIONAL`)
- ถ้าส่งผ่าน `/fapi/v1/order` จะได้ error **-4120 STOP_ORDER_SWITCH_ALGO**
- ยกเลิก: `DELETE /fapi/v1/algoOrder` (ด้วย `algoId` หรือ `clientAlgoId`), `DELETE /fapi/v1/algoOpenOrders` (ทั้ง symbol)
- ดูคำสั่งค้าง: `GET /fapi/v1/openAlgoOrders` — **คำสั่ง algo จะไม่แสดงใน `GET /fapi/v1/openOrders`** ต้องเช็คทั้งสองที่
- อัปเดตสถานะผ่าน user data stream event **`ALGO_UPDATE`**
- หลังการย้าย **ไม่มีการเช็ค margin ก่อนคำสั่ง trigger** → ต้องเช็ค margin เองก่อนวาง
- ตัวอย่าง SL ของ Long: `type=STOP_MARKET, side=SELL, positionSide=LONG, triggerPrice=..., closePosition=true`
- `workingType`: `MARK_PRICE` ลดโอกาสโดน wick หลอก/ราคาบิด, `CONTRACT_PRICE` ตอบสนองเร็วกว่า — เลือกแล้วใช้ให้สม่ำเสมอ ทั้งใน backtest และจริง
- **วาง SL ทันทีหลัง entry fill** ทุกครั้ง — ห้ามมี position ที่ไม่มี SL ใน 1m
- ราคา `triggerPrice` ต้องปัดตาม `tickSize` ของ symbol ไม่งั้นโดน reject

**Error ที่เจอจริงใน repo นี้ (`src/binance.ts`, `src/processor.ts`):**

| Error | สาเหตุ | วิธีแก้ |
|---|---|---|
| **-4120** STOP_ORDER_SWITCH_ALGO | ส่ง STOP_MARKET ไป `/fapi/v1/order` | ส่งไป `/fapi/v1/algoOrder` |
| **-4130** | มี stop แบบ `closePosition=true` ได้ **ฝั่งละ 1 ตัว** ต่อ symbol | ยกเลิกตัวเก่าก่อน แล้ววางใหม่ (ถ้าวางใหม่ล้มเหลว ให้วางตัวเก่ากลับคืน) |
| **-4136** | ใช้ `closePosition=true` กับคำสั่ง **MARKET** ธรรมดา | ปิดด้วย MARKET + `quantity` เต็มฝั่ง + side ตรงข้าม + positionSide เดิม |
| **-1106** | ส่ง `reduceOnly` ใน Hedge Mode | ตัด `reduceOnly` ออก |

> library เก่าบางตัว (เช่น python-binance เวอร์ชันเก่า) อาจยังส่ง stop ไปที่ endpoint เดิม — ตรวจเวอร์ชันและเอกสาร API ล่าสุดก่อนใช้

### 14.3 กฎความเสี่ยงเฉพาะ Hedge Mode
- **ห้าม "ล็อกพอร์ต" (lock / hedge ไม้ที่ขาดทุนด้วยฝั่งตรงข้าม)** — ไม่ได้ลดการขาดทุน แค่แช่แข็งไว้ ขณะที่จ่าย fee เพิ่ม และ funding ทั้งสองฝั่ง; การตัดสินใจปิดไม้แพ้ยิ่งยากขึ้น
- **ค่าเริ่มต้น: เปิดได้ทีละฝั่งต่อเหรียญ** เว้นแต่ setup ระบุชัดว่าต้องการทั้งสองฝั่ง (เช่น scalp สั้นสวนทิศในขณะที่ถือ swing อีกฝั่ง) และต้องมี SL ของแต่ละฝั่ง
- คำนวณ risk **ต่อฝั่ง** และ **net exposure รวม**; risk รวมทุก position ต้องไม่เกินลิมิตรายวัน
- **Cross margin:** ฝั่งที่ขาดทุนดึง margin รวมของบัญชี — แนะนำ **Isolated** แยกแต่ละฝั่งสำหรับ scalping
- ราคา liquidation คำนวณแยกต่อฝั่ง — ต้องอยู่ไกลกว่า SL มาก
- ก่อนวิเคราะห์ทุกครั้ง ให้ดึง position ปัจจุบัน (`GET /fapi/v3/positionRisk` หรือเวอร์ชันที่ใช้อยู่) และคำสั่งค้างทั้ง order ปกติ + algo order เพื่อไม่ให้ซ้อนคำสั่ง

---

## 15. ใช้กับระบบใน repo นี้ (scalp engine)

skill นี้ถูก implement เป็น engine แยกใน `src/scalp/` (ไม่ยุ่งกับ EMA engine เดิม)

| ส่วน | ที่อยู่ |
|---|---|
| กฎ / ตัวกรอง (Setup A–F, หมวด 0.5) | `src/scalp/strategy.ts` |
| อินดิเคเตอร์ (RSI, Stoch RSI, BB, ADX, bias 15m) | `src/scalp/indicators.ts` |
| เวลาเปิด session ตาม DST + วันหยุด NYSE | `src/scalp/sessions.ts` |
| ค่า default + ฟิลด์ตั้งค่า | `src/scalp/settings.ts` ↔ ตาราง `scalp_settings` (`sql/003` + `sql/004`) |
| Preset ต่อเหรียญ (XAUUSDT, NVDAUSDT) | `src/scalp/presets.ts` |
| Position sizing (หมวด 7) | `src/scalp/sizing.ts` (`sizing = risk`) |
| หน้า admin | `/admin/scalp` |
| Backtest แยก session × setup (หมวด 13.6) | `npm run backtest:scalp -- --preset nvda --days 180 --set use_pullback=true` |

การแปลง setup เป็นกฎเชิงกล (ไม่ต้องตีความ):
- **A:** bias 15m (EMA20/50) ตรงทิศ + ราคาเหนือ VWAP/EMA50 + ย่อแตะ EMA21/VWAP ใน N แท่ง + Stoch RSI ตัดจากโซน ≤20 + แท่งยืนยัน → ออกเมื่อปิดผ่าน EMA50
- **B:** ADX(1m) < 20 + bias 15m = 0 + ห่าง VWAP ≥ 2 ATR + แตะ BB นอก + RSI divergence → ออกเมื่อ ADX > 25 หรือปิดนอก BB 2 แท่ง
- **C:** BB width ≤ percentile 20 ของ 120 แท่ง ต่อเนื่อง ≥ 15 แท่ง → ปิดทะลุกรอบ + volume ≥ 2× → ออกเมื่อปิดกลับเข้ากรอบ
- **F:** London วิ่ง ≥ 3× ATR(5m) และปิดใน 1/3 บน/ล่างของกรอบ → ตอน NY ใช้กฎ A โดยใช้ทิศ London แทน bias

**ผล backtest ล่าสุด (2026-11-12, ค่า preset + เปิดทุก setup):** XAUUSDT 35 ไม้ −14.2R (ATR 1m ของทองแค่ 0.02–0.065% ต่ำกว่า breakeven ~0.09% เกือบตลอด), NVDAUSDT 121 ไม้ +0.03R/ไม้ แต่ครึ่งหลังติดลบ — **ยังไม่มี setup ไหนครบ 100 ไม้และเป็นบวกสม่ำเสมอ** อย่าแนะนำให้เปิดเงินจริงจากผลนี้

- ยังไม่ได้ implement: bias 1h, ปฏิทินข่าว/earnings อัตโนมัติ (ใส่ `news_times` เอง), entry แบบ LIMIT (maker 0% สำหรับ TradFi), TP แบบ order บน exchange (ตอนนี้ปิด MARKET ตอนแท่งปิด), วันหยุด UK/จีน
- R / daily loss ใน engine คำนวณจาก state ของ engine (หัก fee ตาม settings) ไม่ได้อ่าน PnL จริงจาก Binance
- เมื่อผู้ใช้ขอปรับค่า ให้แนะนำรัน backtest ก่อน และเปลี่ยนค่าผ่าน `/admin/scalp` หรือ SQL `update scalp_settings ...`
