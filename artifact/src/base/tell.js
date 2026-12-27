/** How the logic reaches the screens without knowing them: it says what happened, and the screen that shows it listens. */

// What there is to tell:
//   "all"                something changed that can show anywhere: draw everything again
//   "mode"               state.mode was decided again (store/mode.js)
//   "loaded"             everything was loaded and drawn
//   "settings"           something that Settings shows changed: a problem, the copy for phones
//   "country"            the map went to another country, or to the world
//   "mapClick", pin id   a click on the map; no id: next to every pin
//   "placed", lat, lng   the spot the person picked for a new pin
//   "plan"               the open trip's plan changed: draw the Plan tab again
//   "job"                reading the reels got a step further
//   "draftRows", draft   more of the model's answer for a day came in
//   "wishStatus"         the places' own saving started, ended or failed
//   "toast", text        a short message for the person
// Each has one listener, set where that screen is made. Without one (a test, a benchmark) nothing happens.
const listeners = new Map();
export const listen = (what, run) => { listeners.set(what, run); };
export function tell(what, ...about) { const run = listeners.get(what); if (run) run(...about); }
