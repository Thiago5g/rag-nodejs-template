import { mkdirSync, writeFileSync } from 'node:fs';

/** Print to the terminal and keep a copy under version control, so changes show up in diffs. */
export function saveReport(name: string, report: unknown): void {
  mkdirSync('evals/results', { recursive: true });
  const file = `evals/results/${name}.json`;
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nSaved to ${file}`);
}
