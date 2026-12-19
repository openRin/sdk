interface ParsedCronField {
  readonly wildcard: boolean;
  readonly values: ReadonlySet<number>;
}

interface ParsedCron {
  readonly expression: string;
  readonly minute: ParsedCronField;
  readonly hour: ParsedCronField;
  readonly dayOfMonth: ParsedCronField;
  readonly month: ParsedCronField;
  readonly dayOfWeek: ParsedCronField;
}

function parseStrictNonNegativeInt(raw: string): number {
  if (!/^\d+$/.test(raw)) return Number.NaN;
  return Number(raw);
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  normalizeSeven?: boolean,
): ParsedCronField {
  const trimmed = raw.trim();
  if (trimmed === "*") {
    const all = new Set<number>();
    for (let i = min; i <= max; i++) all.add(i);
    return { wildcard: true, values: all };
  }

  const values = new Set<number>();
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) throw new Error(`Empty cron segment in "${raw}"`);

    const [rangePart, stepPart, ...extra] = token.split("/");
    if (extra.length > 0) throw new Error(`Invalid cron step syntax: "${token}"`);

    const step = stepPart !== undefined ? parseStrictNonNegativeInt(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${stepPart}" in "${token}"`);
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart!.includes("-")) {
      const [loStr, hiStr, ...rest] = rangePart!.split("-");
      if (rest.length > 0) throw new Error(`Invalid cron range: "${token}"`);
      start = parseStrictNonNegativeInt(loStr!);
      end = parseStrictNonNegativeInt(hiStr!);
    } else {
      start = parseStrictNonNegativeInt(rangePart!);
      end = stepPart !== undefined ? max : start;
    }

    const maxAllowed = normalizeSeven ? 7 : max;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > maxAllowed ||
      start > end
    ) {
      throw new Error(`Cron value out of range (${min}-${maxAllowed}): "${token}"`);
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalizeSeven && v === 7 ? 0 : v);
    }
  }

  return { wildcard: false, values };
}

export function parseCronExpression(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields, got ${fields.length}: "${expression}"`);
  }
  return {
    expression: expression.trim(),
    minute: parseCronField(fields[0]!, 0, 59),
    hour: parseCronField(fields[1]!, 0, 23),
    dayOfMonth: parseCronField(fields[2]!, 1, 31),
    month: parseCronField(fields[3]!, 1, 12),
    dayOfWeek: parseCronField(fields[4]!, 0, 6, true),
  };
}

export function matchesCronExpression(expression: string, date: Date): boolean {
  const parsed = parseCronExpression(expression);
  return matchesParsedCron(parsed, date);
}

function matchesParsedCron(parsed: ParsedCron, date: Date): boolean {
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const dayOfMonth = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const dayOfWeek = date.getUTCDay();

  if (!parsed.minute.values.has(minute)) return false;
  if (!parsed.hour.values.has(hour)) return false;
  if (!parsed.month.values.has(month)) return false;

  const domMatch = parsed.dayOfMonth.values.has(dayOfMonth);
  const dowMatch = parsed.dayOfWeek.values.has(dayOfWeek);
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

export interface CronTickEvent {
  readonly cron: string;
  readonly scheduledTime: number;
}

export interface CronSchedulerHandle {
  stop(): void;
}

export function startCronScheduler(
  crons: readonly string[],
  onTick: (event: CronTickEvent) => void | Promise<void>,
  options: { intervalMs?: number; now?: () => number } = {},
): CronSchedulerHandle {
  const parsedList: ParsedCron[] = [];
  for (const raw of crons) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      parsedList.push(parseCronExpression(trimmed));
    } catch (err) {
      console.warn(`[openrin cron] Skipping invalid expression "${raw}":`, err);
    }
  }

  if (parsedList.length === 0) {
    return { stop() {} };
  }

  const intervalMs = Math.max(10, options.intervalMs ?? 15_000);
  const nowFn = options.now ?? (() => Date.now());
  const inFlight = new Set<string>();
  let lastMinuteKey = -1;
  let stopped = false;

  const check = () => {
    if (stopped) return;
    const ts = nowFn();
    const minuteKey = Math.floor(ts / 60_000);
    if (minuteKey === lastMinuteKey) return;
    lastMinuteKey = minuteKey;

    const date = new Date(minuteKey * 60_000);
    for (const parsed of parsedList) {
      if (!matchesParsedCron(parsed, date)) continue;
      if (inFlight.has(parsed.expression)) continue;
      inFlight.add(parsed.expression);
      void Promise.resolve()
        .then(() => onTick({ cron: parsed.expression, scheduledTime: date.getTime() }))
        .catch((err) => {
          console.error(`[openrin cron] Error running "${parsed.expression}":`, err);
        })
        .finally(() => {
          inFlight.delete(parsed.expression);
        });
    }
  };

  const timer = setInterval(check, intervalMs);
  timer.unref?.();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
