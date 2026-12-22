// Days as people here mean them. The server runs on UTC, so "today" has to be
// worked out for the UK, or it changes an hour late all summer.
export const HOME_ZONE = "Europe/London";

// The day a moment falls on, YYYY-MM-DD. zone undefined: the browser's own.
export const dayOf = (at: Date, zone?: string) => at.toLocaleDateString("en-CA", { timeZone: zone });

// A day some days on from another, both YYYY-MM-DD.
export const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// The moment a UK day starts: midnight, which is 23:00 UTC the day before in summer.
export function homeMidnight(day: string): Date {
  const utc = new Date(`${day}T00:00:00Z`);
  const summer = new Date(utc.getTime() - 3_600_000);
  return dayOf(summer, HOME_ZONE) === day ? summer : utc;
}
