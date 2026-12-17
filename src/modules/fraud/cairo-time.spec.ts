import { startOfCairoDay } from './cairo-time';

// D-2: the daily limit resets at midnight Africa/Cairo time.
describe('startOfCairoDay (D-2)', () => {
  it('returns Cairo midnight in winter (UTC+2)', () => {
    // 2026-01-15 10:00 UTC is 12:00 in Cairo; local midnight was 22:00 UTC the day before.
    expect(startOfCairoDay(new Date('2026-01-15T10:00:00.000Z')).toISOString()).toBe(
      '2026-01-14T22:00:00.000Z',
    );
  });

  it('returns Cairo midnight in summer (UTC+3, DST)', () => {
    // 2026-07-15 10:00 UTC is 13:00 in Cairo; local midnight was 21:00 UTC the day before.
    expect(startOfCairoDay(new Date('2026-07-15T10:00:00.000Z')).toISOString()).toBe(
      '2026-07-14T21:00:00.000Z',
    );
  });

  it('returns the current Cairo day when UTC is still on the previous date', () => {
    // 2026-03-01 23:30 UTC is 2026-03-02 01:30 in Cairo (UTC+2).
    expect(startOfCairoDay(new Date('2026-03-01T23:30:00.000Z')).toISOString()).toBe(
      '2026-03-01T22:00:00.000Z',
    );
  });
});
