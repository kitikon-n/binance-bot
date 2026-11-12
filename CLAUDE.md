# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install        # Install dependencies
npm run dev        # Dev mode with tsx watch + auto-reload
npm run build      # Compile TypeScript → dist/
npm start          # Run compiled output (production)
npm run backtest:scalp -- --symbol BTCUSDT --days 90   # Backtest scalp engine (no DB row needed)
```

No test suite exists. Validate changes by running `npm run dev` and sending test webhook payloads.

## Architecture

**Purpose:** Fastify microservice that receives TradingView webhooks and executes Binance Futures orders, with trend-based trade filtering.

**Entry point:** `src/index.ts` — registers webhook routes + admin plugin, starts the server, then calls `startEngine()`.

**Signal sources:** signals reach `processSignal()` either from TradingView webhooks or from the built-in **indicator engine** (`src/engine.ts`), a port of the Pine "EMA Cross Indicator" that streams Binance klines itself (so no paid TradingView plan is needed). Engine signals send `use_trend_filter: false` — its own BTC bias filter replaces the `main_trends` filter.

A second, independent **scalp engine** (`src/scalp/`, settings table `scalp_settings`, UI `/admin/scalp`) implements the `binance-1m-scalping` skill: Setups A (trend pullback), B (VWAP mean reversion), C (squeeze breakout), D (opening range breakout), E (session sweep) and F (NY continuation of the London trend). Each setup can be turned on per strategy, and entries are allowed only inside the Asia/London/NY windows (DST-aware via `Intl`; NY anchor 09:30 NYSE / 08:30 data / 08:20 COMEX; NYSE holidays skipped). Filters run in the skill's order: hard stop → time blocks → setup → cost. Per-symbol presets (XAUUSDT, NVDAUSDT) live in `src/scalp/presets.ts`. It shares only `market/klines.ts` and `processSignal()` (signals carry `source: "scalp"`), and it refuses to start on a symbol that an enabled EMA engine strategy also trades (Hedge Mode positions are per account × symbol). With `sizing = risk` it passes a risk-based quantity through `processSignal(payload, { quantity })`, which webhooks can't set.

**Webhook endpoints:**
- `POST /webhook/tradingview` — receives trade signals (open/close long/short)
- `POST /webhook/trend` — updates the current market trend per symbol
- `GET /health` — liveness check
- `GET /` — info
- `GET /admin` — settings UI (`public/admin.html`, **no auth**) + JSON API under `/api/*` (`src/admin.ts`)

**Fire-and-forget pattern:** Both webhook routes respond `202 Accepted` immediately, then delegate to `setImmediate(processSignal)` / `setImmediate(updateMainTrend)` to avoid TradingView's 5-second timeout constraint.

**Core modules:**

| File | Role |
|------|------|
| `src/processor.ts` | Main orchestrator: validates signal → checks trend → places order → logs result |
| `src/binance.ts` | Binance Futures REST client (HMAC-SHA256 signed requests) |
| `src/trend.ts` | Trend read/write logic and rule enforcement |
| `src/supabase.ts` | Supabase client singleton |
| `src/engine.ts` | One `StrategyRunner` per enabled `indicator_settings` row: warm-up replay → live closed bars → `processSignal()`; `reloadEngine()` on settings save |
| `src/indicators/emaCross.ts` | Pine port: EMA cross + slope/ATR + volume + BTC pivot bias (`HtfBias`) + fixed-RR SL/TP close state + optional breakeven SL move (`use_breakeven`, `sql/002_breakeven.sql`) |
| `src/indicators/ta.ts` | Streaming EMA/SMA/RMA/ATR/pivot matching Pine seeding |
| `src/market/klines.ts` | Binance kline REST backfill + combined WS stream (closed bars only, reconnect + gap fill) |
| `src/admin.ts` | `/admin` page + `/api/strategies`, `/api/indicator-settings/:strategy`, `/api/engine/status`, `/api/signals/recent` |
| `src/scalp/settings.ts` | Scalp settings fields (single source for defaults, JSON schema and the `/admin/scalp` form) |
| `src/scalp/strategy.ts` | `ScalpStrategy`: setups A–F, filters, invalidation exits, R accounting; used by engine and backtest |
| `src/scalp/indicators.ts` | RSI, Stoch RSI, Bollinger, ADX, 1m→5m/15m aggregator, 15m EMA bias (separate from `indicators/ta.ts` to keep Pine parity) |
| `src/scalp/sessions.ts` | Session open times from real timezones (Tokyo/Shanghai, London, New York), NYSE holidays, funding distance |
| `src/scalp/presets.ts` | Per-symbol starting values (sessions, fee, funding, VWAP anchor) for XAUUSDT / NVDAUSDT |
| `src/scalp/engine.ts` | One `ScalpRunner` per enabled `scalp_settings` row (1m warm-up 1500 bars → live → `processSignal`) |
| `src/scalp/sizing.ts` | Risk-based quantity: equity × risk% / (stop + fee + slippage), rounded to `MARKET_LOT_SIZE` |
| `src/scalp/routes.ts` | `/admin/scalp` (`public/scalp.html`), `/api/scalp-settings/:strategy`, `/api/scalp/status` |
| `scripts/backtestScalp.ts` | Backtest per session × setup (`npm run backtest:scalp`) |

**Trade flow in `processor.ts`:**
1. Insert raw signal into `signals` table
2. Fetch strategy config from `strategies` table (enabled flag, secret, symbol, quantity)
3. Authenticate signal secret
4. Call `checkTrendRule(action, trend)` — block counter-trend entries
5. If closing: fetch open positions from Binance to determine actual quantity
6. Call `placeFuturesOrder()` — signed POST to Binance API
7. Write outcome to `trades` table (success / failed / skipped / blocked)

**Trend rules** (defined in `src/trend.ts`):
- `open_long` allowed only when trend = `DOWN`
- `open_short` allowed only when trend = `UP`
- `close_long` allowed when trend = `NEUTRAL` or `UP`
- `close_short` allowed when trend = `NEUTRAL` or `DOWN`

## Database (Supabase)

Tables: `signals`, `strategies`, `trades`, `main_trends`, `main_trend_history`, `indicator_settings` (one row per strategy; schema in `sql/001_indicator_settings.sql`, run manually), `scalp_settings` (`sql/003_scalp_settings.sql` then `sql/004_scalp_setups.sql`, run manually; the engine merges missing columns with `SCALP_DEFAULTS`)

Strategies are configured in the DB, not in code. Each strategy has: `name`, `symbol`, `enabled`, `secret`, `quantity`.

## Environment

Copy `.env.example` to `.env` and fill in:
- `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`
- `BINANCE_BASE_URL` (testnet: `https://testnet.binancefuture.com`, mainnet: `https://fapi.binance.com`)
- `BINANCE_API_KEY` / `BINANCE_API_SECRET`
- `TREND_WEBHOOK_SECRET`
- `PORT` (default: 3000)
- `BINANCE_MARKET_REST` / `BINANCE_MARKET_WS` — market data for the engine (default mainnet; WS klines live under `wss://fstream.binance.com/market`)

## Deployment

Configured for Railway via `railway.json` (Nixpacks build, `npm start`, restart on failure up to 10 times).
