/**
 * How well the model reads reels, measured against what people did with its pins afterwards (npm run reels report).
 * Each read reel keeps the map's trace (reels.read: prompt version, model, tier, the places it named). A pin the owner
 * moved, renamed or deleted afterwards is a correction, so the list of reels people corrected is also a free answer
 * key: `report --key` writes it as JSON (names and points as they are now), to test a model with (bench/reels.ts) and for tests.
 */
import type { Store } from './store.js';

interface Named { name?: string | null; lat?: number | null; lng?: number | null }
interface ReelRow { id: string; status: string; read: { v: number; model?: string | null; tier?: string | null; calls: number; seconds?: number; tokens_in?: number; tokens_out?: number; places?: Named[] } | null; caption: string | null; permalink: string | null }
interface PinRow { reel_id: string; place_name: string; lat: number; lng: number; manual: boolean; geo_source: string | null; country: string | null }

const key = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const km = (a: Named, b: Named) => {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return Infinity;
  const r = Math.PI / 180, x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(x)));
};

export interface ReportLine { group: string; reels: number; placed: number; unplaced: number; skipped: number; corrected: number; calls: number; seconds: number; tokens: number }

/** One line per prompt version + model. corrected: a pin was moved by hand, renamed, or one the model named is gone. */
export async function readReport(s: Store): Promise<{ lines: ReportLine[]; key: { permalink: string | null; caption: string | null; places: { name: string; country: string | null; lat: number; lng: number }[] }[] }> {
  const reels = (await s.query(`select id::text, status, read, caption, permalink from reels where read is not null`)) as unknown as ReelRow[];
  const pins = (await s.query(`select reel_id::text, place_name, lat, lng, manual, geo_source, country from pins where reel_id is not null`)) as unknown as PinRow[];
  const byReel = new Map<string, PinRow[]>();
  for (const p of pins) byReel.set(p.reel_id, [...(byReel.get(p.reel_id) ?? []), p]);
  const groups = new Map<string, ReportLine>();
  const answerKey: Awaited<ReturnType<typeof readReport>>['key'] = [];
  for (const r of reels) {
    const read = typeof r.read === 'string' ? JSON.parse(r.read) : r.read;
    if (!read) continue;
    const g = `prompt v${read.v} · ${read.model ?? read.tier ?? '?'}`;
    const line = groups.get(g) ?? { group: g, reels: 0, placed: 0, unplaced: 0, skipped: 0, corrected: 0, calls: 0, seconds: 0, tokens: 0 };
    groups.set(g, line);
    line.reels++;
    line.calls += read.calls || 0;
    line.seconds += read.seconds || 0;
    line.tokens += (read.tokens_in || 0) + (read.tokens_out || 0);
    if (r.status === 'placed') line.placed++;
    else if (r.status === 'unplaced') line.unplaced++;
    else if (r.status === 'skipped') line.skipped++;
    const now = byReel.get(r.id) ?? [];
    const said = (read.places ?? []).filter((p: Named) => p.name);
    const kept = (p: Named) => now.some((x) => key(x.place_name) === key(p.name) || km(x, p) < 1);
    const fixed = now.some((x) => x.manual) || said.some((p: Named) => !kept(p)) || now.some((x) => !said.some((p: Named) => key(p.name) === key(x.place_name)));
    if (fixed && r.status === 'placed') {
      line.corrected++;
      answerKey.push({ permalink: r.permalink, caption: r.caption, places: now.map((x) => ({ name: x.place_name, country: x.country, lat: x.lat, lng: x.lng })) });
    }
  }
  return { lines: [...groups.values()], key: answerKey };
}
