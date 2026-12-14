import { describe, expect, it } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { carryOut, preview } from '../support/changes.js';
import { clientFor, failureOf } from '../support/client.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function sample() {
	const nifi = await resources.nifi();
	const ids = addSampleFlow(nifi);
	const client = clientFor(nifi);
	return {
		nifi, ids, client,
		connect: async (step: object) => ({ change: await carryOut(client, { do: 'connect', ...step }), connection: [...nifi.flow.connections.values()].at(-1) }),
		look: (step: object) => preview(client, { do: 'connect', ...step }),
		refusal: async (step: object) => (await failureOf(preview(client, { do: 'connect', ...step }))).message,
	};
}

describe('connecting two processors', () => {
	it('uses the relationships asked for, in any letters', async () => {
		const { connect, ids } = await sample();
		const { change, connection } = await connect({ from: 'Slow enrich', to: 'Audit log', relationships: ['failure'] });
		expect(change.steps[0]).toMatchObject({ summary: 'Connect “Slow enrich” to “Audit log” for “Failure” in NiFi Flow / Deliver', state: 'done' });
		expect(connection).toMatchObject({ groupId: ids.deliverId, sourceId: ids.slowId, destinationId: ids.auditId, relationships: ['Failure'] });
		expect(change.steps[0]?.result).toBe(`Connected “Slow enrich” to “Audit log” (Failure), id ${connection?.id}`);
	});

	it('picks “success” on its own, or the only one there is, and otherwise asks', async () => {
		const { nifi, ids, look, refusal } = await sample();
		nifi.flow.addProcessor({ groupId: ids.deliverId, name: 'Odd', relationships: [{ name: 'only' }] });
		expect((await look({ from: 'Odd', to: 'Audit log' })).summaries).toEqual(['Connect “Odd” to “Audit log” for “only” in NiFi Flow / Deliver']);
		expect((await look({ from: 'Audit log', to: 'Odd' })).summaries[0]).toContain('for “success”');
		expect(await refusal({ from: 'Slow enrich', to: 'Odd' })).toBe('Say which relationships of “Slow enrich” to connect. It has: “Response”, “Failure” (auto-terminated).');
		expect(await refusal({ from: 'Slow enrich', to: 'Odd', relationships: ['nope'] })).toContain('has no relationship “nope”. It has: “Response”');
	});

	it('is refused for one without any relationship', async () => {
		const { nifi, ids, refusal } = await sample();
		nifi.flow.addProcessor({ groupId: ids.deliverId, name: 'Sink', relationships: [] });
		expect(await refusal({ from: 'Sink', to: 'Audit log' })).toBe('“Sink” has no relationships to connect.');
	});

	it('warns when they are connected already', async () => {
		const { look } = await sample();
		expect((await look({ from: 'Generate orders', to: 'Tag order' })).warnings).toEqual([expect.stringContaining('There already is a connection between them')]);
	});

	it('in different groups is refused, with the way that works', async () => {
		const { refusal } = await sample();
		expect(await refusal({ from: 'Tag order', to: 'Slow enrich' })).toMatch(/different process groups.*Connect them through ports/);
	});
});

describe('connecting process groups', () => {
	it('uses their only fitting ports', async () => {
		const { nifi, ids, connect } = await sample();
		const { change, connection } = await connect({ from: 'Ingest', to: 'Deliver' });
		expect(change.steps[0]).toMatchObject({ summary: 'Connect group “Ingest” (output port “orders”) to group “Deliver” (input port “in”) in NiFi Flow', warnings: ['There already is a connection between them (orders).'], state: 'done' });
		expect(connection).toMatchObject({ groupId: nifi.flow.rootId, sourceId: ids.ordersOutId, destinationId: ids.ordersInId });
	});

	it('asks which port is meant when there are several', async () => {
		const { nifi, ids, look, refusal } = await sample();
		nifi.flow.addPort({ groupId: ids.deliverId, name: 'urgent', kind: 'INPUT_PORT' });
		expect(await refusal({ from: 'Ingest', to: 'Deliver' })).toBe('Group “Deliver” has several input ports. Set to_port to one of: “in”, “urgent”.');
		expect((await look({ from: 'Ingest', to: 'Deliver', to_port: 'Urgent' })).summaries[0]).toContain('group “Deliver” (input port “urgent”)');
		expect(await refusal({ from: 'Ingest', to: 'Deliver', to_port: 'slow' })).toBe('Group “Deliver” has no input port called “slow”. It has: “in”, “urgent”.');
	});

	it('says how to add a missing port, and adds both when told to', async () => {
		const { nifi, ids, connect, refusal } = await sample();
		expect(await refusal({ from: 'Billing', to: 'Ingest' })).toBe('Group “Billing” has no output port. Set from_port to a name and create_missing_ports to true to add one.');

		const { change, connection } = await connect({ from: 'Billing', to: 'Ingest', from_port: 'invoices', to_port: 'invoices', create_missing_ports: true });
		expect(change.steps[0]).toMatchObject({ summary: 'Connect group “Billing” (new output port “invoices”) to group “Ingest” (new input port “invoices”) in NiFi Flow', state: 'done' });
		const [source, destination] = [nifi.flow.ports.get(connection?.sourceId ?? ''), nifi.flow.ports.get(connection?.destinationId ?? '')];
		expect(source).toMatchObject({ groupId: ids.billingId, kind: 'OUTPUT_PORT', name: 'invoices' });
		expect(destination).toMatchObject({ groupId: ids.ingestId, kind: 'INPUT_PORT', name: 'invoices' });
	});

	it('accepts the ports themselves, seen from the canvas around the groups', async () => {
		const { nifi, connect } = await sample();
		const { change, connection } = await connect({ from: 'Ingest / orders', to: 'Deliver / in' });
		expect(change.steps[0]).toMatchObject({ summary: 'Connect “orders” of group “Ingest” to “in” of group “Deliver” in NiFi Flow', state: 'done' });
		expect(connection?.groupId).toBe(nifi.flow.rootId);
	});

	it('links a group to a processor beside it', async () => {
		const { nifi, connect } = await sample();
		const { id } = nifi.flow.addProcessor({ name: 'Watch' });
		expect((await connect({ from: 'Ingest', to: 'Watch' })).connection).toMatchObject({ destinationId: id, groupId: nifi.flow.rootId });
	});

	it('is refused for the top level, which has no outside', async () => {
		const { refusal } = await sample();
		expect(await refusal({ from: 'root', to: 'Ingest', from_port: 'x', create_missing_ports: true })).toBe('The top level of NiFi has no outside to connect to.');
	});
});

describe('connecting other components', () => {
	it('works from the inside of a port and through a funnel', async () => {
		const { nifi, ids, connect } = await sample();
		const funnel = nifi.flow.addFunnel({ groupId: ids.deliverId });
		expect((await connect({ from: 'Deliver / in', to: funnel.id })).connection).toMatchObject({ sourceId: ids.ordersInId, destinationId: funnel.id, groupId: ids.deliverId });
		expect((await connect({ from: funnel.id, to: 'Audit log' })).connection).toMatchObject({ sourceId: funnel.id, destinationId: ids.auditId });
	});

	it('is not offered for controller services', async () => {
		const { refusal } = await sample();
		expect(await refusal({ from: 'Orders database', to: 'Audit log' })).toContain('There is no component called “Orders database”');
	});
});
