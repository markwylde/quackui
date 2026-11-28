/** Generator version 1 pins this range; nothing reads the system clock. */
export const START_DATE = "2023-01-01";
export const END_DATE = "2025-12-31";

export type Day = {
  index: number;
  key: number; // yyyymmdd
  year: number;
  month: number; // 1-12
  dayOfMonth: number;
  isoDow: number; // 1=Mon..7=Sun
  epochSeconds: number;
};

export function buildDays(start = START_DATE, end = END_DATE): Day[] {
  const days: Day[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`).getTime();
  let index = 0;
  while (d.getTime() <= last) {
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const dayOfMonth = d.getUTCDate();
    const dow = d.getUTCDay();
    days.push({
      index: index++,
      key: year * 10000 + month * 100 + dayOfMonth,
      year,
      month,
      dayOfMonth,
      isoDow: dow === 0 ? 7 : dow,
      epochSeconds: d.getTime() / 1000,
    });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

/** Month multipliers: a strong December peak, softer January/February. */
export const SEASONALITY = [0.82, 0.78, 0.9, 0.95, 1.0, 1.0, 0.95, 1.0, 0.95, 1.05, 1.25, 1.7];
/** ISO weekday multipliers (Mon..Sun): weekend peak. */
export const WEEKDAY = [0.85, 0.85, 0.88, 0.92, 1.1, 1.35, 1.15];

export function demandFactor(day: Day): number {
  return (SEASONALITY[day.month - 1] as number) * (WEEKDAY[day.isoDow - 1] as number);
}
