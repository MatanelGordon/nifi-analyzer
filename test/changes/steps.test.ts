import { describe, expect, it } from 'vitest';
import { stepSchema } from '../../src/changes/steps.js';

const accepts = (step: unknown): boolean => stepSchema.safeParse(step).success;

describe('a change step', () => {
	it('gets sensible defaults', () => {
		expect(stepSchema.parse({ do: 'create_group', name: ' Archive ' })).toEqual({ do: 'create_group', name: 'Archive', parent: 'root' });
		expect(stepSchema.parse({ do: 'connect', from: 'a', to: 'b' })).toMatchObject({ create_missing_ports: false });
	});

	it.each([
		['an unknown kind', { do: 'delete', component: 'a' }], ['an unknown action', { do: 'set_state', component: 'a', action: 'restart' }],
		['a missing name', { do: 'create_port', direction: 'input', group: 'g' }], ['an empty name', { do: 'create_group', name: '  ' }],
		['an endless name', { do: 'create_group', name: 'x'.repeat(201) }], ['a label that is no simple word', { do: 'create_group', name: 'a', as: 'my label' }],
	])('is refused with %s', (_, step) => {
		expect(accepts(step)).toBe(false);
	});

	// Otherwise a model could write text that looks like further lines of the question a person approves.
	it.each(['\n', '\r', ' ', ' ', '\u0007', '\u0085'])('is refused when a name contains a line break or control character (%j)', character => {
		expect(accepts({ do: 'create_group', name: `Archive${character}2. Nothing else` })).toBe(false);
		expect(accepts({ do: 'set_state', component: `a${character}b`, action: 'stop' })).toBe(false);
		expect(accepts({ do: 'connect', from: 'a', to: 'b', relationships: [`x${character}y`] })).toBe(false);
	});

	it('do not create anything under a name that looks different than it is', () => {
		expect(stepSchema.safeParse({ do: 'create_group', name: 'Archive\u202E' }).success).toBe(false);
		expect(stepSchema.safeParse({ do: 'create_group', name: 'ארכיון' }).success).toBe(true);
	});
});
