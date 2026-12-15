const EVENT_TIME = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/;

/**
 * Parses NiFi's `MM/dd/yyyy HH:mm:ss.SSS z`.
 *
 * The zone is an abbreviation such as IST or CET, which is ambiguous and which
 * JavaScript cannot parse. NiFi sends the server's UTC offset with the results, so
 * the abbreviation is ignored.
 */
export function parseEventTime(value: string | undefined, utcOffsetMs: number): number | null {
	const match = value ? EVENT_TIME.exec(value) : null;
	if (!match) return null;
	const [, month, day, year, hour, minute, second, fraction = '0'] = match;
	const asUtc = Date.UTC(
		Number(year), Number(month) - 1, Number(day),
		Number(hour), Number(minute), Number(second), Number(fraction.padEnd(3, '0'))
	);
	return asUtc - utcOffsetMs;
}

/** Formats an instant the way NiFi expects it in a request. Always GMT, so never ambiguous. */
export function formatRequestTime(epochMs: number): string {
	const iso = new Date(epochMs).toISOString();
	const [date = '', time = ''] = iso.split('T');
	const [year, month, day] = date.split('-');
	return `${month}/${day}/${year} ${time.slice(0, 8)} GMT`;
}
