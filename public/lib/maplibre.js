// MapLibre 6.20 (6.14 jusqu’au 29/11/2026), le moteur de carte de l'appli WS Nav, servi par le serveur lui-même (public/vendor) : avec la version 5,
// la carte en 3D clignotait juste après un déplacement sur Chrome pour PC (vu le 04/11/2026, jamais sur la 2D).
// MapLibre 6 n'existe qu'en module ES : ce module le pose en global (window.maplibregl) puis charge, dans l'ordre, les
// scripts nommés par data-load de sa balise (#boot) ; un nom qui finit par « ! » se charge en module.
// Les scripts de la page se téléchargent tous en même temps que MapLibre (preload) ; ils ne s'exécutent qu'ensuite, dans
// l'ordre : avant, chacun n'était demandé qu'une fois le précédent arrivé.
const scripts = document.getElementById('boot').dataset.load.split(/\s+/).filter(Boolean);
const VENDOR = '/vendor/maplibre-gl-6.20.0/';
for (const src of [VENDOR + 'maplibre-gl-worker.js!', ...scripts]) {
  const l = document.createElement('link');
  if (src.endsWith('!')) { l.rel = 'modulepreload'; l.href = src.slice(0, -1); } else { l.rel = 'preload'; l.as = 'script'; l.href = src; }
  document.head.append(l);
}
const maplibregl = await import(VENDOR + 'maplibre-gl.js');

// même origine : MapLibre ouvre son worker en module directement
maplibregl.setWorkerUrl(VENDOR + 'maplibre-gl-worker.js');
// MapLibre n'ouvre qu'un seul worker (sauf sur Safari) : le fond, le relief, les espaces aériens et les obstacles y
// faisaient la queue, la carte restait vide plusieurs secondes après un déplacement (le pilote, 16/12/2026 : « la carte
// rame beaucoup »). La moitié des cœurs, trois au plus
maplibregl.setWorkerCount(Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2))));
window.maplibregl = maplibregl;

const load = src => new Promise((ok, ko) => {
  const s = document.createElement('script');
  if (src.endsWith('!')) { s.type = 'module'; src = src.slice(0, -1); }
  s.src = src;
  s.async = false;
  s.onload = ok;
  s.onerror = () => ko(new Error(`script ${src}`));
  document.body.append(s);
});
for (const src of scripts) await load(src);
