// Le téléphone du pilote sur les pages du serveur : sa batterie (le niveau dessiné, le pourcentage, l'éclair s'il est
// branché) et, sur le réseau mobile, ses barres de signal avec la génération (4G…), comme en haut de son écran. Sur un
// Wi-Fi (le partage de connexion d'un autre téléphone, en vol) rien pour le réseau : le signal qui compte n'est pas le
// sien. Une valeur vieille de plus de 3 min dit son âge : un téléphone qui s'est tu montre sa dernière batterie.
// Script classique : deviceLine en global (carte publique, lien de suivi, alertes, back-office).
'use strict';

(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const STALE_S = 180;
  const svg = (w, h, kids) => {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('width', w); s.setAttribute('height', h); s.setAttribute('viewBox', `0 0 ${w} ${h}`);
    s.setAttribute('aria-hidden', 'true');
    s.style.verticalAlign = '-2px'; s.style.marginRight = '4px'; s.style.flex = 'none';
    for (const [tag, attrs] of kids) { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); s.append(e); }
    return s;
  };
  const span = s => (s < 5400 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`);
  const batColor = (pct, chg) => (chg ? '#1a7f3c' : pct <= 15 ? '#c8102e' : pct <= 30 ? '#d97706' : '#1a7f3c');

  /**
   * dev : `dev` d'une réponse du serveur ({ t, bat?, chg?, net?, sig?, gen? }) ; now : l'heure du serveur (s) ;
   * une ligne à mettre dans la fiche, ou null s'il n'y a rien à montrer
   */
  window.deviceLine = (dev, now, fr) => {
    if (!dev) return null;
    const T = fr
      ? { bat: 'Batterie du téléphone : {p}', chg: 'en charge', sig: 'Réseau mobile : {n} barres sur 4', ago: 'il y a {t}' }
      : { bat: 'Phone battery: {p}', chg: 'charging', sig: 'Mobile network: {n} bars out of 4', ago: '{t} ago' };
    const line = document.createElement('div');
    line.className = 'device';
    Object.assign(line.style, { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 14px', margin: '6px 0', fontSize: '14px' });
    const part = (icon, text, title) => {
      const s = document.createElement('span');
      Object.assign(s.style, { display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' });
      s.title = title; s.setAttribute('aria-label', title);
      s.append(icon, document.createTextNode(text));
      line.append(s);
    };
    if (typeof dev.bat === 'number') {
      const pct = Math.max(0, Math.min(100, dev.bat)), c = batColor(pct, dev.chg), w = Math.max(1, Math.round(16 * pct / 100));
      const icon = svg(24, 12, [
        ['rect', { x: 0.75, y: 0.75, width: 19.5, height: 10.5, rx: 2.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, opacity: 0.55 }],
        ['rect', { x: 21, y: 3.5, width: 2.5, height: 5, rx: 1, fill: 'currentColor', opacity: 0.55 }],
        ['rect', { x: 2.5, y: 2.5, width: w, height: 7, rx: 1.2, fill: c }],
      ]);
      part(icon, `${pct} %${dev.chg ? ' ⚡' : ''}`, T.bat.replace('{p}', `${pct} %${dev.chg ? ` (${T.chg})` : ''}`));
      if (!dev.chg && pct <= 15) { line.lastChild.style.color = c; line.lastChild.style.fontWeight = '600'; }
    }
    if (dev.net === 'cell' && typeof dev.sig === 'number') {
      const n = Math.max(0, Math.min(4, dev.sig)), c = n <= 1 ? '#c8102e' : n === 2 ? '#d97706' : '#1a7f3c';
      const bars = [0, 1, 2, 3].map(i => ['rect', { x: i * 5, y: 10 - (i + 1) * 2.5, width: 3.5, height: (i + 1) * 2.5 + 2, rx: 0.8, fill: i < n ? c : 'currentColor', opacity: i < n ? 1 : 0.25 }]);
      part(svg(19, 12, bars), dev.gen ?? '', T.sig.replace('{n}', n));
    }
    if (!line.childNodes.length) return null;
    const age = now - dev.t;
    if (age > STALE_S) {
      const s = document.createElement('span');
      s.style.opacity = '0.65';
      s.textContent = T.ago.replace('{t}', span(age));
      line.append(s);
    }
    return line;
  };
})();
