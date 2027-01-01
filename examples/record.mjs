// Uploads the files of environment.json to the example service and asks the first question, once.
// Writes <ENV_DIR>/recording.json. Calls the models. Use it through `make -C examples record`.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { record } from '../tools/demo/record.mjs';

const { ENV_DIR, ENV_PORT, MAX_CALLS } = process.env;
if (!ENV_DIR || !ENV_PORT || !MAX_CALLS) throw new Error('Set ENV_DIR, ENV_PORT and MAX_CALLS.');
const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
await record({
  baseUrl: `http://127.0.0.1:${ENV_PORT}`, out: join(resolve(ENV_DIR), 'recording.json'), folder: join(resolve(ENV_DIR), 'upload'),
  files: read('./environment.json').upload, question: read('./questions.json')[0].question, maxCalls: Number(MAX_CALLS),
});
