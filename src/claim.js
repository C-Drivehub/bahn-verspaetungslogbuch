// Personal data for refund claims (stored only on this device) and the copy aid:
// all fields of a journey + personal data as label/value rows to paste into the DB passenger rights form.
import { formatMinuteOfDay, formatIsoDate, shiftIsoDate } from './clock.js';
import { MINUTES_PER_DAY } from './config.js';

export const PROFILE_STORAGE_KEY = 'bvl.profile';
export const PROFILE_FIELDS = ['firstName', 'lastName', 'birthDate', 'bahncardNumber', 'iban'];
const BAHNCARD_DIGITS = 16;
const IBAN_MOD = 97n;
const IBAN_PATTERN = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;
const LETTER_OFFSET = 55; // 'A' (65) → 10
const IBAN_GROUP = 4;

export const compactIban = (iban) => String(iban ?? '').replace(/\s+/g, '').toUpperCase();
export const formatIban = (iban) => compactIban(iban).replace(new RegExp(`(.{${IBAN_GROUP}})`, 'g'), '$1 ').trim();

/** ISO 13616 check: move first 4 chars to the end, letters → numbers, mod 97 must be 1. */
export function isValidIban(iban) {
  const compact = compactIban(iban);
  if (!IBAN_PATTERN.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  const digits = rearranged.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - LETTER_OFFSET));
  return BigInt(digits) % IBAN_MOD === 1n;
}

export const compactBahncard = (number) => String(number ?? '').replace(/\D+/g, '');
export const isValidBahncard = (number) => compactBahncard(number).length === BAHNCARD_DIGITS;

export function loadProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_STORAGE_KEY) ?? '{}');
    return Object.fromEntries(PROFILE_FIELDS.map((field) => [field, String(raw[field] ?? '')]));
  } catch {
    return Object.fromEntries(PROFILE_FIELDS.map((field) => [field, '']));
  }
}

export function saveProfile(profile) {
  try { localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile)); } catch { /* storage unavailable */ }
}

/** Problems found in the profile (empty list = fine). */
export function profileWarnings(profile) {
  const warnings = [];
  if (profile.iban && !isValidIban(profile.iban)) warnings.push('IBAN ist ungültig (Prüfziffer passt nicht).');
  if (profile.bahncardNumber && !isValidBahncard(profile.bahncardNumber)) warnings.push(`BahnCard-Nummer sollte ${BAHNCARD_DIGITS} Ziffern haben.`);
  return warnings;
}

/** Wall-clock text for minutes relative to the search date (with calendar date if another day). */
function clockOn(isoDate, minutes) {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return 'unbekannt';
  const dayOffset = Math.floor(minutes / MINUTES_PER_DAY);
  const time = formatMinuteOfDay(minutes);
  return dayOffset === 0 ? time : `${formatIsoDate(shiftIsoDate(isoDate, dayOffset))} ${time}`;
}

const trainLabel = (net, leg) => [net.runs[leg.run].trainType, net.runs[leg.run].trainNumber].filter(Boolean).join(' ');

function eventText(net, check) {
  const { breakPoint } = check;
  if (!breakPoint) return check.delay > 0 ? 'Verspätung' : 'keine Verspätung';
  const station = net.groups[breakPoint.group].name;
  return {
    canceled: `Zugausfall ab ${station}`,
    missed: `Anschluss in ${station} verpasst`,
    endedEarly: `Zug endete vorzeitig in ${station}`,
  }[breakPoint.reason] ?? 'Störung';
}

/** Journey part of the claim (no personal data) – also stored as snapshot in the logbook. */
export function journeyRows(net, check, isoDate) {
  const { journey } = check;
  const firstLeg = journey.legs[0];
  const lastLeg = journey.legs.at(-1);
  const takenOnward = check.chosen === null || check.chosen === undefined ? [] : check.continuations[check.chosen].legs;
  const rows = [
    ['Reisedatum', formatIsoDate(isoDate)],
    ['Startbahnhof', net.stations[net.depStation[firstLeg.enter]]?.name ?? ''],
    ['Zielbahnhof', net.stations[net.arrStation[lastLeg.exit]]?.name ?? ''],
    ['Geplante Abfahrt', clockOn(isoDate, journey.departure)],
    ['Geplante Ankunft', clockOn(isoDate, check.plannedArrival)],
    ['Tatsächliche Ankunft', clockOn(isoDate, check.actualArrival)],
    ['Verspätung am Ziel', check.delay === null ? 'unbekannt' : `${check.delay} min`],
    ['Geplante Züge', journey.legs.map((leg) => trainLabel(net, leg)).join(', ')],
    ['Tatsächlich gefahren (Weiterfahrt)', takenOnward.map((leg) => trainLabel(net, leg)).join(', ') || '–'],
    ['Ereignis', eventText(net, check)],
  ];
  return rows.map(([label, value]) => ({ label, value: value ?? '' }));
}

/** Personal part of the claim, taken from the profile at the moment of copying. */
export function personalRows(profile) {
  const rows = [
    ['Fahrkarte', 'BahnCard 100'],
    ['BahnCard-Nummer', compactBahncard(profile.bahncardNumber)],
    ['Vorname', profile.firstName],
    ['Nachname', profile.lastName],
    ['Geburtsdatum', profile.birthDate ? formatIsoDate(profile.birthDate) : ''],
    ['IBAN', formatIban(profile.iban)],
    ['Kontoinhaber', [profile.firstName, profile.lastName].filter(Boolean).join(' ')],
  ];
  return rows.map(([label, value]) => ({ label, value: value ?? '' }));
}

/** @returns rows [{label, value}] in the order of the DB form: journey first, then personal data. */
export function claimRows(net, check, { isoDate, profile }) {
  return [...journeyRows(net, check, isoDate), ...personalRows(profile)];
}

export const rowsAsText = (rows) => rows.map((row) => `${row.label}: ${row.value}`).join('\n');
