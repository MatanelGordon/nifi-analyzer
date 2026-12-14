import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Empty } from './feedback.js';

interface Props { readonly children: ReactNode }
interface State { readonly error: Error | null }

/** React only offers this as a class. Without it, one broken panel leaves an empty page. */
export class ErrorBoundary extends Component<Props, State> {
	override state: State = { error: null };
	static getDerivedStateFromError(error: Error): State { return { error }; }
	override componentDidCatch(error: Error, info: ErrorInfo): void { console.error(error, info.componentStack); }

	override render(): ReactNode {
		if (!this.state.error) return this.props.children;
		return (
			<Empty icon="invalid" title="This page ran into a problem">
				<p>{this.state.error.message}</p>
				<button type="button" className="button primary" onClick={() => location.reload()}>Reload the page</button>
			</Empty>
		);
	}
}
