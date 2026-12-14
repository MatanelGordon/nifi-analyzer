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
	await page.getByRole('link', { name: 'Connect AI' }).click();
	await page.getByRole('button', { name: 'Create key' }).click();
	const token = (await page.locator('pre').filter({ hasText: /^nifi_/ }).first().textContent())?.trim() ?? '';

	const ai = await connectTo(resources, app.url, token);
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
	for (const name of ['Flow', 'Query', 'Changes', 'Connect AI']) {
		await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name }).click();
		await page.waitForTimeout(300);
		found[name] = await accessibilityProblems();
	}
	expect(Object.fromEntries(Object.entries(found).filter(([, list]) => list.length > 0))).toEqual({});
	expect(problems).toEqual([]);
});
