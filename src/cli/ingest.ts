import { statSync } from 'node:fs';
import { Command } from 'commander';
import { listFiles } from '../ingestion/loaders.js';
import { startRuntime } from '../runtime.js';

const program = new Command()
  .name('ingest')
  .description('Add documents (.md, .mdx, .txt, .pdf) to the knowledge base')
  .argument('[paths...]', 'files or directories', ['./sample-docs'])
  .parse();

const files = program.processedArgs[0].flatMap((p: string) =>
  statSync(p).isDirectory() ? listFiles(p) : [p],
) as string[];

const runtime = await startRuntime({ logLevel: 'warn' });
try {
  const results = await runtime.pipeline.ingestFiles(files, (r, i, total) => {
    const detail = r.error ?? (r.chunks > 0 ? `${r.chunks} chunks` : '');
    console.log(`[${i}/${total}] ${r.status.padEnd(9)} ${r.source} ${detail}`);
  });
  const { documents, chunks } = await runtime.store.getStats();
  console.log(`\nKnowledge base: ${documents} documents, ${chunks} chunks.`);
  if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
} finally {
  await runtime.close();
}
