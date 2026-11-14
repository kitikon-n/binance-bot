-- MACD 2-TF strategy: เลือกประเภท engine ต่อ strategy + ค่าของ MACD
-- รันใน Supabase SQL Editor ครั้งเดียว (หลัง 002)
--
-- strategy_type = 'macd' → ใช้ MACD runner แทน EMA Cross
--   TF สัญญาณเข้า = คอลัมน์ interval เดิม (default 1m)
--   TF trend      = macd_trend_interval (default 15m)

alter table indicator_settings
  add column if not exists strategy_type        text    not null default 'ema_cross',
  add column if not exists macd_trend_interval  text    not null default '15m',
  add column if not exists macd_trend_fast      int     not null default 12,
  add column if not exists macd_trend_slow      int     not null default 26,
  add column if not exists macd_trend_signal    int     not null default 9,
  add column if not exists macd_entry_fast      int     not null default 12,
  add column if not exists macd_entry_slow      int     not null default 26,
  add column if not exists macd_entry_signal    int     not null default 9,
  add column if not exists macd_hist_threshold  numeric not null default 80;

alter table indicator_settings drop constraint if exists indicator_settings_strategy_type_check;
alter table indicator_settings
  add constraint indicator_settings_strategy_type_check check (strategy_type in ('ema_cross', 'macd'));
