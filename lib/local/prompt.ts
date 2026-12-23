/**
 * Questions in the terminal for the guided scripts (setup, the test instance). Answers are queued line by line, so
 * piped input (tests, scripts) works as well as typing. `askSecret` is for keys: nothing typed or pasted is shown,
 * it is not kept in the up-arrow history, and piped input is not echoed either.
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

interface Questions {
  ask(q: string): Promise<string>;
  /** For keys: what is typed or pasted is not shown. */
  askSecret(q: string): Promise<string>;
  /** Enter = `def`. When the input has ended (nobody there) the answer is `ended`: no, unless yes means "leave it as it is". */
  yes(q: string, def?: boolean, ended?: boolean): Promise<boolean>;
}
interface Prompter extends Questions {
  close(): void;
}

/** What a setup step asks with, and where it reports and saves (scripts/setup.ts; tests answer by themselves). */
export interface SetupIo extends Questions {
  ok(t: string): void;
  todo(t: string): void;
  say(t: string): void;
  save(values: Record<string, string>): void;
  check: boolean;
}

export function createPrompter(
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  tty = !!input.isTTY,
): Prompter {
  let muted = false;
  // readline draws what is typed on this; while muted it draws nothing.
  const screen = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) output.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input, output: screen, terminal: tty, historySize: 0 });
  const lines: string[] = [];
  const waiting: ((l: string) => void)[] = [];
  let closed = false;
  let ended = false; // the last answer was no answer: the input is over
  rl.on('line', (l) => (waiting.length ? waiting.shift()!(l) : lines.push(l)));
  rl.on('close', () => {
    closed = true;
    while (waiting.length) { ended = true; waiting.shift()!(''); }
  });

  async function read(q: string, secret: boolean): Promise<string> {
    if (closed) output.write(q); // answers may still be queued; Node 26 refuses to prompt on a closed readline
    else {
      rl.setPrompt(q);
      rl.prompt();
    }
    muted = secret;
    ended = closed && !lines.length;
    try {
      const l = lines.length ? lines.shift()! : closed ? '' : await new Promise<string>((r) => waiting.push(r));
      // A terminal shows typing itself (readline), except the end of a hidden line; piped answers are written out here.
      if (!tty) output.write(secret ? (l.trim() ? '(hidden)\n' : '\n') : `${l}\n`);
      else if (secret) output.write('\n');
      return l.trim();
    } finally {
      muted = false;
    }
  }
  const ask = (q: string) => read(q, false);
  return {
    ask,
    askSecret: (q) => read(q, true),
    async yes(q, def = true, atEnd = false) {
      const a = (await ask(`${q} ${def ? '[Y/n]' : '[y/N]'} `)).toLowerCase();
      return a ? a === 'y' || a === 'yes' : ended ? atEnd : def;
    },
    close: () => rl.close(),
  };
}
