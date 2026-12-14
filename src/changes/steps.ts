import { z } from 'zod';
import { hasInvisible } from './resolve.js';

/** One line only, so that text from a model cannot imitate further lines of an approval. */
const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\u2028\u2029]*$/u, 'must be a single line');
const reference = oneLine(300);
/** What is created must look in NiFi like it did in the approval. */
const name = oneLine(200).refine(text => !hasInvisible(text), 'must not contain invisible characters');
const alias = z.string().regex(/^[a-z][a-z0-9_]{0,30}$/i).optional()
	.describe('A short label for what this step creates. Later steps in the same plan refer to it as $label.');

export const componentReference = reference
	.describe('Name, id, or path such as "Deliver / Slow enrich". "root" is the top level.');

export const setStateFields = {
	component: componentReference.describe('Processor, port, process group or controller service: name, id, or path such as "Deliver / Slow enrich".'),
	action: z.enum(['start', 'stop', 'enable', 'disable']).describe('On a process group this applies to everything inside it. Controller services only know enable and disable.'),
};
export const createGroupFields = {
	name: name.describe('Name of the new process group.'),
	parent: componentReference.default('root').describe('Group to create it in.'),
};
export const importFlowFields = {
	flow: reference.describe('Name or id of the versioned flow. Use nifi_browse_buckets to see what there is.'),
	bucket: reference.optional().describe('Name or id of the bucket. Needed only when several buckets have a flow with this name.'),
	registry: reference.optional().describe('Name or id of the registry client. Needed only when there are several.'),
	version: z.union([z.number(), z.string()]).optional().describe('The latest version when left out.'),
	parent: componentReference.default('root').describe('Group to place it in.'),
	name: name.optional().describe('Name for the new group. The name of the flow when left out.'),
};
export const createPortFields = {
	direction: z.enum(['input', 'output']),
	name: name.describe('Name of the new port.'),
	group: componentReference.describe('Group the port belongs to.'),
};
export const connectFields = {
	from: componentReference.describe('Where the arrow starts: processor, process group, port or funnel.'),
	to: componentReference.describe('Where the arrow ends: processor, process group, port or funnel.'),
	relationships: z.array(oneLine(200)).max(50).optional().describe('Relationships of the source processor to send along, such as ["success"]. Ignored for other sources.'),
	from_port: name.optional().describe('Output port to use when "from" is a process group with several.'),
	to_port: name.optional().describe('Input port to use when "to" is a process group with several.'),
	create_missing_ports: z.boolean().default(false).describe('Create the port named in from_port or to_port if the process group does not have it.'),
};

export const stepSchema = z.discriminatedUnion('do', [
	z.object({ do: z.literal('set_state'), ...setStateFields }),
	z.object({ do: z.literal('create_group'), as: alias, ...createGroupFields }),
	z.object({ do: z.literal('import_flow'), as: alias, ...importFlowFields }),
	z.object({ do: z.literal('create_port'), as: alias, ...createPortFields }),
	z.object({ do: z.literal('connect'), ...connectFields }),
]);

export type Step = z.infer<typeof stepSchema>;
export type StepOf<K extends Step['do']> = Extract<Step, { do: K }>;

export const MAX_STEPS = 30;
