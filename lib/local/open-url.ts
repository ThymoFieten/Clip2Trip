import { execFile } from 'node:child_process';

/** The command that opens an address in the default browser. Not `cmd /c start` on Windows: it cuts at the first "&". */
export function openCommand(url: string, platform = process.platform): [string, string[]] {
  if (platform === 'win32') return ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  return [platform === 'darwin' ? 'open' : 'xdg-open', [url]];
}

/** Opens it and goes on; when there is no browser nothing happens, so callers print the address too. */
export function openUrl(url: string): void {
  const [cmd, args] = openCommand(url);
  execFile(cmd, args, () => {});
}
