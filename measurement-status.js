export const MAX_MEASUREMENT_AGE = 6 * 60 * 60 * 1000;

export function measurementFreshness(timestamp, now = Date.now()) {
  const stamp = Number(timestamp);
  if (!Number.isFinite(stamp) || stamp <= 0) return { state: 'missing', age: 0 };
  if (stamp > now + 5 * 60 * 1000) return { state: 'invalid', age: 0 };
  const age = Math.max(0, now - stamp);
  return { state: age > MAX_MEASUREMENT_AGE ? 'stale' : 'fresh', age };
}

function formatted(timestamp) {
  return new Date(Number(timestamp)).toLocaleString('hu-HU', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
}

export function refreshMeasurementStatus(card, now = Date.now()) {
  const badge = card.querySelector('[data-last-update]');
  if (!badge) return;
  const timestamp = Number(badge.dataset.timestamp);
  const { state, age } = measurementFreshness(timestamp, now);
  const fresh = state === 'fresh';
  const known = card.dataset.level !== 'unknown';
  const condition = card.dataset.condition;
  card.dataset.freshness = state;
  card.classList.toggle('measurement-stale', !fresh);
  card.classList.toggle('needs-attention', fresh && known && ['low', 'high'].includes(condition));

  const ageLabel = age >= 86400000 ? `${Math.floor(age / 86400000)} napja` : `${Math.floor(age / 3600000)} órája`;
  badge.textContent = state === 'missing' ? 'Még nincs mérési időpont'
    : state === 'invalid' ? 'A mérés időpontja hibás'
    : `Utolsó mérés: ${formatted(timestamp)}${fresh ? '' : ` · ${ageLabel}`}`;
  badge.classList.toggle('has-data', state === 'fresh' || state === 'stale');
  const caption = card.querySelector('.gauge-caption small');
  if (caption) caption.textContent = fresh ? 'Szenzormérés' : state === 'stale' ? 'Régi mérés' : 'Nincs friss mérés';
  const title = card.querySelector('.care-state > span');
  const value = card.querySelector('.care-value');
  if (title) title.textContent = fresh ? 'Állapot a kiválasztott vízigény alapján' : 'Friss mérés szükséges az értékeléshez';
  if (value) value.textContent = state === 'stale' ? 'Aktuális állapot nem ismert'
    : state === 'invalid' ? 'Nem értékelhető mérés'
    : !fresh || !known ? 'Mérésre vár'
    : condition === 'low' ? 'Alacsony talajnedvesség'
    : condition === 'high' ? 'Magas talajnedvesség' : 'Megfelelő';

  const hint = card.querySelector('.measurement-guidance');
  if (hint) {
    hint.hidden = fresh || state === 'missing';
    const connected = measurementFreshness(card.dataset.lastSeen, now).state === 'fresh';
    hint.querySelector('span').textContent = connected
      ? 'A tartó nemrég kapcsolódott, de friss mérés nem érkezett. Ellenőrizd az eszköz mérését és beállításait.'
      : 'Nem érkezik friss adat a tartótól. Ellenőrizd a tápellátást és a Wi-Fi-kapcsolatot.';
  }
}
