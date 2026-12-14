import { useId, useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { Icon } from '../icons.js';

interface DialogProps { readonly title: string; readonly onClose: () => void; readonly children: ReactNode; readonly footer?: ReactNode }

/** The browser's own dialog: it keeps the focus inside and closes with Escape. */
export function Dialog({ title, onClose, children, footer }: DialogProps): ReactElement {
	const ref = useRef<HTMLDialogElement>(null);
	const titleId = useId();
	// Closed while it is still on the page, or the browser cannot give the focus back to the button that opened it.
	useLayoutEffect(() => {
		const dialog = ref.current;
		dialog?.showModal();
		return () => dialog?.close();
	}, []);
	return (
		<dialog
			ref={ref} className="dialog" aria-labelledby={titleId}
			onCancel={event => {
				event.preventDefault();
				onClose();
			}}
		>
			<header className="dialog-head">
				<h2 id={titleId}>{title}</h2>
				<button type="button" className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
			</header>
			<div className="dialog-body">{children}</div>
			{footer && <footer className="dialog-foot">{footer}</footer>}
		</dialog>
	);
}
