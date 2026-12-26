import type { Sample } from '../../bench/plan.js';
import { TRIPS } from '../../bench/trips.js';

// A scripted model for the Paris trip of the planning test (bench/trips.ts): right answers, or a broken plan.
export const line = (prompt: string, head: string) => { const l = prompt.split('\n').find((x) => x.startsWith(head)); return l ? JSON.parse(l.slice(head.length)) : null; };
export const idOf = (prompt: string, name: string) => {
  const all = [...(line(prompt, 'Saved places nearby: ') || []), ...(line(prompt, 'Saved places along the drive, in driving order: ') || [])];
  const p = all.find((x: any) => x.name === name);
  if (!p) throw new Error(`${name} not offered`);
  return p.id;
};
const dayNo = (prompt: string) => Number(/You plan day (\d+)/.exec(prompt)![1]);
export const marais = { lat: 48.859, lng: 2.36 }, gare = { lat: 48.8809, lng: 2.3553 };
export const leg = (from: string, to: string, a: any, b: any, minutes = 20, mode = 'transit') => ({ from, to, mode, minutes, from_pt: a, to_pt: b });

// A good Paris weekend, as a model would answer each question.
function parisDay(prompt: string, bad = false) {
  const n = dayNo(prompt), item = (t: string, minutes: number, title: string, name: string | null, more: any = {}) =>
    ({ start_time: t, minutes, title, kind: 'activity', place_id: name ? idOf(prompt, name) : null, ...more });
  if (n === 1) return { items: [item(bad ? '09:00' : '11:15', 60, 'Sacré-Cœur', 'Sacré-Cœur'), item('13:00', 60, 'Lunch at Marché des Enfants Rouges', 'Marché des Enfants Rouges', { kind: 'meal' }),
    item('15:00', 180, 'Louvre', 'Louvre', { book_ahead: true, book_note: 'timed tickets' })],
    travel: [leg('Gare du Nord', 'Sacré-Cœur', gare, { lat: 48.8867, lng: 2.3431 }, 20), leg('Louvre', 'Le Marais', { lat: 48.8606, lng: 2.3376 }, marais)], tips: 'Book the Louvre slot.' };
  if (n === 2) return { items: [item('09:30', 150, "Musée d'Orsay", "Musée d'Orsay", { book_ahead: true }), item('12:30', 45, bad ? "Falafel at L'As du Fallafel" : 'Lunch in Saint-Germain', bad ? "L'As du Fallafel" : null, { kind: 'meal', place_name: 'Saint-Germain', lat: 48.854, lng: 2.334 }),
    item('14:00', 60, 'Sainte-Chapelle', 'Sainte-Chapelle', { book_ahead: true }), item('16:00', 90, 'Catacombs', 'Catacombs of Paris', { book_ahead: true }),
    item('18:30', 120, 'Eiffel Tower at sunset', 'Eiffel Tower', { book_ahead: true }), ...(bad ? [item('19:00', 60, 'Sacré-Cœur again', null, { place_name: 'Sacré-Cœur', lat: 48.8867, lng: 2.3431 })] : [])],
    travel: [leg('Le Marais', "Musée d'Orsay", marais, { lat: 48.86, lng: 2.3266 }), leg('Eiffel Tower', 'Le Marais', { lat: 48.8584, lng: 2.2945 }, marais, 30)], tips: null };
  return { items: [item('10:00', 90, "Falafel and a walk in the Marais", "L'As du Fallafel", { kind: 'activity' }), item('12:30', 60, 'Lunch', null, { kind: 'meal', place_name: 'Le Marais', lat: 48.859, lng: 2.36 }),
    item('14:00', 120, 'Walk along the Seine', null, { place_name: 'Île de la Cité', lat: 48.8546, lng: 2.3477 })],
    travel: [leg('Le Marais', 'Gare du Nord', marais, gare, 25)], tips: 'Be at Gare du Nord by 17:30.' };
}
export const parisModel = (bad = false): Sample => async (prompt) => ({ text: JSON.stringify(prompt.startsWith('You outline') ? { days: [{ day_no: 1, places: [], theme: 'Montmartre' }] } : parisDay(prompt, bad)) });

/** All the planning questions of the quick test, the two wishes for a planned day included. */
export function parisAnswer(prompt: string): object {
  if (prompt.startsWith('You outline')) return { days: [] };
  const wish = line(prompt, "The trip and this area's places: ");
  if (wish) return { summary: 's', places: wish.places.map((x: any) => ({ id: x.id, verdict: TRIPS.find((t) => t.id === 'par')!.places.find((p) => p.name === x.name)!.expect?.split('|')[0] ?? 'nice', why: 'x' })) };
  if (!/swap them for something else/.test(prompt)) return parisDay(prompt);
  const late = /long dinner from 19:30/.test(prompt), item = (start_time: string, minutes: number, name: string, more: object = {}) => ({ start_time, minutes, title: name, kind: 'activity', place_id: idOf(prompt, name), ...more });
  const eiffel = { lat: 48.8584, lng: 2.2945 }, dinner = { start_time: '19:30', minutes: 150, title: 'Long dinner', kind: 'meal', place_name: 'Le Marais', ...marais };
  return { items: [item('09:30', 150, "Musée d'Orsay", { book_ahead: true }), { start_time: '12:30', minutes: 60, title: 'Lunch', kind: 'meal', place_name: 'Saint-Germain', lat: 48.854, lng: 2.334 }, item('14:00', 60, 'Sainte-Chapelle', { book_ahead: true }),
    item('16:15', 60, 'Sacré-Cœur'), ...(late ? [dinner] : [item('19:15', 120, 'Eiffel Tower', { book_ahead: true })])],
  travel: [leg('Le Marais', "Musée d'Orsay", marais, { lat: 48.86, lng: 2.3266 }), late ? leg('Sacré-Cœur', 'Le Marais', { lat: 48.8867, lng: 2.3431 }, marais, 25) : leg('Eiffel Tower', 'Le Marais', eiffel, marais, 30)], tips: null };
}
