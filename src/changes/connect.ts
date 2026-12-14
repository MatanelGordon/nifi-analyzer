import type { NiFiClient } from '../nifi/client.js';
import type { GroupFlow, Port } from '../nifi/model.js';
import type { ConnectionEnd } from '../nifi/mutations.js';
import { getGroupFlow } from '../nifi/reads.js';
import { ChangeError, describe, type Found } from './resolve.js';
import type { StepOf } from './steps.js';

export interface End {
	readonly label: string;
	/** Null while the port still has to be created. */
	readonly end: ConnectionEnd | null;
	readonly newPort: { readonly groupId: string; readonly kind: Port['kind']; readonly name: string; readonly groupName: string } | null;
	/** The group whose canvas shows this end of the arrow. */
	readonly canvasId: string;
}

export interface ConnectionPlan {
	readonly source: End;
	readonly destination: End;
	readonly relationships: readonly string[];
	readonly warnings: readonly string[];
}

type Options = Pick<StepOf<'connect'>, 'relationships' | 'from_port' | 'to_port' | 'create_missing_ports'>;
export type Side = 'source' | 'destination';

/** Works out what NiFi needs for "draw an arrow from A to B", including ports of groups. */
export async function planConnection(client: NiFiClient, from: Found, to: Found, options: Options): Promise<ConnectionPlan> {
	const [source, destination] = await Promise.all([
		findEnd(client, from, 'source', options.from_port, options.create_missing_ports),
		findEnd(client, to, 'destination', options.to_port, options.create_missing_ports),
	]);
	if (source.canvasId !== destination.canvasId) {
		throw new ChangeError(
			`NiFi cannot draw an arrow straight from ${describe(from)} to ${describe(to)}, because they are in different process groups. `
			+ 'Connect them through ports: an output port in the first group, an input port in the second, and an arrow between the two groups.'
		);
	}
	const canvas = await getGroupFlow(client, source.canvasId);
	const relationships = from.kind === 'PROCESSOR' ? chooseRelationships(canvas, from, options.relationships) : [];
	const existing = canvas.connections.find(c => c.source.id === source.end?.id && c.destination.id === destination.end?.id);
	return {
		source, destination, relationships,
		warnings: existing ? [`There already is a connection between them (${existing.name || 'unnamed'}).`] : [],
	};
}

/** Only processors have relationships to choose from. */
export async function relationshipsOf(client: NiFiClient, from: Found, wanted: readonly string[] | undefined): Promise<readonly string[]> {
	if (from.kind !== 'PROCESSOR' || !from.groupId) return [];
	return chooseRelationships(await getGroupFlow(client, from.groupId), from, wanted);
}

/** Where an arrow starts or ends for a component that exists, such as the right port of a group. */
export async function findEnd(client: NiFiClient, component: Found, side: Side, portName: string | undefined, createMissing: boolean): Promise<End> {
	const { kind, id, name, groupId } = component;
	if (kind === 'CONTROLLER_SERVICE') throw new ChangeError(`“${name}” is a controller service. Those cannot be connected.`);
	if (kind === 'PROCESS_GROUP') return portOfGroup(client, component, side, portName, createMissing);
	if (!groupId) throw new ChangeError(`Could not tell which group “${name}” is in.`);

	const end: ConnectionEnd = { id, groupId, type: kind };
	const crossesBorder = (kind === 'OUTPUT_PORT' && side === 'source') || (kind === 'INPUT_PORT' && side === 'destination');
	if (!crossesBorder) return { label: `“${name}”`, end, newPort: null, canvasId: groupId };

	// Seen from outside, a port is part of its group's box on the parent canvas.
	const group = await getGroupFlow(client, groupId);
	return { label: `“${name}” of group “${group.name}”`, end, newPort: null, canvasId: parentOf(group) };
}

async function portOfGroup(client: NiFiClient, group: Found, side: Side, portName: string | undefined, createMissing: boolean): Promise<End> {
	const kind = side === 'source' ? 'OUTPUT_PORT' : 'INPUT_PORT';
	const word = side === 'source' ? 'output' : 'input';
	const option = side === 'source' ? 'from_port' : 'to_port';
	const flow = await getGroupFlow(client, group.id);
	const ports = flow.ports.filter(port => port.kind === kind);
	const canvasId = parentOf(flow);

	const port = portName
		? ports.find(candidate => candidate.name.toLowerCase() === portName.toLowerCase())
		: ports.length === 1 ? ports[0] : undefined;
	if (port) {
		return { label: `group “${group.name}” (${word} port “${port.name}”)`, end: { id: port.id, groupId: group.id, type: kind }, newPort: null, canvasId };
	}
	if (portName && createMissing) {
		return {
			label: `group “${group.name}” (new ${word} port “${portName}”)`, end: null, canvasId,
			newPort: { groupId: group.id, kind, name: portName, groupName: group.name },
		};
	}
	const names = ports.map(candidate => `“${candidate.name}”`).join(', ');
	throw new ChangeError(ports.length === 0
		? `Group “${group.name}” has no ${word} port. Set ${option} to a name and create_missing_ports to true to add one.`
		: portName
			? `Group “${group.name}” has no ${word} port called “${portName}”. It has: ${names}.`
			: `Group “${group.name}” has several ${word} ports. Set ${option} to one of: ${names}.`);
}

function parentOf(flow: GroupFlow): string {
	const parent = flow.path.at(-2);
	if (!parent) throw new ChangeError('The top level of NiFi has no outside to connect to.');
	return parent.id;
}

function chooseRelationships(canvas: GroupFlow, source: Found, wanted: readonly string[] | undefined): string[] {
	const processor = canvas.processors.find(candidate => candidate.id === source.id);
	const available = processor?.relationships ?? [];
	const list = available.map(r => `“${r.name}”${r.autoTerminated ? ' (auto-terminated)' : ''}`).join(', ');
	if (available.length === 0) throw new ChangeError(`“${source.name}” has no relationships to connect.`);

	if (wanted?.length) {
		return wanted.map(name => {
			const match = available.find(r => r.name.toLowerCase() === name.trim().toLowerCase());
			if (!match) throw new ChangeError(`“${source.name}” has no relationship “${name}”. It has: ${list}.`);
			return match.name;
		});
	}
	const only = available.length === 1 ? available[0] : available.find(r => r.name === 'success');
	if (!only) throw new ChangeError(`Say which relationships of “${source.name}” to connect. It has: ${list}.`);
	return [only.name];
}
