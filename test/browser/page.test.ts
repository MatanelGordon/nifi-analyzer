import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import { startApp } from '../support/app.js';
import { openPage, signIn } from '../support/browser.js';
import { useResources } from '../support/cleanup.js';
import { LOGIN } from '../support/client.js';
import { connectTo } from '../support/mcp.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function setUp(colorScheme: 'light' | 'dark' = 'light') {
	const nifi = await resources.nifi({ login: LOGIN });
	const ids = addSampleFlow(nifi);
	const app = await startApp(resources);
	return { nifi, ids, app, ...await openPage(resources, app.url, colorScheme) };
}

/** An AI client with the key that this page creates. */
async function connectAi(page: Page, url: string) {
	await page.getByRole('link', { name: 'Connect AI' }).click();
	await page.getByRole('button', { name: 'Create key' }).click();
	const token = (await page.locator('pre').filter({ hasText: /^nifi_/ }).first().textContent())?.trim() ?? '';
	return connectTo(resources, url, token);
}

const goTo = (page: Page, name: string): Promise<void> => page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name }).click();

/** Where on the screen a button of one change is. */
async function placeOfButton(page: Page, change: RegExp, name: string): Promise<{ readonly x: number; readonly y: number }> {
	const box = await page.getByRole('article').filter({ has: page.getByRole('heading', { name: change }) }).getByRole('button', { name }).boundingBox();
	if (!box) throw new Error(`There is no button ${name} for ${change}.`);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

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

it('a person approves what an AI client asks for, and only then NiFi changes', async () => {
	const { nifi, ids, app, page, problems } = await setUp();
	await signIn(page, nifi.url);
	const ai = await connectAi(page, app.url);
	const answer = ai.call('nifi_set_state', { component: 'Slow enrich', action: 'stop', reason: 'It blocks the flow.' });
	await page.getByRole('link', { name: 'Review' }).click();
	await page.getByRole('heading', { name: /Stop processor “Slow enrich”/ }).waitFor();
	expect(nifi.flow.processors.get(ids.slowId)?.state).toBe('RUNNING');

	await page.getByRole('button', { name: 'Approve' }).click();
	expect((await answer).text).toContain('Approved and done.');
	expect(nifi.flow.processors.get(ids.slowId)?.state).toBe('STOPPED');
	await page.getByText('Done', { exact: true }).waitFor();
	expect(problems).toEqual([]);
});

it('the buttons of a change stay where they are, whatever happens to other changes', async () => {
	const { nifi, app, page, problems } = await setUp();
	await signIn(page, nifi.url);
	const ai = await connectAi(page, app.url);
	await goTo(page, 'Changes');

	const first = ai.call('nifi_set_state', { component: 'Slow enrich', action: 'stop', reason: 'First' });
	await page.getByRole('heading', { name: /Slow enrich/ }).waitFor();
	const [approveFirst, rejectFirst] = [await placeOfButton(page, /Slow enrich/, 'Approve'), await placeOfButton(page, /Slow enrich/, 'Reject')];

	const second = ai.call('nifi_set_state', { component: 'Audit log', action: 'stop', reason: 'Second' });
	await page.getByRole('heading', { name: /Audit log/ }).waitFor();
	expect(await placeOfButton(page, /Slow enrich/, 'Approve')).toEqual(approveFirst);

	// The second click of a double click must not reach the next change.
	const approveSecond = await placeOfButton(page, /Audit log/, 'Approve');
	await page.mouse.dblclick(rejectFirst.x, rejectFirst.y);
	expect((await first).text).toContain('rejected');
	await page.getByText('Rejected. NiFi was not changed.').waitFor();
	await page.mouse.dblclick(rejectFirst.x, rejectFirst.y);
	expect(await placeOfButton(page, /Audit log/, 'Approve')).toEqual(approveSecond);
	expect(nifi.changes).toEqual([]);

	await page.mouse.click(approveSecond.x, approveSecond.y);
	expect((await second).text).toContain('Approved and done.');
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

it('a tab that still shows one NiFi cannot approve a change on another one', async () => {
	const { nifi: dev, app, page: devTab } = await setUp();
	const prod = await resources.nifi({ login: LOGIN });
	addSampleFlow(prod);
	await signIn(devTab, dev.url);
	await goTo(devTab, 'Changes');
	const prodTab = await signInElsewhere(devTab, app.url, prod.url);
	const ai = await connectAi(prodTab, app.url);
	const answer = ai.call('nifi_set_state', { component: 'Slow enrich', action: 'stop' });
	await prodTab.getByRole('link', { name: 'Review' }).waitFor();

	await devTab.getByText('signed in again in another tab').waitFor();
	expect(await devTab.getByRole('button', { name: 'Approve' }).count()).toBe(0);
	await prodTab.getByRole('link', { name: 'Review' }).click();
	await prodTab.getByRole('button', { name: 'Reject' }).click();
	expect((await answer).text).toContain('rejected');
	expect([...dev.changes, ...prod.changes]).toEqual([]);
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

it.each(['light', 'dark'] as const)('the pages for AI clients can be used with assistive technology in the %s theme', async theme => {
	const { nifi, app, page, accessibilityProblems, problems } = await setUp(theme);
	await signIn(page, nifi.url);
	const ai = await connectAi(page, app.url);
	const connect = await accessibilityProblems();
	const answer = ai.call('nifi_set_state', { component: 'Slow enrich', action: 'stop', reason: 'It blocks the flow.' });
	await page.getByRole('link', { name: 'Review' }).click();
	await page.getByRole('button', { name: 'Reject' }).waitFor();
	const waiting = await accessibilityProblems();
	await page.getByRole('button', { name: 'Reject' }).click();
	await answer;
	await page.getByText('Rejected. NiFi was not changed.').waitFor();
	expect({ connect, waiting, decided: await accessibilityProblems() }).toEqual({ connect: [], waiting: [], decided: [] });
	expect(problems).toEqual([]);
});
