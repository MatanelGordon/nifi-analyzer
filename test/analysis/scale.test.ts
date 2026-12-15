import { expect, it } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { rows } from '../support/database.js';

const resources = useResources();

it('a flow with 5,000 processors in 500 groups is analyzed completely', async () => {
	const nifi = await resources.nifi();
	for (let group = 0; group < 500; group++) {
		const child = nifi.flow.addGroup({ name: `G${group}` });
		for (let processor = 0; processor < 10; processor++) nifi.flow.addProcessor({ groupId: child.id, name: `P${group}-${processor}` });
	}

	const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
	expect(summary).toMatchObject({ groups: 501, processors: 5000, issues: 0 });
	expect(rows(filePath, 'SELECT COUNT(*) AS processors FROM processors_info')).toEqual([{ processors: 5000 }]);
}, 60_000);
