// Station name suggestions for the search fields (groups = physical stations).
import { STATION_SUGGESTIONS } from './config.js';

const normalise = (text) => String(text ?? '').toLowerCase()
  .replace(/hauptbahnhof/g, 'hbf').replace(/[^a-z0-9äöüß]+/g, ' ').trim();

/** Best matches: name starts with the query first, then word starts, then contains; larger stations first. */
export function suggestStations(groups, query, limit = STATION_SUGGESTIONS) {
  const wanted = normalise(query);
  if (!wanted) return [];
  const scored = [];
  for (const group of groups) {
    const names = [group.name, ...group.aliases].map(normalise);
    let score = 0;
    for (const name of names) {
      if (name.startsWith(wanted)) score = Math.max(score, 3);
      else if (name.split(' ').some((word) => word.startsWith(wanted))) score = Math.max(score, 2);
      else if (name.includes(wanted)) score = Math.max(score, 1);
    }
    if (score) scored.push({ group, score });
  }
  scored.sort((a, b) => b.score - a.score || b.group.weight - a.group.weight || a.group.name.localeCompare(b.group.name));
  return scored.slice(0, limit).map((entry) => entry.group);
}
