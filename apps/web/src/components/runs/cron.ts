/** Friendly schedule frequencies that write a five-field cron, and read one back. */
export type Frequency =
  | { kind: "hourly"; minute: number }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; day: number; time: string }
  | { kind: "custom"; cron: string };

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const hm = (time: string) => {
  const [h = "0", m = "0"] = time.split(":");
  return { h: Number(h), m: Number(m) };
};
const pad = (n: number) => String(n).padStart(2, "0");

export function toCron(f: Frequency): string {
  switch (f.kind) {
    case "hourly":
      return `${f.minute} * * * *`;
    case "daily": {
      const { h, m } = hm(f.time);
      return `${m} ${h} * * *`;
    }
    case "weekdays": {
      const { h, m } = hm(f.time);
      return `${m} ${h} * * 1-5`;
    }
    case "weekly": {
      const { h, m } = hm(f.time);
      return `${m} ${h} * * ${f.day}`;
    }
    case "custom":
      return f.cron.trim();
  }
}

const NUM = /^\d{1,2}$/;

/** Reads a cron back into a frequency; anything else is custom. */
export function fromCron(cron: string): Frequency {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return { kind: "custom", cron };
  const [mi = "", ho = "", dom, mon, dow = ""] = parts;
  if (dom !== "*" || mon !== "*" || !NUM.test(mi) || Number(mi) > 59)
    return { kind: "custom", cron };
  if (ho === "*" && dow === "*") return { kind: "hourly", minute: Number(mi) };
  if (!NUM.test(ho) || Number(ho) > 23) return { kind: "custom", cron };
  const time = `${pad(Number(ho))}:${pad(Number(mi))}`;
  if (dow === "*") return { kind: "daily", time };
  if (dow === "1-5") return { kind: "weekdays", time };
  if (/^[0-6]$/.test(dow)) return { kind: "weekly", day: Number(dow), time };
  return { kind: "custom", cron };
}

/** Says when a schedule runs, in words where it can. */
export function describeCron(cron: string): string {
  const f = fromCron(cron);
  switch (f.kind) {
    case "hourly":
      return f.minute === 0 ? "Every hour, on the hour" : `Every hour at :${pad(f.minute)}`;
    case "daily":
      return `Every day at ${f.time}`;
    case "weekdays":
      return `Weekdays at ${f.time}`;
    case "weekly":
      return `${DAYS[f.day]}s at ${f.time}`;
    case "custom":
      return `Cron ${cron}`;
  }
}

/** Every IANA zone the browser knows, with the browser's own first. */
export function timeZones(): { current: string; all: string[] } {
  const current = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  const all = intl.supportedValuesOf?.("timeZone") ?? [];
  const list = ["UTC", ...all.filter((z) => z !== "UTC")];
  if (!list.includes(current)) list.unshift(current);
  return { current, all: list };
}
