import { startRuntime } from '../runtime.js';

// Every entry point migrates on start; this command does only that.
const runtime = await startRuntime();
console.log('Database is up to date.');
await runtime.close();
