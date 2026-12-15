import { seedFlow, TARGETS, waitUntilReady } from './seed.js';

const name = process.argv[2] as keyof typeof TARGETS;
const http = await waitUntilReady(TARGETS[name]);
console.log(name, JSON.stringify(await seedFlow(http)));
