/** Converts milliseconds to `MM:SS`, or `HH:MM:SS` from one hour up. */
export function msToTime(duration: number): string {
	const total = Math.floor(duration / 1_000);
	const pad = (value: number) => String(value).padStart(2, '0');
	const hours = Math.floor(total / 3_600);
	const rest = `${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
	return hours > 0 ? `${pad(hours)}:${rest}` : rest;
}

/** Converts `MM:SS` or `HH:MM:SS` to milliseconds. */
export function timeToMs(duration: string): number {
	return duration.split(':').reduce((total, part) => total * 60 + (Number.parseInt(part, 10) || 0), 0) * 1_000;
}
