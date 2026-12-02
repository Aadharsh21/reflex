// A stand-in for `claude -p` in tests: answers from the --json-schema it is given, logs each
// call, and never touches the network. REFLEX_FAKE_LOG: file to append calls to.
// REFLEX_FAKE_SOURCE: a file whose text is returned for a script repair ({source}) request.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const at = args.indexOf('--json-schema');
const schema = at >= 0 ? JSON.parse(args[at + 1]) : {};
let prompt = '';
process.stdin.on('data', (d) => {
  prompt += d;
});
process.stdin.on('end', () => {
  const props = schema.properties ?? {};
  let out = {};
  if ('source' in props) {
    // REFLEX_FAKE_SOURCES: several files separated by ';', one per call (counted from the log).
    let file = process.env.REFLEX_FAKE_SOURCE;
    if (process.env.REFLEX_FAKE_SOURCES) {
      const files = process.env.REFLEX_FAKE_SOURCES.split(';');
      let n = 0;
      try {
        n = readFileSync(process.env.REFLEX_FAKE_LOG, 'utf8').split('\n').filter(Boolean).length;
      } catch {}
      file = files[Math.min(n, files.length - 1)];
    }
    out = { source: readFileSync(file, 'utf8'), explanation: 'fake repair' };
  } else if ('text' in props) out = { text: process.env.REFLEX_FAKE_TEXT ?? 'fake text' };
  else if ('choice' in props) out = { choice: props.choice.enum[0] };
  else if ('answer' in props) out = { answer: true, reason: 'fake' };
  else if ('value' in props) out = { value: {} };
  if (process.env.REFLEX_FAKE_LOG)
    appendFileSync(
      process.env.REFLEX_FAKE_LOG,
      `${JSON.stringify({ internal: process.env.REFLEX_INTERNAL, model: args[args.indexOf('--model') + 1], keys: Object.keys(props), prompt: prompt.slice(0, 4000) })}\n`,
    );
  process.stdout.write(
    JSON.stringify({
      type: 'result',
      is_error: false,
      result: '',
      structured_output: out,
      total_cost_usd: 0.0012,
      usage: {
        input_tokens: 120,
        output_tokens: 15,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    }),
  );
});
