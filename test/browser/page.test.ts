import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import { startApp } from '../support/app.js';
import { openPage, signIn } from '../support/browser.js';
import { useResources } from '../support/cleanup.js';
import { LOGIN } from '../support/client.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function setUp(colorScheme: 'light' | 'dark' = 'light') {
	const nifi = await resources.nifi({ login: LOGIN });
	const ids = addSampleFlow(nifi);
	const app = await startApp(resources);
	return { nifi, ids, app, ...await openPage(resources, app.url, colorScheme) };
}

const goTo = (page: Page, name: string): Promise<void> => page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name }).click();

it('a person signs in, analyzes the flow and lands on the component that slows it down', async () => {
	const { nifi, page, problems } = await setUp();
	await signIn(page, `${nifi.url}/nifi/`);
	await page.getByRole('button', { name: 'Analyze this group' }).click();

	const finding = page.getByRole('link', { name: 'Show on canvas: Slow enrich' }).first();
	await finding.waitFor();
	await finding.click();
	await page.waitForURL(/\/flow\/.+select=/);
	// The full queue in front of it, with the advice of the finding.
	const details = page.getByRole('complementary', { name: /^Details of/ });
	await details.getByText('“Slow enrich” cannot keep up and blocks the flow').waitFor();
	expect(problems).toEqual([]);
});

/**
 * The same browser, so the same cookies, is signed in to another NiFi in a second tab. The first tab
 * hears nothing of it: it asks nothing until then.
 */
async function signInElsewhere(staleTab: Page, appUrl: string, nifiUrl: string): Promise<Page> {
	const tab = await staleTab.context().newPage();
	await tab.goto(appUrl);
	await tab.getByRole('button', { name: 'Sign out' }).click();
	const signedIn = Promise.withResolvers<void>();
	await staleTab.route('**/api/**', route => signedIn.promise.then(() => route.continue()));
	await signIn(tab, nifiUrl);
	signedIn.resolve();
	return tab;
}

it('a tab that still shows one NiFi says so when the browser is signed in to another one', async () => {
	const { nifi: dev, app, page: devTab } = await setUp();
	const prod = await resources.nifi({ login: LOGIN });
	await signIn(devTab, dev.url);
	const prodTab = await signInElsewhere(devTab, app.url, prod.url);

	await devTab.getByText('signed in again in another tab').waitFor();
	// The new sign-in is not affected, and opening the app again leads there.
	await devTab.goto(app.url);
	for (const tab of [devTab, prodTab]) await tab.getByText(new URL(prod.url).host).first().waitFor();
});

it.each(['light', 'dark'] as const)('every page can be used with assistive technology in the %s theme', async theme => {
	const { nifi, page, accessibilityProblems, problems } = await setUp(theme);
	const found: Record<string, readonly string[]> = { 'sign in': await accessibilityProblems() };
	await signIn(page, nifi.url);
	await page.getByRole('link', { name: 'Analyses' }).click();
	await page.getByRole('button', { name: 'New analysis' }).first().click();
	await page.getByRole('dialog').waitFor();
	found['start dialog'] = await accessibilityProblems();
	await page.getByRole('button', { name: 'Start analysis' }).click();
	await page.getByRole('tab', { name: /Findings/ }).waitFor();
	found.report = await accessibilityProblems();
	for (const name of ['Flow', 'Query']) {
		await goTo(page, name);
		await page.waitForTimeout(300);
		found[name] = await accessibilityProblems();
	}
	expect(Object.fromEntries(Object.entries(found).filter(([, list]) => list.length > 0))).toEqual({});
	expect(problems).toEqual([]);
});

