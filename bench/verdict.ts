/**
 * The verdict of npm run test-model, in plain words: per job (reading reels, planning trips) whether it works, and what to
 * change when it doesn't. First the setup (key, time, cut-off answers, no JSON, no images): only when that is fine do
 * wrong places and bad plans count as the model's own mistakes. What this computer couldn't fetch is nobody's mistake.
 */
import { criticalsOf, overall, scoreOf, type BenchRow, type Result } from './plan.js';
import type { CompareRow } from './reels.js';
import type { Note } from './watch.js';

export interface SetupFacts {
  /** key: a key or an account of a provider; local: a model on this computer; the two plans. */
  kind: 'key' | 'local' | 'chatgpt' | 'claude';
  /** The model takes images, as far as the settings say. */
  sees: boolean;
  /** It does take them, but the settings don't say so, and the map sends it none. */
  unsent?: boolean;
  maxTokens: number;
  timeoutS: number;
  maxImages: number;
  /** The command that changes the model. */
  change: string;
  /** Where the settings are, for people. */
  file: string;
}
export interface Verdict {
  kind: 'works' | 'mistakes' | 'setup' | 'untested';
  line: string;
  /** What went wrong, one line each. */
  more: string[];
  /** What to do about it. */
  todo: string[];
}
interface Trouble { line: string; todo: string[]; kind?: Verdict['kind'] }

const many = (n: number, one: string, more = one + 's') => `${n} ${n === 1 ? one : more}`;
/** "2 of 3 answers were", "The only answer was". */
const answersWere = (n: number, all: number) => (n === all ? (all === 1 ? 'The only answer was' : `All ${all} answers were`) : `${n} of ${all} answers ${n === 1 ? 'was' : 'were'}`);
const short = (s: string | undefined) => { const t = (s ?? '').replace(/\s+/g, ' ').trim(); return t.length > 180 ? t.slice(0, 180) + '…' : t; };

const KNOWN = new Set(['provider_auth', 'no_key', 'provider_config', 'plan_unavailable', 'quota_exhausted', 'rate_limited', 'timeout', 'upstream_error', 'empty_completion', 'refused', 'request_too_large', 'too_many_images', 'images_unavailable']);
/** What is wrong with the setup, worst first. `serious`: enough to explain a bad result; the rest is only worth a remark. */
export function troubles(found: Note[], s: SetupFacts, images = false): { serious: Trouble[]; hints: Trouble[] } {
  const serious: Trouble[] = [], hints: Trouble[] = [], notes = found.filter((n) => !n.blocked), blocked = found.filter((n) => n.blocked);
  // Enough to spoil the result: a third of the questions, or the rest was not asked because of it.
  const much = (n: Note[]) => n.length * 3 >= notes.length || blocked.some((b) => b.code === n[0]!.code);
  const of = (...codes: string[]) => { const asked = notes.filter((n) => codes.includes(n.code ?? '')); return asked.length ? asked : blocked.filter((n) => codes.includes(n.code ?? '')); };
  const answered = notes.filter((n) => !n.code), other = `Choose another model: ${s.change}`;
  const put = (heavy: boolean, t: Trouble) => void (heavy ? serious : hints).push(t);
  const says = (n: Note[]) => (short(n[0]?.message) ? ` (${short(n[0]?.message)})` : '');

  const auth = of('provider_auth', 'no_key');
  if (auth.length) put(true, s.kind === 'claude' ? { line: 'Claude Code is not signed in.', todo: ['Sign in: claude auth login'] } : s.kind === 'chatgpt' ? { line: `ChatGPT refused the sign-in${says(auth)}.`, todo: ['Sign in again: npm run chatgpt-login'] } : { line: `The key was refused${says(auth)}.`, todo: [`Enter the key again: ${s.change}`] });
  const config = of('provider_config');
  if (config.length) put(true, { line: `The model ${config[0]!.model} or its address is not right${says(config)}.`, todo: [other] });
  const plan = of('plan_unavailable');
  if (plan.length) put(true, { line: `This account can't be used for it${says(plan)}.`, todo: [other] });
  // Used up is not broken: the same setup works again later.
  const used = of('quota_exhausted');
  if (used.length) put(true, { kind: 'untested', line: `The limit or the credit is used up${says(used)}.`, todo: ['Try again when there is room again, or ' + other[0]!.toLowerCase() + other.slice(1)] });
  const rate = of('rate_limited');
  if (rate.length) put(true, { kind: 'untested', line: `The limit per minute stayed full${says(rate)}.`, todo: ['Try again later, or ' + other[0]!.toLowerCase() + other.slice(1)] });

  const late = of('timeout');
  if (late.length) put(much(late), { line: `The model gave no answer within ${s.timeoutS} s, ${late.length === 1 ? 'once' : late.length === 2 ? 'twice' : late.length + ' times'}.`, todo: [`Wait longer: LLM_TIMEOUT_S=${Math.max(600, s.timeoutS * 2)} in ${s.file}`, `Or choose a faster model: ${s.change}`] });
  const down = of('upstream_error');
  if (down.length) put(much(down), { line: `The model's service gave no answer${says(down)}.`, todo: [s.kind === 'local' ? 'Is the program that runs the model started?' : 'Is the internet on? Else try again later.'] });

  const cut = answered.filter((n) => n.truncated).length + of('empty_completion').length, all = answered.length + of('empty_completion').length;
  // Cut off well before our own limit: the service has a lower one (Groq's free tier), and a higher LLM_MAX_TOKENS changes nothing.
  const ends = answered.filter((n) => n.truncated).map((n) => n.output ?? Infinity), cap = Math.max(0, ...ends);
  if (cut && cap > 0 && cap < s.maxTokens * 0.9) put(cut * 3 >= all, { line: `${answersWere(cut, all)} cut off before the end: the service stops this model at about ${cap} tokens, and your setup allows ${s.maxTokens}.`, todo: [`A setting can't change that. Use an account with higher limits, or choose another model: ${s.change}`] });
  else if (cut) put(cut * 3 >= all, { line: `${answersWere(cut, all)} cut off before the end.`, todo: s.kind === 'claude' || s.kind === 'chatgpt' ? [other] : [`Allow longer answers: LLM_MAX_TOKENS=${Math.max(8192, s.maxTokens * 2)} in ${s.file}`] });
  const odd = answered.filter((n) => !n.json).length;
  if (odd) put(odd * 3 >= answered.length, { line: `${answersWere(odd, answered.length)} not in the form the map asks for (JSON).`, todo: [other] });

  const long = images ? [] : of('request_too_large', 'too_many_images');
  if (long.length) put(much(long), { line: `The question was too long for this model${says(long)}.`, todo: [`Choose a model with room for longer questions: ${s.change}`] });
  const no = of('refused');
  if (no.length) put(much(no), { line: `The model refused to answer ${many(no.length, 'question')}${says(no)}.`, todo: [other] });
  const rest = notes.filter((n) => n.code && !KNOWN.has(n.code));
  if (rest.length) put(much(rest), { line: `${many(rest.length, 'question')} got no answer${says(rest)}.`, todo: [other] });

  if (images) {
    const few = of('too_many_images', 'request_too_large'), none = of('images_unavailable'), sent = answered.map((n) => n.images);
    const got = Math.max(0, ...sent);
    if (!s.sees && s.unsent) put(true, { line: "The map sends this model no images, because your settings don't say that it reads them. It does.", todo: [`Add this: LLM_VISION=yes in ${s.file}`] });
    else if (!s.sees || none.length) put(true, { line: 'The model got no images, and many reels name a place only in the picture.', todo: [`Choose a model that reads images: ${s.change}`] });
    else if (few.length) {
      const max = few.find((n) => n.maxImages)?.maxImages ?? got;
      if (max > 0) put(false, { line: `The model takes fewer images than it got (${Math.max(...few.map((n) => n.images))}); the map then asks again with fewer.`, todo: [`Send fewer images: LLM_MAX_IMAGES=${max} in ${s.file}`] });
      else put(true, { line: 'Even one image was too much for this model.', todo: [`Choose a model with room for images: ${s.change}`] });
    }
  }
  return { serious, hints };
}

function judge(notes: Note[], s: SetupFacts, images: boolean, perfect: boolean, own: () => Verdict): Verdict {
  const { serious, hints } = troubles(notes, s, images);
  // Without one answer there is nothing to judge a model by.
  const stopped = !notes.some((n) => !n.code);
  // A right result is a right result: then what went wrong on the way is only a remark.
  const main = !perfect || stopped ? serious[0] ?? (stopped ? hints[0] ?? { kind: 'untested' as const, line: 'The model was asked nothing.', todo: [] } : undefined) : undefined, rest = [...serious.filter((t) => t !== main), ...hints];
  const v: Verdict = main ? { kind: main.kind ?? 'setup', line: `${main.kind === 'untested' ? 'Not finished.' : 'Your setup needs a change.'} ${main.line}`, more: [], todo: main.todo } : own();
  const last = main ? rest.slice(0, 1) : rest;
  return { ...v, more: [...v.more, ...last.map((t) => t.line)], todo: [...new Set([...v.todo, ...last.flatMap((t) => t.todo)])] };
}

export interface ReelsRun { rows: CompareRow[]; /** Asked for, but not on this computer. */ missing: number }
export function reelsVerdict({ rows, missing }: ReelsRun, notes: Note[], s: SetupFacts): Verdict {
  if (!rows.length) return { kind: 'untested', line: 'Not tested: the sample reels could not be downloaded. That says nothing about the model.', more: [], todo: ['Is the internet on? Then try again: npm run test-model'] };
  const right = rows.filter((r) => r.key?.ok).length, all = rows.length, bad = rows.filter((r) => r.key?.critical?.length);
  const v = judge(notes, s, true, right === all, () => {
    const count = `${right} of ${many(all, 'reel')} right.`;
    const more = rows.filter((r) => !r.key?.ok && !r.held).sort((a, b) => (b.key?.critical?.length ?? 0) - (a.key?.critical?.length ?? 0)).slice(0, 4).map((r) => `${r.tests}: ${wrong(r)}`);
    // A pin the map shows as sure and is wrong: worse than a place that was missed, however many others are right.
    if (bad.length) return { kind: 'mistakes', line: `This model puts places in the wrong spot and is sure of it (${many(bad.length, 'reel')}). ${count}`, more, todo: [`Try another model: ${s.change}`] };
    if (right === all) return { kind: 'works', line: `Works. ${count}`, more, todo: [] };
    return right * 2 >= all ? { kind: 'mistakes', line: `Works, but this model makes mistakes. ${count}`, more, todo: [] } : { kind: 'mistakes', line: `This model makes many mistakes. ${count}`, more, todo: [`Try another model: ${s.change}`] };
  });
  return missing ? { ...v, more: [...v.more, `${many(missing, 'sample reel')} could not be downloaded, so ${missing === 1 ? 'that one is' : 'those are'} not counted.`] } : v;
}
function wrong(r: CompareRow): string {
  const k = r.key, says = [k?.critical?.length ? k.critical.join(', ') : k?.misplaced?.length ? `in the wrong spot: ${k.misplaced.join(', ')}` : '', k?.waits ? 'found, but not put on the map' : '', k?.missed.length ? `missed ${k.missed.join(', ')}` : '', k?.invented.length && !k.critical?.length ? `named ${k.invented.join(', ')}, which is not in it` : ''].filter(Boolean);
  return says.join('; ') || (r.status === 'failed' ? 'no answer that could be used' : r.places.length ? 'found too few places' : 'found no place');
}

export function tripsVerdict(rows: BenchRow[], notes: Note[], s: SetupFacts, o: { route: boolean; lookupsFailed: boolean }): Verdict {
  const stages = rows.flatMap((r) => r.stages.map((x) => ({ ...x, trip: r.title, held: !!r.held }))), spoilt = criticalsOf(rows);
  // Without OpenStreetMap a real place looks invented: not the model's fault.
  const counts = (r: Result) => r.score != null && r.score < 1 && !(o.lookupsFailed && ['real', 'found', 'route:found'].includes(r.id));
  const bad = stages.flatMap((x) => x.results.filter(counts).map((r) => ({ ...r, trip: x.trip, held: x.held }))).sort((a, b) => b.weight * (1 - b.score!) - a.weight * (1 - a.score!));
  const failed = stages.filter((x) => x.error || x.score == null), heavy = bad.filter((r) => r.weight >= 2), score = overall(!o.lookupsFailed ? rows : rows.map((r) => ({ ...r, stages: r.stages.map((x) => (x.score == null ? x : { ...x, score: scoreOf(x.results.filter((y) => y.score === 1 || y.score == null || counts(y))) })) }))) ?? 0;
  return judge(notes, s, false, !!stages.length && !failed.length && !heavy.length, () => {
    const show = [...new Set(bad.filter((r) => r.weight >= 1 && !r.held).sort((a, b) => Number(!!b.critical) - Number(!!a.critical)).map((r) => `${rows.length > 1 ? r.trip + ': ' : ''}${r.text}${r.detail ? ` → ${r.detail}` : ''}`))].slice(0, 4);
    const more = [...(show.length ? ['These checks did not pass:', ...show.map((x) => '  ' + x)] : []), ...(failed.length ? [`${many(failed.length, 'part')} of the test gave no plan.`] : [])];
    const only = o.route ? '' : ' (Choosing a route is only in "full".)';
    if (spoilt.length) return { kind: 'mistakes', line: `This model makes ${many(spoilt.length, 'mistake')} that can spoil a trip.${only}`, more, todo: [`Try another model: ${s.change}`] };
    if (stages.length && !failed.length && !heavy.length) return { kind: 'works', line: `Works.${only}`, more, todo: [] };
    if (!failed.length && score >= 0.75) return { kind: 'mistakes', line: `Works, with small mistakes.${only}`, more, todo: [] };
    return { kind: 'mistakes', line: `This model makes many mistakes in its plans.${only}`, more, todo: [`Try another model: ${s.change}`] };
  });
}

/** Both jobs, as printed. */
export function verdictText(jobs: { name: string; v: Verdict }[]): string {
  const pad = ' '.repeat(14);
  return jobs.map(({ name, v }) => [`${name.padEnd(14)}${v.line}`, ...v.more.map((m) => (m.startsWith('  ') ? `${pad}  - ${m.trim()}` : `${pad}${m}`)), ...v.todo.map((t) => `${pad}→ ${t}`)].join('\n')).join('\n\n');
}
