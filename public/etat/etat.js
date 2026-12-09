// La page /etat/ : l'état des données servies sous /data/ (GET /data/status), relu chaque minute. Texte seulement, jamais de HTML venu du serveur.
'use strict';
(() => {
  const D = 24 * 3600e3;
  const fmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
  const day = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
  const when = iso => (iso ? fmt.format(new Date(iso)) : 'jamais');
  const ago = iso => {
    if (!iso) return 'jamais';
    const s = (Date.now() - Date.parse(iso)) / 1000;
    const t = s < 90 ? 'à l’instant' : s < 5400 ? `il y a ${Math.round(s / 60)} min` : s < 2 * 86400 ? `il y a ${Math.round(s / 3600)} h` : `il y a ${Math.round(s / 86400)} jours`;
    return `${when(iso)} (${t})`;
  };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  /** une carte : titre, état (ok, warn, bad, off) et lignes [libellé, valeur] */
  function card(title, level, label, rows) {
    const c = el('section', 'card ' + level);
    const h = el('h2'); h.append(el('span', 'dot'), el('span', '', title), el('span', 'state', label));
    const dl = el('dl');
    for (const [k, v] of rows) if (v !== undefined && v !== null && v !== '') dl.append(el('dt', '', k), el('dd', '', String(v)));
    c.append(h, dl);
    return c;
  }

  function packCard(title, p, build, maxDays, area = true) {
    if (!p) return card(title, build && build.running ? 'warn' : 'bad', build && build.running ? 'en construction' : 'absents', [
      ['Construction', build ? (build.running ? 'en cours' : `dernier essai ${ago(build.lastTry)}`) : undefined],
    ]);
    const old = p.date && Date.now() - Date.parse(p.date) > maxDays * D;
    return card(title, old ? 'warn' : 'ok', old ? 'anciens' : 'à jour', [
      ['Données du', p.date ? day.format(new Date(p.date)) : '?'],
      ['Carrés de 1°', p.squares.toLocaleString('fr-FR') + (!area ? '' : p.world ? ' (monde entier)' : ' (une partie du monde)')],
      ['Publiés', ago(p.published)],
    ]);
  }

  function render(s) {
    const cards = [];
    const pk = s.packs, b = pk && pk.build;
    if (!pk) cards.push(card('Obstacles et sites', 'off', 'non servis ici', []));
    else {
      cards.push(packCard('Obstacles (OpenStreetMap)', pk.obstacles, b, 40));
      cards.push(packCard('Obstacles de Suisse (OFAC)', pk.switzerland, b, 40, false));
      cards.push(packCard('Décollages et atterrissages', pk.sites, b, 40));
      if (b) {
        const failed = !b.running && b.lastCode !== null && b.lastCode !== 0;
        cards.push(card('Construction des obstacles', b.running ? 'warn' : failed ? 'bad' : 'ok', b.running ? 'en cours' : failed ? 'échec' : 'ok', [
          ['Fréquence', 'le premier lundi du mois'],
          ['Dernière réussie', ago(b.lastOk)],
          ['Dernier essai', ago(b.lastTry) + (failed ? ` — échec (code ${b.lastCode}), nouvel essai 6 h après` : '')],
          ['Prochaine', when(b.next)],
        ]));
      }
    }
    const a = s.airspace;
    if (!a) cards.push(card('Espaces aériens (openAIP)', 'off', 'non copiés ici', []));
    else {
      const level = a.present < a.countries * 0.9 ? 'bad' : a.failing.length || a.missing.length ? 'warn' : 'ok';
      cards.push(card('Espaces aériens (openAIP)', level, level === 'ok' ? 'à jour' : level === 'warn' ? 'à surveiller' : 'incomplets', [
        ['Pays copiés', `${a.present} sur ${a.countries}`],
        ['Rotation', `chaque pays relu tous les ${a.everyDays} jours, ${a.perDay} par jour`],
        ['Dernier changement chez openAIP', when(a.newestVersion)],
        ['Pays relu le plus ancien', ago(a.oldestCheck)],
        ['Dernière lecture', a.lastRun ? `${ago(a.lastRun.at)} : ${a.lastRun.got} mis à jour, ${a.lastRun.same} inchangés, ${a.lastRun.bad} en échec` : 'jamais'],
        ['En échec', a.failing.join(', ')],
        ['Sans copie', a.missing.join(', ')],
        ['Prochains', a.next.map(n => `${n.country} (${n.due ? day.format(new Date(n.due)) : 'dès que possible'})`).join(', ')],
      ]));
    }
    const n = s.notam;
    if (!n) cards.push(card('NOTAM (SOFIA)', 'off', 'non relayés ici', []));
    else cards.push(card('NOTAM (SOFIA)', n.ok ? (n.failing ? 'warn' : 'ok') : 'bad', n.ok ? (n.failing ? 'un échec récent' : 'ok') : 'SOFIA ne répond pas', [
      ['Dernière réponse de SOFIA', ago(n.lastOk)],
      ['Zones gardées (1 h)', n.areasCached],
      ['Dernier échec', n.failedAt ? `${ago(n.failedAt)}${n.failing ? ' — ' + n.failing : ''}` : undefined],
    ]));
    const z = s.zsm;
    if (!z) cards.push(card('ZSM (SpotAiR – FFVL)', 'off', 'non relayées ici', []));
    else {
      // lues à la demande d'une appli, au plus une fois par jour : pas lues depuis longtemps = personne ne les a demandées
      cards.push(card('ZSM (SpotAiR – FFVL)', z.failing ? 'bad' : 'ok', z.failing ? 'en échec' : z.fetchedAt ? 'ok' : 'pas encore demandées', [
        ['Lues', ago(z.fetchedAt) + ' (à la demande d’une appli, une fois par jour au plus)'],
        ['Zones', z.zones],
        ['Dernier échec', z.failedAt ? `${ago(z.failedAt)}${z.failing ? ' — ' + z.failing : ''}` : undefined],
      ]));
    }
    document.getElementById('cards').replaceChildren(...cards);
    document.getElementById('when').textContent = `Lu ${when(s.now)}, relu chaque minute.`;
  }

  async function load() {
    try {
      const r = await fetch('/data/status', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status === 404 ? 'ce serveur ne sert pas de données' : `erreur ${r.status}`);
      render(await r.json());
    } catch (e) {
      document.getElementById('when').textContent = `Impossible de lire l’état : ${e.message}`;
    }
  }
  load();
  setInterval(load, 60e3);
})();
