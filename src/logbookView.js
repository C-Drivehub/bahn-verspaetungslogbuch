// Logbook tab: summary, entries with status, deadline, note, claim copy aid and delete.
import { formatIsoDate } from './clock.js';
import {
  DEADLINE_WARNING_DAYS, STATUS, STATUS_LABEL, daysLeft, deadlineOf, isClaimable, sortEntries, summary,
} from './logbook.js';
import { delayBadge, element } from './view.js';

function deadlineNode(entry, today) {
  if (entry.status !== STATUS.open) return null;
  const left = daysLeft(entry.isoDate, today);
  const text = left < 0
    ? `Frist abgelaufen am ${formatIsoDate(deadlineOf(entry.isoDate))}`
    : `Einreichen bis ${formatIsoDate(deadlineOf(entry.isoDate))} (noch ${left} Tag${left === 1 ? '' : 'e'})`;
  const className = left < 0 ? 'tag critical' : left <= DEADLINE_WARNING_DAYS ? 'tag warn' : 'tag info';
  return element('span', className, text);
}

function entryCard(entry, today, handlers) {
  const card = element('article', 'log-entry');
  card.dataset.status = entry.status;
  const head = element('header', 'log-head');
  head.append(element('h2', null, `${formatIsoDate(entry.isoDate)} · ${entry.plannedDeparture}`));
  head.append(delayBadge(entry.delay, 'unbekannt'));
  card.append(head);
  card.append(element('p', 'route', `${entry.from} → ${entry.to}`));
  card.append(element('p', 'meta', `${entry.plannedTrains} · geplant an ${entry.plannedArrival}, tatsächlich ${entry.actualArrival} · ${entry.event}`));
  const tags = element('div', 'tags');
  if (!isClaimable(entry)) tags.append(element('span', 'tag info', 'unter 60 min – kein Anspruch mit BahnCard 100'));
  const deadline = deadlineNode(entry, today);
  if (deadline) tags.append(deadline);
  if (tags.childElementCount) card.append(tags);

  const segments = element('div', 'segments');
  segments.setAttribute('role', 'group');
  segments.setAttribute('aria-label', 'Status');
  for (const status of Object.values(STATUS)) {
    const button = element('button', `segment${entry.status === status ? ' active' : ''}`, STATUS_LABEL[status]);
    button.type = 'button';
    button.addEventListener('click', () => handlers.onStatus(entry.id, status));
    segments.append(button);
  }
  card.append(segments);

  const noteLabel = element('label', 'field', 'Notiz (z. B. Aktenzeichen)');
  const note = element('input');
  note.type = 'text';
  note.value = entry.note ?? '';
  note.addEventListener('change', () => handlers.onNote(entry.id, note.value.trim()));
  noteLabel.append(note);
  card.append(noteLabel);

  const actions = element('div', 'log-actions');
  const claim = element('button', 'btn claim-button', 'Antrag vorbereiten');
  claim.type = 'button';
  claim.addEventListener('click', () => handlers.onClaim(entry));
  const remove = element('button', 'btn', 'Löschen');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (remove.dataset.confirm) handlers.onDelete(entry.id);
    else { remove.dataset.confirm = '1'; remove.textContent = 'Wirklich löschen?'; remove.classList.add('danger'); }
  });
  actions.append(claim, remove);
  card.append(actions);
  return card;
}

export function renderLogbook(container, entries, today, handlers) {
  const stats = summary(entries, today);
  const head = element('p', 'log-summary', stats.total
    ? `${stats.total} ${stats.total === 1 ? 'Eintrag' : 'Einträge'} · ${stats.open} offen, davon ${stats.claimable} mit Anspruch (≥ 60 min)`
      + (stats.urgent ? ` · ${stats.urgent} Frist bald` : '')
    : '');
  const list = sortEntries(entries).map((entry) => entryCard(entry, today, handlers));
  container.replaceChildren(head, ...(list.length ? list
    : [element('div', 'empty', 'Noch keine Verspätungen gemerkt. Unter „Verbindung“ eine Fahrt prüfen und „Im Logbuch merken“ tippen.')]));
}
