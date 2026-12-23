/**
 * The words after a command: `npm run setup ai` and `npm run setup -- --ai` are the same. Words are what the docs show:
 * some versions of npm in PowerShell drop the "--" that flags need.
 */
export function commandWords(args: string[] = process.argv.slice(2)) {
  const words = args.map((a) => a.replace(/^--/, ''));
  return {
    has: (word: string): boolean => words.includes(word),
    /** What comes right after `word` ("config <path>"), as typed; undefined when `word` isn't there or is the last one. */
    after: (word: string): string | undefined => (words.includes(word) ? args[words.indexOf(word) + 1] : undefined),
  };
}
