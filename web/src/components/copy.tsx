import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Icon } from '../icons.js';

const SHOWN_MS = 2000;

/**
 * The clipboard API only exists on HTTPS and localhost. This app is often opened over plain HTTP
 * inside a company network, so there is an older way to fall back on.
 */
export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const focused = document.activeElement;
		const area = document.createElement('textarea');
		area.value = text;
		area.className = 'visually-hidden';
		// Inside an open dialog the rest of the page cannot take the focus.
		(document.querySelector('dialog[open]') ?? document.body).append(area);
		area.select();
		const copied = document.execCommand('copy');
		area.remove();
		if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
		return copied;
	}
}

interface CopyButtonProps { readonly text: string | (() => Promise<string>); readonly label?: string; readonly className?: string }

export function CopyButton({ text, label = 'Copy', className = 'button small' }: CopyButtonProps): ReactElement {
	const [result, setResult] = useState<'copied' | 'failed' | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);

	const copy = async (): Promise<void> => {
		const isCopied = await Promise.resolve(typeof text === 'string' ? text : text()).then(copyText, () => false);
		setResult(isCopied ? 'copied' : 'failed');
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setResult(null), SHOWN_MS);
	};
	return (
		<button type="button" className={className} onClick={() => void copy()}>
			<Icon name={result === 'copied' ? 'check' : 'copy'} size={14} />
			<span aria-live="polite">{result === 'copied' ? 'Copied' : result === 'failed' ? 'Could not copy' : label}</span>
		</button>
	);
}

export function CodeToCopy({ code, label }: { readonly code: string; readonly label: string }): ReactElement {
	return (
		<div className="code">
			<pre tabIndex={0} aria-label={label}>{code}</pre>
			<CopyButton text={code} />
		</div>
	);
}
