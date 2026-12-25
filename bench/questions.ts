/** About how many questions a test asks, before it starts: at best, and when many answers need a second try. */
import { setupTrip, type Scenario, type StageName } from './plan.js';

export interface Range { min: number; max: number }
export const add = (a: Range, b: Range): Range => ({ min: a.min + b.min, max: a.max + b.max });

/** For a must that is on no day once all days are built, the map asks for a place on a day: at most this often (build-days.js). */
const MUST_ASKS = 3;

/** One question for a reel, and up to two more when nothing can be proved or places are missing. */
export const reelQuestions = (reels: number): Range => ({ min: reels, max: reels * 3 });

export async function tripQuestions(trips: Scenario[], stages: StageName[]): Promise<Range> {
  let sum: Range = { min: 0, max: 0 };
  for (const sc of trips) {
    const days = Math.round((Date.parse(sc.end_date) - Date.parse(sc.start_date)) / 86400000) + 1;
    const musts = Math.min(MUST_ASKS, sc.places.filter((p) => p.verdict === 'must').length);
    for (const s of stages) {
      if (s === 'wish' && sc.places.some((p) => p.expect)) {
        const { page, pinsOf } = await setupTrip(sc, { sample: null, backend: null, verdicts: false, stops: sc.gold });
        const keyed = new Set(sc.places.filter((p) => p.expect).flatMap((p) => pinsOf.get(p.key)!));
        const areas = page.placeAreas(page.curPlan()).filter((a: any) => a.places.some((x: any) => x.pinIds.some((id: string) => keyed.has(id)))).length;
        sum = add(sum, { min: areas, max: areas });
      }
      if ((s === 'route' || s === 'e2e') && sc.route) sum = add(sum, { min: 1, max: 2 });
      if (s === 'days' || (s === 'e2e' && sc.route)) sum = add(sum, { min: 1 + days, max: 1 + 2 * days + 2 * musts }); // the outline, each day, a must that was left over
      if (s === 'rework' && sc.rework) sum = add(sum, { min: sc.rework.steps.length, max: 2 * sc.rework.steps.length });
    }
  }
  return sum;
}

/** "10 to 25"; a big test rounded to fives, since nobody can say it exactly. */
export function questionsText(r: Range): string {
  const round = (n: number, up: boolean) => (r.max < 40 ? n : (up ? Math.ceil(n / 5) : Math.floor(n / 5)) * 5);
  const a = round(r.min, false), b = round(r.max, true);
  return a === b ? String(a) : `${a} to ${b}`;
}
