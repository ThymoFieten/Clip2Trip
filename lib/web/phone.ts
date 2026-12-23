/**
 * "Show map on phone" in standalone mode (`npm start`): a second door next to the 127.0.0.1 one, open only while the
 * owner has switched it on in the map's Settings. It listens on this computer's network addresses, so a phone on the
 * same Wi-Fi (or in the same Tailscale network, from anywhere) can open the map.
 *   - A phone needs the phone key. The QR code holds it behind the "#", which browsers never send along or log; a
 *     small page hands it over once (POST /pair) and the phone gets a cookie. Without the key nothing but that small
 *     page is answered, so others on the same network see no map, no data and no page token.
 *   - Switching it off closes the door and throws the key away: every phone has to scan again.
 * On Wi-Fi this is plain http: people who can read that network's traffic can read along. Tailscale encrypts.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { UseStore } from '../local/shared-store.js';

const PHONE_ON = 'phone_access';
const PHONE_KEY = 'phone_key';
/** The phone door's port: the map's port + 10 (8800 next to 8790). */
export const PHONE_PORT_STEP = 10;

export interface PhoneAddress {
  kind: 'wifi' | 'tailscale';
  address: string;
}
export interface PhoneLink extends PhoneAddress {
  url: string;
  /** The QR code of `url` as an SVG path on a `size` × `size` grid. */
  qr: { size: number; path: string };
}

const isTailscale = (ip: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip); // 100.64.0.0/10
const isPrivate = (ip: string) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
const VIRTUAL = /vethernet|virtualbox|vmware|docker|wsl|hyper-v|^br-|^veth|^virbr/i;

/** Who may connect at all: this computer, its private network, Tailscale. Never a public internet address. */
export function nearby(remote: string | undefined): boolean {
  const ip = (remote ?? '').replace(/^::ffff:/, '');
  return isIPv4(ip) && (ip.startsWith('127.') || isPrivate(ip) || isTailscale(ip));
}

/** The address this computer uses towards the internet (nothing is sent: a UDP connect only picks the route). */
function routedAddress(): Promise<string> {
  return new Promise((ok) => {
    const s = createSocket('udp4');
    const done = (ip: string) => { try { s.close(); } catch { /* closed already */ } ok(ip); };
    s.once('error', () => done(''));
    s.connect(53, '192.0.2.1', () => done(s.address().address));
  });
}

/** This computer's own addresses a phone can use, the most likely one first. Read each time: Wi-Fi addresses change. */
export async function phoneAddresses(nets = networkInterfaces(), routed?: string): Promise<PhoneAddress[]> {
  const first = routed ?? (await routedAddress());
  const rank = (a: { name: string; ip: string }) => (a.ip === first ? 0 : VIRTUAL.test(a.name) ? 2 : 1);
  const all = Object.entries(nets)
    .flatMap(([name, list]) => (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => ({ name, ip: a.address })))
    .filter((a) => isPrivate(a.ip) || isTailscale(a.ip))
    .sort((a, b) => rank(a) - rank(b));
  const real = all.filter((a) => rank(a) < 2);
  const list = (real.length ? real : all).map((a): PhoneAddress => ({ kind: isTailscale(a.ip) ? 'tailscale' : 'wifi', address: a.ip }));
  return [...list.filter((a) => a.kind === 'wifi'), ...list.filter((a) => a.kind === 'tailscale')];
}

export async function qrPath(text: string): Promise<{ size: number; path: string }> {
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return { size, path };
}

export async function readPhone(use: UseStore): Promise<{ on: boolean; key: string | null }> {
  return use(async (s) => ({ on: (await s.getKv(PHONE_ON)) === 'on', key: await s.getKv(PHONE_KEY) }), { read: true });
}
/** On: keeps the key there is, or makes one. Off: the key goes too. */
export async function savePhone(use: UseStore, on: boolean): Promise<string | null> {
  return use(async (s) => {
    await s.setKv(PHONE_ON, on ? 'on' : 'off');
    if (!on) { await s.deleteKv(PHONE_KEY); return null; }
    const key = (await s.getKv(PHONE_KEY)) ?? randomBytes(24).toString('base64url');
    await s.setKv(PHONE_KEY, key);
    return key;
  });
}

export function sameSecret(given: unknown, want: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
/** The page token of a paired phone: the same after a restart of `npm start`, so an open tab goes on working. */
export const phoneToken = (key: string) => createHmac('sha256', key).update('clip2trip page').digest('base64url');
export const cookieOf = (header: string | undefined, name: string) =>
  (header ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(name + '='))?.slice(name.length + 1);

/** What a phone without the cookie gets: hands over the key behind the "#", or says where the code is. */
export const PAIR_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Clip2Trip</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;padding:24px;box-sizing:border-box;font:17px/1.45 system-ui,sans-serif;text-align:center}h1{font-size:22px;margin:0 0 8px}p{margin:0;max-width:34ch}</style>
</head><body><main><h1 id="t">Connecting…</h1><p id="p"></p></main>
<script>
(async () => {
  const say = (t, p) => { document.getElementById("t").textContent = t; document.getElementById("p").textContent = p; };
  const key = new URLSearchParams(location.hash.slice(1)).get("k");
  if (!key) return say("This phone isn't connected", "Open the map on your computer, then Settings → Show map on phone, and scan the code there.");
  try {
    const r = await fetch("/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    if (!r.ok) return say("This code no longer works", "Scan the new one on your computer: Settings → Show map on phone.");
    const ok = await fetch("/paired").then((x) => x.ok);
    if (!ok) return say("Cookies are off", "The map needs one cookie to remember this phone. Allow cookies (or leave private browsing) and scan again.");
    location.replace("/");
  } catch { say("No connection", "Is the computer still on, with npm start running?"); }
})();
addEventListener("hashchange", () => location.reload());
</script></body></html>
`;
