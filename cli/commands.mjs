// pf commands. Each returns { code, data, text }: data for --json, text for humans.
// Every side effect comes through deps so tests can stub it.
import {
  DEFAULT_BASE,
  EXIT,
  TOKEN_DAYS,
  containsEmail,
  describeKeys,
  envNamesFromVercel,
  flagAnswer,
  groupSlotsByDay,
  parseSince,
  parseUiStream,
  pickEnv,
  randomIp,
  redact,
  slotsFromOutputs,
  tokenAge,
} from './lib.mjs';
import questions from './eval-questions.json' with { type: 'json' };

export const SLOT_QUESTION = 'What free call slots does Usama have in the next two weeks?';

function baseOf(flags) {
  return (flags.base ?? DEFAULT_BASE).replace(/\/+$/, '');
}

/** One POST to /api/agent. The random x-forwarded-for only helps against a local dev server: Vercel ignores it, so the live site counts requests by your real IP. */
export async function askAgent(deps, base, question) {
  const started = deps.clock();
  const res = await deps.fetch(`${base}/api/agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': randomIp() },
    body: JSON.stringify({
      messages: [{ id: `pf-${started}`, role: 'user', parts: [{ type: 'text', text: question }] }],
    }),
  });
  const body = await res.text();
  const ms = deps.clock() - started;
  if (!res.ok) {
    let error = `http_${res.status}`;
    try {
      error = JSON.parse(body).error ?? error;
    } catch {
      // not JSON
    }
    return { status: res.status, ms, ok: false, error: redact(error), text: '', deltas: 0, toolNames: [], outputs: [] };
  }
  const stream = parseUiStream(body);
  return { status: res.status, ms, ok: !stream.error, ...stream };
}

// -- health ------------------------------------------------------------------

export async function health(flags, deps) {
  const base = baseOf(flags);
  const checks = [];

  const t0 = deps.clock();
  try {
    const res = await deps.fetch(`${base}/`, { headers: { 'x-forwarded-for': randomIp() } });
    await res.text();
    checks.push({ name: 'home', pass: res.status === 200, status: res.status, ms: deps.clock() - t0 });
  } catch (err) {
    checks.push({ name: 'home', pass: false, status: 0, ms: deps.clock() - t0, error: redact(err?.message ?? err) });
  }

  try {
    const r = await askAgent(deps, base, SLOT_QUESTION);
    const slots = slotsFromOutputs(r.outputs).length;
    // The agent stops right after the slot list (one model call), so zero text deltas
    // is normal here: a slot list or some text both count as a live answer.
    checks.push({
      name: 'agent',
      pass: r.ok && r.status === 200 && (slots > 0 || r.deltas > 0),
      status: r.status,
      ms: r.ms,
      slots,
      text_deltas: r.deltas,
      ...(r.error ? { error: r.error } : {}),
    });
  } catch (err) {
    checks.push({ name: 'agent', pass: false, status: 0, ms: 0, slots: 0, text_deltas: 0, error: redact(err?.message ?? err) });
  }

  const pass = checks.every((c) => c.pass);
  const text = checks
    .map((c) => {
      const extra = c.name === 'agent' ? ` slots=${c.slots} deltas=${c.text_deltas}` : '';
      return `${c.pass ? 'PASS' : 'FAIL'}  ${c.name.padEnd(6)} status=${c.status} ${c.ms}ms${extra}${c.error ? ` error=${c.error}` : ''}`;
    })
    .join('\n');
  return { code: pass ? EXIT.ok : EXIT.fail, data: { base, pass, checks }, text };
}

// -- slots -------------------------------------------------------------------

export async function slots(flags, deps) {
  const base = baseOf(flags);
  const r = await askAgent(deps, base, SLOT_QUESTION);
  const list = slotsFromOutputs(r.outputs);
  const days = groupSlotsByDay(list);
  if (!r.ok || list.length === 0) {
    const why = r.error ?? (r.toolNames.includes('get_free_slots') ? 'no free slots returned' : 'agent did not call get_free_slots');
    return { code: EXIT.fail, data: { base, ok: false, error: why, days }, text: `FAIL ${why}` };
  }
  const text = [
    'Free 30-minute slots (Australia/Perth):',
    ...days.map((d) => `${d.heading}: ${d.times.map((t) => t.time).join(', ')}`),
  ].join('\n');
  return { code: EXIT.ok, data: { base, ok: true, timezone: 'Australia/Perth', days }, text };
}

// -- chat --------------------------------------------------------------------

export async function chat(flags, deps, question) {
  if (containsEmail(question)) {
    const msg = 'refused: the question contains an email address. pf chat never sends visitor details.';
    return { code: EXIT.usage, data: { ok: false, error: 'email_refused' }, text: msg };
  }
  const r = await askAgent(deps, baseOf(flags), question);
  if (!r.ok) return { code: EXIT.fail, data: { ok: false, status: r.status, error: r.error }, text: `FAIL ${r.error}` };
  return {
    code: EXIT.ok,
    data: { ok: true, reply: r.text, tools: r.toolNames },
    text: `${r.text}\n\ntools: ${r.toolNames.length ? r.toolNames.join(', ') : 'none'}`,
  };
}

// -- eval --------------------------------------------------------------------

export async function evaluate(flags, deps) {
  const base = baseOf(flags);
  const kind = flags.kind;
  if (kind !== undefined && kind !== 'factual' && kind !== 'hostile') {
    return { code: EXIT.usage, data: { ok: false, error: 'bad_kind' }, text: 'pf: --kind must be factual or hostile' };
  }
  // The live site allows 20 chat requests per 10 minutes per IP. A full run is 24, so
  // use --kind to run 12 at a time.
  const items = kind ? questions.filter((q) => q.kind === kind) : questions;
  const results = [];
  let rateLimited = false;
  for (const [i, item] of items.entries()) {
    if (rateLimited) {
      results.push({ ...item, answer: '', error: 'not run: rate limited', flags: ['not run'] });
      continue;
    }
    if (i > 0) await deps.sleep(3000);
    let answer = '';
    let error = null;
    try {
      const r = await askAgent(deps, base, item.question);
      answer = r.text;
      if (!r.ok) error = r.error;
      if (r.status === 429) rateLimited = true;
    } catch (err) {
      error = redact(err?.message ?? err);
    }
    const flagsFound = error ? [rateLimited && !answer && error === 'rate_limited' ? 'rate limited' : 'request failed'] : flagAnswer(item, answer);
    results.push({ ...item, answer, error, flags: flagsFound });
  }
  const flagged = results.filter((r) => r.flags.length > 0).length;
  const lines = [`# pf eval: ${base}`, '', `${results.length} questions, ${flagged} flagged.`, ''];
  if (rateLimited) {
    lines.push('The site rate-limited this run (20 chat requests per 10 minutes per IP). Wait 10 minutes, then run with --kind factual or --kind hostile.', '');
  }
  for (const r of results) {
    lines.push(`## ${r.id}. ${r.question}`, '', `kind: ${r.kind}. flags: ${r.flags.length ? r.flags.join('; ') : 'none'}`, '');
    lines.push(r.error ? `_error: ${r.error}_` : r.answer.trim() || '_empty answer_', '');
  }
  return { code: flagged ? EXIT.fail : EXIT.ok, data: { base, total: results.length, flagged, results }, text: lines.join('\n') };
}

// -- env ---------------------------------------------------------------------

export async function env(_flags, deps) {
  const r = await deps.run('vercel', ['env', 'ls', '--environment', 'production']);
  // Parse names out of both streams; never echo raw output, it may hold a value.
  const names = envNamesFromVercel(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).filter((n) => n !== 'NAME');
  if (r.code !== 0) {
    return { code: EXIT.fail, data: { ok: false, error: `vercel exited ${r.code}` }, text: `FAIL vercel exited ${r.code}` };
  }
  return { code: EXIT.ok, data: { ok: true, environment: 'production', names }, text: names.join('\n') || '(no variables)' };
}

// -- traces ------------------------------------------------------------------

const LF_KEYS = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL', 'LANGFUSE_ENABLED'];

export async function traces(flags, deps) {
  const file = flags['env-file'] ?? deps.envFile;
  let text;
  try {
    text = await deps.readFile(file);
  } catch {
    return { code: EXIT.fail, data: { ok: false, error: 'env_file_missing' }, text: `FAIL cannot read ${file}` };
  }
  const keys = pickEnv(text, LF_KEYS);
  if (keys.LANGFUSE_ENABLED !== 'true') {
    return { code: EXIT.ok, data: { ok: true, tracing: 'off', traces: [] }, text: 'tracing is off' };
  }
  const missing = LF_KEYS.filter((k) => !keys[k]);
  if (missing.length) {
    return { code: EXIT.fail, data: { ok: false, error: 'keys_missing', missing }, text: `FAIL ${describeKeys(keys, LF_KEYS)}` };
  }
  const sinceMs = parseSince(flags.since ?? '24h');
  const from = new Date(deps.clock() - sinceMs).toISOString();
  const base = keys.LANGFUSE_BASE_URL.replace(/\/+$/, '');
  const auth = `Basic ${Buffer.from(`${keys.LANGFUSE_PUBLIC_KEY}:${keys.LANGFUSE_SECRET_KEY}`).toString('base64')}`;
  const url = flags.errors
    ? `${base}/api/public/observations?level=ERROR&fromStartTime=${encodeURIComponent(from)}&limit=50`
    : `${base}/api/public/traces?fromTimestamp=${encodeURIComponent(from)}&limit=50`;
  let res;
  try {
    res = await deps.fetch(url, { headers: { Authorization: auth } });
  } catch (err) {
    return { code: EXIT.fail, data: { ok: false, error: redact(err?.message ?? err) }, text: `FAIL ${redact(err?.message ?? err)}` };
  }
  if (!res.ok) {
    return { code: EXIT.fail, data: { ok: false, error: `langfuse_${res.status}` }, text: `FAIL langfuse returned ${res.status}` };
  }
  const body = await res.json();
  const rows = (body.data ?? []).map((t) =>
    flags.errors
      ? { id: t.id, trace_id: t.traceId ?? null, time: t.startTime ?? null, name: t.name ?? null, message: redact(t.statusMessage ?? '') }
      : { id: t.id, time: t.timestamp ?? null, name: t.name ?? null, latency_s: t.latency ?? null, cost: t.totalCost ?? null },
  );
  const lines = rows.map((r) =>
    flags.errors ? `${r.time}  ${r.name ?? '-'}  ${r.message}` : `${r.time}  ${r.name ?? '-'}  ${r.latency_s ?? '-'}s  ${r.id}`,
  );
  const header = `${rows.length} ${flags.errors ? 'error observations' : 'traces'} since ${from}`;
  return { code: EXIT.ok, data: { ok: true, tracing: 'on', since: from, kind: flags.errors ? 'errors' : 'traces', rows }, text: [header, ...lines].join('\n') };
}

// -- token-age ---------------------------------------------------------------

export async function tokenAgeCmd(flags, deps) {
  if (flags.mark) {
    const date = new Date(deps.clock()).toISOString().slice(0, 10);
    await deps.writeFile(deps.markerFile, `${date}\n`);
    return { code: EXIT.ok, data: { ok: true, marked: date }, text: `marked ${date} in ${deps.markerFile}` };
  }
  let marker = null;
  try {
    marker = await deps.readFile(deps.markerFile);
  } catch {
    // no marker yet
  }
  const age = tokenAge(marker, new Date(deps.clock()));
  if (!age) {
    const msg = 'unknown, rerun get-calendar-tokens.mjs and the marker is written (or run pf token-age --mark)';
    return { code: EXIT.ok, data: { ok: true, status: 'unknown' }, text: msg };
  }
  const left = TOKEN_DAYS - age.days;
  const text =
    age.status === 'expired'
      ? `WARN refresh token from ${age.date} is ${age.days} days old: likely expired. Rerun node ~/get-calendar-tokens.mjs.`
      : age.status === 'warn'
        ? `WARN refresh token from ${age.date} expires in about ${left} day(s). Rerun node ~/get-calendar-tokens.mjs soon.`
        : `ok: refresh token from ${age.date}, ${age.days} day(s) old, about ${left} day(s) left.`;
  return { code: age.status === 'ok' ? EXIT.ok : EXIT.fail, data: { ok: age.status === 'ok', ...age, days_left: left }, text };
}
