import { existsSync } from 'node:fs';
import axe from 'axe-core';
import { chromium, type LaunchOptions, type Page } from 'playwright-core';
import type { Resources } from './cleanup.js';
import { LOGIN } from './client.js';

export interface OpenPage {
	readonly page: Page;
	/** Errors in the browser's console, apart from the expected “not signed in yet”. */
	readonly problems: readonly string[];
	/** Serious accessibility problems of what is on the screen now. */
	accessibilityProblems(): Promise<readonly string[]>;
}

/** The browser in CHROMIUM_PATH, the one of `npx playwright-core install chromium`, or else the installed Chrome. */
const browserToUse = (): LaunchOptions => {
	if (process.env.CHROMIUM_PATH) return { executablePath: process.env.CHROMIUM_PATH };
	return existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' };
};

export async function openPage(resources: Resources, url: string, colorScheme: 'light' | 'dark' = 'light'): Promise<OpenPage> {
	const browser = await chromium.launch(browserToUse());
	resources.defer(() => browser.close());
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme, reducedMotion: 'reduce' });
	const page = await context.newPage();
	const problems: string[] = [];
	page.on('console', message => {
		if (message.type() === 'error' && !message.text().includes('401')) problems.push(message.text());
	});
	page.on('pageerror', error => problems.push(error.message));
	page.on('request', request => {
		if (!request.url().startsWith(url) && !/^(data|blob):/.test(request.url())) problems.push(`Asked another server: ${request.url()}`);
	});
	await page.goto(url);
	return {
		page, problems,
		async accessibilityProblems() {
			await page.evaluate(axe.source);
			return page.evaluate(async () => {
				const { violations } = await (globalThis as unknown as { axe: typeof axe }).axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] } as object);
				return violations.flatMap(v => v.nodes.map(node => `${v.id}: ${node.target.join(' ')} ${node.any[0]?.message ?? v.help}`));
			});
		},
	};
}

export async function signIn(page: Page, nifiUrl: string): Promise<void> {
	await page.getByLabel(/address/i).fill(nifiUrl);
	await page.getByLabel('Username').fill(LOGIN.username);
	await page.getByLabel('Password').fill(LOGIN.password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await page.getByRole('navigation').first().waitFor();
}
