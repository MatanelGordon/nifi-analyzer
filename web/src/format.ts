const whole = new Intl.NumberFormat('en');
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const COMPACT_FROM = 100_000;
const BYTE_UNITS = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

export function count(value: number): string {
	return Math.abs(value) >= COMPACT_FROM ? compact.format(value) : whole.format(Math.round(value));
}

export function plural(value: number, one: string, many = `${one}s`): string {
	return `${count(value)} ${value === 1 ? one : many}`;
}

/** The way NiFi writes sizes: 0 bytes, 12.5 KB, 3.1 GB. */
export function bytes(value: number): string {
	if (value < 1024) return `${Math.round(value)} bytes`;
	const power = Math.min(Math.floor(Math.log(value) / Math.log(1024)), BYTE_UNITS.length - 1);
	const scaled = value / 1024 ** power;
	return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1)} ${BYTE_UNITS[power]}`;
}

export function duration(ms: number): string {
	if (ms < 1) return ms === 0 ? '0 ms' : '< 1 ms';
	if (ms < 1000) return `${ms < 10 ? trim(ms) : Math.round(ms)} ms`;
	const seconds = ms / 1000;
	if (seconds < 60) return `${trim(seconds)} s`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min`;
	const hours = minutes / 60;
	return hours < 48 ? `${trim(hours)} h` : `${Math.round(hours / 24)} days`;
}

export function percent(share: number): string {
	if (share > 0 && share < 0.01) return '< 1%';
	return `${Math.round(share * 100)}%`;
}

const timeOfDay = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const timeWithSeconds = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dayAndTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const clock = (at: number): string => timeOfDay.format(at);
export const clockWithSeconds = (at: number): string => timeWithSeconds.format(at);

/** Ends a message from elsewhere with a full stop, so that another sentence can follow. */
export const asSentence = (message: string): string => (/[.!?]$/.test(message.trim()) ? message.trim() : `${message.trim()}.`);

export function dateTime(at: number, now = Date.now()): string {
	const isToday = new Date(at).toDateString() === new Date(now).toDateString();
	return isToday ? `Today ${clock(at)}` : dayAndTime.format(at);
}

/** How to write the times of one period: with the day when it runs over midnight. */
export function timesBetween(from: number, to: number): (at: number) => string {
	return new Date(from).toDateString() === new Date(to).toDateString() ? clock : at => dayAndTime.format(at);
}

export function ago(at: number, now = Date.now()): string {
	const seconds = Math.max(0, Math.round((now - at) / 1000));
	return seconds < 10 ? 'just now' : `${duration(seconds * 1000)} ago`;
}

/** 4.25 → "4.3", 4.0 → "4". */
function trim(value: number): string {
	return String(Number(value.toFixed(1)));
}
