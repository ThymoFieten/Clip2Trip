/** Short names for what the browser does: find an element, browser storage, waiting. */
import { LS_PERSON } from "./constants.js";
import { state } from "./state.js";

// ---------- Small helpers ----------
export const $ = (id) => document.getElementById(id);
export const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
export const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
export const EVERYONE = "all"; // LS_PERSON value when no person is picked: everyone's pins
export const savePerson = () => lsSet(LS_PERSON, state.person || EVERYONE);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const reducedMotion = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };
