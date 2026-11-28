const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof LEVELS;

const configured = (process.env.QUACKUI_LOG_LEVEL ?? "info").toLowerCase();
const threshold = LEVELS[configured as LogLevel] ?? LEVELS.info;

/** One JSON line per event, like the API's logs. */
export function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    service: "renderer",
    msg,
    ...fields,
  });
  if (LEVELS[level] >= LEVELS.warn) console.error(line);
  else console.log(line);
}
