import type { SqlResult } from '../types.js';

/** Spreadsheets run a cell that starts with one of these as a formula. Flow names are not ours to trust. */
const FORMULA_START = /^[=+\-@\t\r]/;

export function toCsv({ columns, rows }: Pick<SqlResult, 'columns' | 'rows'>): string {
	return [columns, ...rows].map(row => row.map(cell).join(',')).join('\r\n');
}

function cell(value: string | number | null): string {
	if (value === null) return '';
	if (typeof value === 'number') return String(value);
	const text = FORMULA_START.test(value) ? `'${value}` : value;
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Some browsers start the download after `click` returns, and need the file until then. */
const KEEP_FILE_MS = 60_000;

export function downloadCsv(result: SqlResult, fileName: string): void {
	// Excel only reads UTF-8 correctly when the file starts with this mark.
	const url = URL.createObjectURL(new Blob(['﻿', toCsv(result)], { type: 'text/csv;charset=utf-8' }));
	const link = document.createElement('a');
	link.href = url;
	link.download = fileName;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), KEEP_FILE_MS);
}
