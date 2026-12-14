import path from 'node:path';
import { expect, it } from 'vitest';
import { useResources } from '../../test/support/cleanup.js';
import { rows, writeDatabase } from '../../test/support/database.js';
import { aFlow, aProcessor } from '../../test/support/models.js';
import { FIRST_QUERY } from '../src/query/first-query.js';

const resources = useResources();

it('the query the page opens with runs as it is', () => {
	const file = writeDatabase(path.join(resources.tempDir(), 'a.db'), store => store.saveGroup(aFlow({ processors: [aProcessor({ id: 'b' }), aProcessor({ id: 'a', status: 'Stopped' })] })));
	expect(rows(file, FIRST_QUERY)).toEqual([{ name: 'a', type: 'UpdateAttribute', run_status: 'Stopped' }, { name: 'b', type: 'UpdateAttribute', run_status: 'Running' }]);
});
