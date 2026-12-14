import './styles/common.js';
import './styles/canvas.css';
import './styles/pages.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ErrorBoundary } from './components/error-boundary.js';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no #root element.');
createRoot(root).render(
	<StrictMode>
		<ErrorBoundary><App /></ErrorBoundary>
	</StrictMode>
);
