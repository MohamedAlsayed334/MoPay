const CAIRO_TIME_ZONE = 'Africa/Cairo';

interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function cairoParts(date: Date): DateParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CAIRO_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const valueOf = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  return {
    year: valueOf('year'),
    month: valueOf('month'),
    day: valueOf('day'),
    hour: valueOf('hour'),
    minute: valueOf('minute'),
    second: valueOf('second'),
  };
}

/** Cairo wall-clock time minus UTC, in milliseconds (positive east of UTC). */
function cairoOffsetMs(date: Date): number {
  const parts = cairoParts(date);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const truncated = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - truncated;
}

/**
 * D-2: the daily limit resets at midnight Africa/Cairo time. Returns the
 * UTC instant of the start of `now`'s Cairo day, accounting for DST.
 */
export function startOfCairoDay(now: Date): Date {
  const parts = cairoParts(now);
  const localMidnightAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
  let guess = localMidnightAsUtc - cairoOffsetMs(now);
  const midnightOffset = cairoOffsetMs(new Date(guess));
  guess = localMidnightAsUtc - midnightOffset;
  return new Date(guess);
}
