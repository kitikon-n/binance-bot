-- Scalp engine: เพิ่ม Setup A / B / C / F, bias 15m, VWAP anchor, NY/Asia anchor, วันหยุด NYSE
-- รันใน Supabase SQL Editor ครั้งเดียว (หลัง 003)

alter table scalp_settings
  -- ① sessions
  add column if not exists asia_open          text    not null default 'tokyo',  -- tokyo | shanghai
  add column if not exists ny_open            text    not null default '09:30',  -- 09:30 NYSE | 08:30 ข่าว US | 08:20 COMEX
  add column if not exists skip_us_holidays   boolean not null default true,
  -- ② setups (แทนคอลัมน์ setup เดิม)
  add column if not exists use_pullback       boolean not null default false,    -- A
  add column if not exists use_meanrev        boolean not null default false,    -- B
  add column if not exists use_squeeze        boolean not null default false,    -- C
  add column if not exists use_orb            boolean not null default true,     -- D
  add column if not exists use_sweep          boolean not null default true,     -- E
  add column if not exists use_continuation   boolean not null default false,    -- F
  -- ③ bias / VWAP
  add column if not exists use_bias           boolean not null default true,
  add column if not exists bias_ema_fast      int     not null default 20,
  add column if not exists bias_ema_slow      int     not null default 50,
  add column if not exists vwap_anchor        text    not null default 'utc',    -- utc | session
  -- ④ A / F
  add column if not exists pb_touch_bars      int     not null default 3,
  add column if not exists stoch_zone         numeric not null default 20,
  add column if not exists pb_stop            text    not null default 'swing',  -- swing | atr
  add column if not exists pb_stop_atr        numeric not null default 1.2,
  add column if not exists pb_target_rr       numeric not null default 2,
  add column if not exists cont_min_atr5      numeric not null default 3,
  -- ⑤ B
  add column if not exists mr_adx_max         numeric not null default 20,
  add column if not exists mr_adx_exit        numeric not null default 25,
  add column if not exists mr_stretch_atr     numeric not null default 2,
  add column if not exists mr_need_div        boolean not null default true,
  add column if not exists div_lookback       int     not null default 30,
  add column if not exists mr_stop_atr        numeric not null default 0.5,
  add column if not exists mr_target          text    not null default 'vwap',   -- vwap | bb_mid
  -- ⑥ C
  add column if not exists sq_lookback        int     not null default 120,
  add column if not exists sq_pct             numeric not null default 20,
  add column if not exists sq_min_bars        int     not null default 15,
  add column if not exists sq_vol_mult        numeric not null default 2,
  add column if not exists sq_stop            text    not null default 'mid',    -- mid | box
  add column if not exists sq_target_mult     numeric not null default 1,
  add column if not exists sq_expire_bars     int     not null default 30;

-- ย้ายค่าจากคอลัมน์ setup เดิม (both | orb | sweep) แล้วลบทิ้ง
do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'scalp_settings' and column_name = 'setup') then
    update scalp_settings set use_orb = setup in ('both', 'orb'), use_sweep = setup in ('both', 'sweep');
    alter table scalp_settings drop column setup;
  end if;
end $$;

-- ─── ตัวอย่าง: strategy แยกต่อเหรียญ (1 strategy = 1 symbol; ค่าตาม src/scalp/presets.ts) ───
-- fixed_quantity ใช้เมื่อ sizing = 'fixed' — XAU step 0.001 (≈ $4/0.001), NVDA step 0.01; minNotional 5 USDT
--
-- insert into strategies (name, symbol, enabled, webhook_secret, fixed_quantity) values
--   ('scalp_xau',  'XAUUSDT',  true, encode(gen_random_bytes(16), 'hex'), 0.01),
--   ('scalp_nvda', 'NVDAUSDT', true, encode(gen_random_bytes(16), 'hex'), 0.5);
--
-- insert into scalp_settings (strategy_name, use_asia, asia_open, use_london, use_ny, ny_open, vwap_anchor, fee_pct, slippage_pct, funding_hours)
-- values
--   ('scalp_xau',  true,  'shanghai', true,  true, '08:20', 'utc',     0.04,  0.01, 4),
--   ('scalp_nvda', false, 'tokyo',    false, true, '09:30', 'session', 0.025, 0.02, 8);
-- (enabled = false ทั้งคู่ — เปิดที่ /admin/scalp หลัง backtest + ทดสอบ testnet)
