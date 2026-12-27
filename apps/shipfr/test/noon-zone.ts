// A time zone where it is about noon as the test file loads, for a test whose service or browser turns the real clock
// into a day (today, yesterday, a cycle's days left): run in it, no test meets a midnight or a change of summer time,
// at any hour and in any zone of the machine (SHIP-648).

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The hours `ZONE` is ahead of UTC: fixed, so every day in it has 24 hours. */
const OFFSET = 12 - new Date().getUTCHours();

/** The zone's name, for a browser's `timezoneId`. The `Etc` zones' signs are reversed: `Etc/GMT-3` is ahead of UTC. */
export const ZONE = OFFSET >= 0 ? `Etc/GMT-${OFFSET}` : `Etc/GMT+${-OFFSET}`;

/** The zone for a process a test starts, such as the service. */
export const IN_ZONE = { TZ: ZONE };

/** The date `days` from today in `ZONE`, as `YYYY-MM-DD`. */
export function localDate(days: number): string {
	return new Date(Date.now() + OFFSET * HOUR_MS + days * DAY_MS).toISOString().slice(0, 10);
}

/** Noon in `ZONE` on the day `days` from today, in milliseconds. */
export function noon(days: number): number {
	return Date.parse(`${localDate(days)}T12:00:00Z`) - OFFSET * HOUR_MS;
}
