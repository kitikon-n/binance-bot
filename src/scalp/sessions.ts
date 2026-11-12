// ─── เวลาเปิด session (คำนวณจาก timezone จริง — รองรับ DST อัตโนมัติ) ─────
// ห้าม hardcode offset: US / UK เปลี่ยนเวลาไม่พร้อมกัน (ดู skill binance-1m-scalping หมวด 13.1)

export const MIN_MS = 60_000;
export const DAY_MS = 86_400_000;

export type SessionName = "ASIA" | "LONDON" | "NY";
export const SESSION_NAMES: SessionName[] = ["ASIA", "LONDON", "NY"];

// เวลาอ้างอิงที่เลือกได้ต่อ strategy (เช่นทองใช้ COMEX / หุ้นใช้ NYSE)
export type NyOpen = "09:30" | "08:30" | "08:20"; // NYSE / ข่าวเศรษฐกิจ US / COMEX gold
export type AsiaOpen = "tokyo" | "shanghai"; // 09:00 JST (= 00:00 UTC) / 09:00 CST (SGE, = 01:00 UTC)

export interface SessionAnchors {
  ny: NyOpen;
  asia: AsiaOpen;
}

const DEFAULT_ANCHORS: SessionAnchors = { ny: "09:30", asia: "tokyo" };

function sessionDef(name: SessionName, a: SessionAnchors): { tz: string; h: number; m: number } {
  if (name === "ASIA") return a.asia === "shanghai" ? { tz: "Asia/Shanghai", h: 9, m: 0 } : { tz: "Asia/Tokyo", h: 9, m: 0 };
  if (name === "LONDON") return { tz: "Europe/London", h: 8, m: 0 }; // LSE open
  const [h, m] = a.ny.split(":").map(Number);
  return { tz: "America/New_York", h, m };
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

// เวลาท้องถิ่น y-mo-d h:m ใน timezone tz → epoch ms (UTC)
export function zonedToUtc(tz: string, y: number, mo: number, d: number, h: number, m: number): number {
  let fmt = fmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    fmtCache.set(tz, fmt);
  }
  const guess = Date.UTC(y, mo - 1, d, h, m);
  const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, Number(x.value)]));
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess;
  return guess - offset;
}

export interface DaySessions {
  dayStart: number; // 00:00 UTC ของวันนั้น (= 07:00 เวลาไทย)
  opens: Record<SessionName, number>;
}

const dayCache = new Map<string, DaySessions>();

// เวลาเปิดทั้ง 3 session ของวัน UTC นั้น (ทุก session เปิดภายในวัน UTC เดียวกัน)
export function sessionsForDay(dayStart: number, anchors: SessionAnchors = DEFAULT_ANCHORS): DaySessions {
  const key = `${dayStart}:${anchors.ny}:${anchors.asia}`;
  const hit = dayCache.get(key);
  if (hit) return hit;
  const dt = new Date(dayStart);
  const [y, mo, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
  const opens = {} as Record<SessionName, number>;
  for (const name of SESSION_NAMES) {
    const { tz, h, m } = sessionDef(name, anchors);
    opens[name] = zonedToUtc(tz, y, mo, d, h, m);
  }
  const res = { dayStart, opens };
  if (dayCache.size > 1000) dayCache.clear();
  dayCache.set(key, res);
  return res;
}

// ─── วันหยุด NYSE (หุ้น US ปิด → NVDA perp สภาพคล่องต่ำ, ทอง COMEX ก็เบาบาง) ─────

const holidayCache = new Map<number, Set<string>>();
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

// วันที่ n (1-based) ของ weekday (0=อา.) ในเดือนนั้น, n = -1 = ตัวสุดท้าย
function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return lastDay - ((last - weekday + 7) % 7);
}

// วันอาทิตย์อีสเตอร์ (Gregorian, Meeus/Jones/Butcher)
function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return [month, ((h + l - 7 * m + 114) % 31) + 1];
}

// วันหยุดตายตัว: เสาร์ → ศุกร์ก่อนหน้า, อาทิตย์ → จันทร์ถัดไป
function observed(y: number, m: number, d: number): string {
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const t = Date.UTC(y, m - 1, d) + (dow === 6 ? -DAY_MS : dow === 0 ? DAY_MS : 0);
  const o = new Date(t);
  return ymd(o.getUTCFullYear(), o.getUTCMonth() + 1, o.getUTCDate());
}

export function nyseHolidays(y: number): Set<string> {
  const hit = holidayCache.get(y);
  if (hit) return hit;
  const [em, ed] = easter(y);
  const gf = new Date(Date.UTC(y, em - 1, ed) - 2 * DAY_MS);
  const set = new Set<string>([
    // New Year: ถ้าตรงเสาร์ NYSE ไม่ชดเชยวันศุกร์ (ข้ามปี)
    new Date(Date.UTC(y, 0, 1)).getUTCDay() === 6 ? "" : observed(y, 1, 1),
    ymd(y, 1, nthWeekday(y, 1, 1, 3)), // MLK Day
    ymd(y, 2, nthWeekday(y, 2, 1, 3)), // Washington's Birthday
    ymd(gf.getUTCFullYear(), gf.getUTCMonth() + 1, gf.getUTCDate()), // Good Friday
    ymd(y, 5, nthWeekday(y, 5, 1, -1)), // Memorial Day
    observed(y, 6, 19), // Juneteenth
    observed(y, 7, 4), // Independence Day
    ymd(y, 9, nthWeekday(y, 9, 1, 1)), // Labor Day
    ymd(y, 11, nthWeekday(y, 11, 4, 4)), // Thanksgiving
    observed(y, 12, 25), // Christmas
  ]);
  set.delete("");
  holidayCache.set(y, set);
  return set;
}

export function isNyseHoliday(ms: number): boolean {
  const d = new Date(ms);
  return nyseHolidays(d.getUTCFullYear()).has(ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()));
}

export function fmtBkk(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ห่างจากเวลาตัด funding ที่ใกล้ที่สุดกี่นาที (funding ทุก N ชม. นับจาก 00:00 UTC)
export function minutesToFunding(ms: number, everyHours: number): number {
  const period = everyHours * 60;
  const minOfDay = ((ms % DAY_MS) + DAY_MS) % DAY_MS / MIN_MS;
  const r = minOfDay % period;
  return Math.min(r, period - r);
}
