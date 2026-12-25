/**
 * Listens in on every question of npm run test-model: how many there were, and what went wrong with the answers. The map
 * hides much of that on purpose (it asks again, sends fewer images, keeps what it has), so the plans and pins alone don't
 * tell a broken setup from a model that makes mistakes. It also stops asking when more questions are pointless.
 */
import { LlmError, type Provider } from '../lib/llm/types.js';
import { errText } from '../lib/local/util.js';
import { readable } from './reels.js';

export type Job = 'reels' | 'trips';
export interface Note {
  job: Job;
  model: string;
  images: number;
  seconds: number;
  /** The LlmError code when there was no answer. */
  code?: string;
  message?: string;
  /** too_many_images: how many it does take. */
  maxImages?: number;
  truncated: boolean;
  /** Tokens in the answer, when the provider says it. */
  output?: number;
  /** The answer was JSON the map can read (a cut-off one isn't counted against this). */
  json: boolean;
  prompt: string;
  answer: string;
  /** Not asked: an earlier question showed that it was pointless (the code and message say why). */
  blocked?: boolean;
}

/** The same for every model of this setup. */
const ACCOUNT = new Set(['provider_auth', 'no_key', 'plan_unavailable', 'rate_limited']);
/** Only for the model that was asked: the bigger one can have its own quota. */
const MODEL = new Set(['provider_config', 'quota_exhausted']);
/** So many in a row, and the rest of the job is not asked. */
const IN_A_ROW: Record<string, number> = { timeout: 2, upstream_error: 4 };

export class Watch {
  /** The questions that were really asked. */
  notes: Note[] = [];
  /** Per job and reason one that was not. */
  private skipped: Note[] = [];
  /** Why nothing more is asked at all. */
  stopped: LlmError | null = null;
  private job: Job = 'reels';
  private jobStop: LlmError | null = null;
  private models = new Map<string, LlmError>();
  private row = { code: '', n: 0 };

  start(job: Job): void {
    this.job = job;
    this.jobStop = null;
    this.row = { code: '', n: 0 };
  }

  /** What the verdict on a job goes by: its questions, and why others were not asked. */
  of(job: Job): Note[] {
    return [...this.notes, ...this.skipped].filter((n) => n.job === job);
  }

  wrap(p: Provider): Provider {
    return {
      ...p,
      chat: async (req) => {
        const model = p.models[req.tier], stop = this.stopped ?? this.jobStop ?? this.models.get(model);
        if (stop) {
          if (!this.skipped.some((n) => n.job === this.job && n.code === stop.code && n.model === model)) this.skipped.push({ job: this.job, model, images: 0, seconds: 0, code: stop.code, message: stop.message, truncated: false, json: true, prompt: '', answer: '', blocked: true });
          throw stop;
        }
        const parts = req.messages.flatMap((m) => m.content), t0 = Date.now();
        const note: Note = { job: this.job, model, images: parts.filter((x) => x.type === 'image').length, seconds: 0, truncated: false, json: true, prompt: parts.map((x) => (x.type === 'text' ? x.text : '')).join('\n').trim(), answer: '' };
        this.notes.push(note);
        try {
          const r = await p.chat(req);
          this.row = { code: '', n: 0 };
          return (Object.assign(note, { answer: r.text, model: r.model, truncated: r.truncated, ...(r.usage ? { output: r.usage.output } : {}), json: r.truncated || readable(r.text) }), r);
        } catch (e) {
          const err = e instanceof LlmError ? e : new LlmError('upstream_error', errText(e));
          Object.assign(note, { code: err.code, message: err.message, ...(err.maxImages ? { maxImages: err.maxImages } : {}) });
          this.row = { code: err.code, n: this.row.code === err.code ? this.row.n + 1 : 1 };
          if (ACCOUNT.has(err.code)) this.stopped = err;
          else if (MODEL.has(err.code)) {
            this.models.set(model, err);
            if (Object.values(p.models).every((m) => this.models.has(m))) this.stopped = err;
          } else if (this.row.n >= (IN_A_ROW[err.code] ?? Infinity)) this.jobStop = err;
          throw err;
        } finally {
          note.seconds = (Date.now() - t0) / 1000;
        }
      },
    };
  }
}
