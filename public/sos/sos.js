// La page publique des alertes : les pilotes qui ont dit « posé pas OK », et rien d'autre. Toutes les 15 s.
// Les noms viennent des pilotes : toujours en texte, jamais en HTML.

const fr = /^fr/i.test(navigator.language);
const T = fr
  ? { title: 'Pilotes en difficulté', warn: 'Cette page ne prévient pas les secours : en cas de danger, appelle le 112.', none: 'Aucun pilote en difficulté en ce moment.', since: 'posé pas OK il y a {t}', alt: 'altitude {a} m', maps: 'Ouvrir dans une carte', pilot: 'Pilote', down: 'Réseau coupé, nouvel essai…', legal: 'Mentions légales', privacy: 'Confidentialité' }
  : { title: 'Pilots in trouble', warn: 'This page does not alert the rescue services: in an emergency, call 112.', none: 'No pilot in trouble right now.', since: 'landed, needs help, {t} ago', alt: 'altitude {a} m', maps: 'Open in a map', pilot: 'Pilot', down: 'Network down, trying again…', legal: 'Legal notice', privacy: 'Privacy' };
const $ = id => document.getElementById(id);
$('title').textContent = T.title; $('warn').textContent = T.warn; document.title = T.title;

// les mentions légales et la politique de confidentialité de l'exploitant (LEGAL_URL, PRIVACY_URL du serveur)
fetch('/api/v1').then(r => r.json()).then(d => {
  const links = [[d.legal, T.legal], [d.privacy, T.privacy]].filter(([u]) => typeof u === 'string' && /^https:\/\//.test(u));
  if (!links.length) return;
  const p = document.createElement('p');
  p.className = 'legal';
  links.forEach(([u, t], i) => {
    if (i) p.append(' · ');
    const a = document.createElement('a');
    a.href = u; a.textContent = t; a.target = '_blank'; a.rel = 'noopener';
    p.append(a);
  });
  $('panel').append(p);
}).catch(() => { /* sans liens */ });

// le fond de carte de l'appli WS Nav, comme les autres pages (basemap.js)
const map = new maplibregl.Map({ container: 'map', style: baseStyle(), center: [6.1, 45.9], zoom: 5, maxPitch: 0, dragRotate: false, pitchWithRotate: false, touchPitch: false, pixelRatio: PIXEL_RATIO, attributionControl: { compact: true } });
addMapImages(map);
let markers = [], loaded = false, framed = false;
const span = s => (s < 90 ? Math.round(s) + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h');
const has = p => p.lat !== null && p.lon !== null;

function draw(d) {
  const list = d.pilots;
  $('empty').hidden = list.length > 0;
  $('empty').textContent = T.none;
  $('list').replaceChildren(...list.map(p => {
    const li = document.createElement('li'), name = document.createElement('b'), sub = document.createElement('small');
    name.textContent = [p.p.first, p.p.last].filter(Boolean).join(' ') || T.pilot;
    sub.textContent = [[p.p.brand, p.p.wing].filter(Boolean).join(' '), T.since.replace('{t}', span(d.now - p.t)), p.alt !== null ? T.alt.replace('{a}', Math.round(p.alt)) : ''].filter(Boolean).join(' · ');
    li.append(name, sub);
    // la batterie de son téléphone et son réseau mobile (device.js)
    const dv = deviceLine(p.dev, d.now, fr);
    if (dv) li.append(dv);
    if (has(p)) {
      const a = document.createElement('a');
      a.textContent = T.maps; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.href = `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}`;
      li.append(a);
      li.addEventListener('click', e => { if (e.target !== a) map.flyTo({ center: [p.lon, p.lat], zoom: 13 }); });
    }
    return li;
  }));
  if (!loaded) return;
  for (const m of markers) m.remove();
  markers = list.filter(has).map(p => {
    const dot = document.createElement('div');
    dot.className = 'sos-dot';
    return new maplibregl.Marker({ element: dot }).setLngLat([p.lon, p.lat]).addTo(map);
  });
  map.getSource('tracks').setData({ type: 'FeatureCollection', features: list.filter(p => p.pts.length > 1).map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: p.pts.map(f => [f[2], f[1]]) } })) });
  const spots = list.filter(has);
  if (spots.length && !framed) {
    framed = true;
    const b = new maplibregl.LngLatBounds();
    for (const p of spots) b.extend([p.lon, p.lat]);
    map.fitBounds(b, { padding: 80, maxZoom: 12, duration: 0 });
  }
}

let last = { now: 0, pilots: [] };
async function tick() {
  try {
    const r = await fetch('/api/v1/sos', { cache: 'no-store' });
    last = await r.json();
    draw(last);
  } catch { $('empty').hidden = false; $('empty').textContent = T.down; }
  setTimeout(tick, 15000);
}
map.once('style.load', () => {
  map.addSource('tracks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'tracks', type: 'line', source: 'tracks', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#c8102e', 'line-width': 3 } });
  loaded = true;
  draw(last);
});
void tick();
