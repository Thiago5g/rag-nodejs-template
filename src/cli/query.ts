import { Command, InvalidArgumentError, Option } from 'commander';
import { startRuntime } from '../runtime.js';

const positiveInteger = (value: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError('Must be a positive integer.');
  return n;
};

const program = new Command()
  .name('query')
  .description('Ask the knowledge base a question')
  .argument('<question>')
  .option('-k, --top-k <n>', 'passages to retrieve', positiveInteger)
  .addOption(new Option('-m, --mode <mode>', 'search mode').choices(['hybrid', 'vector', 'text']))
  .option('--sources', 'show every retrieved passage and its rank in each search')
  .parse();

const { sources, ...options } = program.opts();
const runtime = await startRuntime({ logLevel: 'warn' });
try {
  const result = await runtime.rag.ask(program.args[0], options);
  console.log(`\n${result.answer}\n`);

  for (const { number, source } of result.citations) console.log(`[${number}] ${source}`);

  if (sources) {
    console.log('\nRetrieved:');
    for (const [i, r] of result.retrieved.entries()) {
      console.log(
        `  ${i + 1}. ${r.source} (vector #${r.vectorRank ?? '-'}, text #${r.textRank ?? '-'})`,
      );
      console.log(`     ${r.content.slice(0, 100).replaceAll('\n', ' ')}...`);
    }
  }

  const { model, inputTokens, outputTokens, estimatedCostUsd, latencyMs } = result.usage;
  const cost = estimatedCostUsd === null ? 'unknown' : `$${estimatedCostUsd.toFixed(6)}`;
  console.log(
    `\n${model ?? 'no model call'} | ${inputTokens} in + ${outputTokens} out tokens | cost ${cost} | ` +
      `${latencyMs.total} ms (search ${latencyMs.embedding + latencyMs.search}, generation ${latencyMs.generation})`,
  );
} finally {
  await runtime.close();
}
