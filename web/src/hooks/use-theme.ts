import { useLayoutEffect, useSyncExternalStore } from 'react';
import { useStored } from './use-stored.js';

type Choice = 'system' | 'light' | 'dark';
const isChoice = (value: unknown): value is Choice => value === 'system' || value === 'light' || value === 'dark';
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

export function useTheme(): { readonly theme: 'light' | 'dark'; readonly toggle: () => void } {
	const [choice, setChoice] = useStored<Choice>('theme', 'system', isChoice);
	const isSystemDark = useSyncExternalStore(listener => {
		systemDark.addEventListener('change', listener);
		return () => systemDark.removeEventListener('change', listener);
	}, () => systemDark.matches);
	const theme = choice === 'system' ? (isSystemDark ? 'dark' : 'light') : choice;

	// Before the first paint, so a dark page never flashes light.
	useLayoutEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	return { theme, toggle: () => setChoice(theme === 'dark' ? 'light' : 'dark') };
}
