-- MACD: ADX filter + ATR SL/TP + เปิด/ปิดการซ้อนไม้
-- รันใน Supabase SQL Editor ครั้งเดียว (หลัง 003)
-- ค่า default = พฤติกรรมเดิม (ไม่กรอง ADX, ไม่มี SL, ซ้อนไม้ได้)

alter table indicator_settings
  add column if not exists macd_pyramid    boolean not null default true,
  add column if not exists use_adx         boolean not null default false,
  add column if not exists adx_len         int     not null default 14,
  add column if not exists adx_smooth      int     not null default 14,
  add column if not exists adx_min         numeric not null default 20,
  add column if not exists adx_di_confirm  boolean not null default true,
  add column if not exists use_atr_sl      boolean not null default false,
  add column if not exists atr_len         int     not null default 14,
  add column if not exists atr_sl_mult     numeric not null default 2,
  add column if not exists atr_tp_mult     numeric not null default 0;
