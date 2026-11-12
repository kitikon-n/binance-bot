-- 1m Session Scalp engine settings (1 แถวต่อ strategy) — แยกจาก indicator_settings (EMA engine)
-- รันใน Supabase SQL Editor ครั้งเดียว
-- กฎ/ค่า default มาจาก skill binance-1m-scalping (src/scalp/settings.ts คือ source of truth)

create table if not exists scalp_settings (
  strategy_name          text primary key,   -- = strategies.name (symbol ใช้จาก strategies.symbol)
  enabled                boolean     not null default false,

  -- ① Sessions (เวลาเปิดคำนวณจาก timezone จริง รองรับ DST)
  use_asia               boolean     not null default false,
  use_london             boolean     not null default true,
  use_ny                 boolean     not null default true,
  skip_weekend           boolean     not null default true,
  window_minutes         int         not null default 90,
  skip_first_minutes     int         not null default 3,
  setup                  text        not null default 'both',   -- both | orb | sweep

  -- ② Setup D: Opening Range Breakout
  or_minutes             int         not null default 15,
  orb_stop               text        not null default 'mid',    -- mid | range
  orb_target_mult        numeric     not null default 1.5,
  use_vwap               boolean     not null default true,
  vol_len                int         not null default 20,
  vol_mult               numeric     not null default 1.5,
  min_or_be_mult         numeric     not null default 2,
  max_or_atr5_mult       numeric     not null default 3,

  -- ③ Setup E: Session Sweep & Reversal
  sweep_max_bars         int         not null default 3,
  sweep_need_rejection   boolean     not null default true,
  sweep_stop_atr         numeric     not null default 0.2,
  sweep_target           text        not null default 'mid',    -- mid | opposite

  -- ④ ต้นทุน
  fee_pct                numeric     not null default 0.05,     -- ต่อข้าง (Futures taker VIP0)
  slippage_pct           numeric     not null default 0.02,
  atr_len                int         not null default 14,
  min_atr_be_mult        numeric     not null default 1,
  min_stop_be_mult       numeric     not null default 1,
  min_target_be_mult     numeric     not null default 3,
  min_rr                 numeric     not null default 1.5,

  -- ⑤ ช่วงเวลาห้ามเข้า
  funding_hours          int         not null default 8,
  funding_block_min      int         not null default 2,
  news_block_min         int         not null default 30,
  news_times             text[]      not null default '{}',     -- ISO UTC เช่น 2026-12-10T13:30:00Z

  -- ⑥ Risk
  sizing                 text        not null default 'fixed',  -- fixed (strategies.fixed_quantity) | risk
  risk_pct               numeric     not null default 0.5,
  max_notional           numeric     not null default 1000,
  max_trades_per_session int         not null default 2,
  session_loss_r         numeric     not null default 2,
  daily_loss_r           numeric     not null default 4,
  max_consec_losses      int         not null default 3,
  allow_long             boolean     not null default true,
  allow_short            boolean     not null default true,

  updated_at             timestamptz not null default now()
);

-- ตัวอย่าง: สร้าง strategy ใหม่สำหรับ scalp (symbol ต้องไม่ซ้ำกับ strategy ที่ EMA engine เปิดอยู่)
-- insert into strategies (name, symbol, enabled, webhook_secret, fixed_quantity)
-- values ('scalp_btc', 'BTCUSDT', true, encode(gen_random_bytes(16), 'hex'), 0.002);
--
-- insert into scalp_settings (strategy_name) values ('scalp_btc');   -- ได้ค่า default ทั้งหมด (enabled = false)
