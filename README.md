# Open Paragliders Network

> One live-tracking server for every paragliding app. Developers: start with the
> [integration guide](public/docs/INTEGRATION.md) and the [protocol](public/docs/PROTOCOL.md).

Un seul serveur de livetracking pour tous les logiciels de vol libre : chaque pilote envoie sa position, tous
reçoivent en direct les pilotes autour d'eux **avec leur trace**, et rien ne se perd quand le réseau coupe.
Une carte publique montre les vols du jour comme XContest Live, une carte de back-office toutes les traces en ligne.

Le direct demande un processus qui tourne en permanence (WebSocket), donc un VPS plutôt qu'un hébergement mutualisé.

## Ce qu'il fait

| | |
|---|---|
| Envoi | HTTP (`POST /api/v1/points`, par lots, gzip accepté) ou WebSocket (point par point). Renvoyer un lot déjà reçu est sans risque (doublons ignorés) : le client vide sa file seulement quand le serveur a répondu. Un arriéré après une coupure (2 h de vol) passe en un envoi. |
| Réception | WebSocket poussé toutes les `every` s (1 s au plus vite, 3 s par défaut), ou HTTP (`GET /api/v1/live`). Un pilote vu pour la première fois arrive **avec sa trace** (10 min par défaut) ; ensuite seulement les points nouveaux. |
| Coupures | Chaque mise à jour porte un curseur (`seq`). Reconnecté avec `since`, le client reçoit exactement ce qu'il a manqué. Les points envoyés en retard par un pilote revenu dans le réseau sont transmis aussi et comblent sa trace chez tous. Liaison muette détectée des deux côtés (ping). |
| Pilotes | Prénom, nom, voile, type d'aéronef, logiciel : visibles des autres. Pas de compte : l'appareil choisit un identifiant et un secret, réservés au premier envoi. « Oublie-moi » efface tout. |
| Historique | 72 h, puis effacé. Base bornée (`MAX_DB_MB`) et place libre gardée sur le disque (`MIN_FREE_DISK_MB`) : au-delà, les plus vieux points sont réécrits (la place libérée sert aux suivants, le fichier ne grossit plus). |
| Carte publique | `/` : les pilotes du jour, comme XContest Live, sans appli ni clé. Pour chacun son dernier vol de la journée (jour solaire là où il est), sa distance libre, le triangle FAI ou plat qu'il ferait s'il bouclait ; recherche, tri, groupes de pilotes quand ils sont trop serrés, traces des autres sur demande. Un pilote choisi montre tout son dernier vol, ses points XContest ou CFD (au choix) et les cercles où il doit revenir pour boucler son triangle (XContest : 20 % et 5 % pour le ×1,6 ; CFD : 5 % ou 3 km). À plat seulement, sans 3D ni inclinaison. Un pilote qui dit `public: false` n'y est pas. |
| Espaces aériens | Sur la carte publique et le lien de suivi, à partir du zoom 8 : les zones d'openAIP (fichiers OpenAIR par pays), que le serveur va chercher lui-même (openAIP n'envoie pas d'en-tête CORS), garde dans `DATA_DIR/airspaces/` et redemande une fois par jour, après 05:00 UTC (`If-Modified-Since`). Les pages lisent `GET /api/v1/airspaces?bbox=ouest,sud,est,nord` (sans clé, 8° de côté au plus, gzip, gardé 10 min par le navigateur) : un `FeatureCollection` de polygones, coordonnées à 5 décimales, avec pour chaque zone `name`, `cls` (classe), `type`, `kind` (`r` réglementée / dangereuse / interdite, `c` CTR / TMA / CTA, `o` les autres), `lower` / `upper` (texte : `GND`, `UNL`, `FL65`, `3000 ft AMSL`, `1000 ft AGL`), `lowerM` / `upperM` (m, `null` si illisible ou illimité), `lowerRef` / `upperRef` (`GND`, `MSL`, `AGL`, `STD`, `UNL`), `act` (fenêtres d'activation `début/fin` en s UTC, séparées par des virgules) et `notam` (activée par NOTAM). Les pays d'une vue viennent d'une table de boîtes (`src/airspaces.ts`) ; ni FIR, ni secteurs d'information (SIV), ni routes, ni zones au-dessus du FL195, ni zones dont l'activation est passée. Pas pour les logiciels de vol : ce n'est pas le protocole. `countries` dit l'état de chaque pays de la vue (`ok`, `old` pas relu à temps, `none` rien de publié, `failed` pas chargé) ; les ZSM sont celles de SpotAiR – FFVL quand `ZSM_SOURCE` est réglé (`zsm`). |
| NOTAM | Sur les mêmes cartes, à partir du zoom 8,5, quand `NOTAM_KEYS` est réglé : `GET /api/v1/notams?bbox=ouest,sud,est,nord` (6° × 4° au plus, sans clé) lit la réserve du relais `/data/notam` (SOFIA-Briefing, SIA, Licence Ouverte 2.0), avec un budget à part pour que les logiciels en vol passent avant. Rend les zones des NOTAM (`features`, avec leur texte `nt`), ce qu'ils changent aux zones « activées par NOTAM » d'openAIP (`zones`), les NOTAM sans tracé (`texts`), les cases de la vue sans réponse (`missing`) et l'heure de chaque réponse (`cells`). La pastille en haut à gauche de la carte (`public/lib/airnotice.js`) dit ce qui manque, d'où et de quand viennent les données. |
| Vols | Une trace est découpée en vols (arrêt au sol, trou dans la trace) : plusieurs vols le même jour ne font pas un seul trait (`public/lib/flights.js`). Distances et triangles dans `public/lib/xc.js`, le même code pour le serveur et les pages. |
| Lien de suivi | Un lien par pilote (`/p/<jeton>`), permanent, à partager aux proches : une carte en direct de ce seul pilote, avec tout ce que le serveur garde (72 h) découpé en vols et la distance de chacun, à plat, sans appli ni compte. Le pilote peut le régénérer : l'ancien cesse de marcher tout de suite. Le jeton est tiré par l'appareil, le serveur n'en garde que l'empreinte. |
| SOS | Un pilote posé qui a besoin d'aide le signale (`POST /api/v1/status`) : son nom et sa position s'affichent sur la page publique `/sos`, visible de tous sans appli ni compte, et partent aussitôt aux logiciels abonnés à sa zone, même s'il n'envoie plus de points, et à ceux qui s'y abonnent plus tard. « Posé OK » retire l'alerte, sinon elle dure 72 h au plus. C'est de l'entraide entre pilotes : ça ne prévient pas les secours. |
| Back-office | `/admin/` : carte MapLibre de toutes les traces, avec le fond Naturel de WS Nav (couleurs vues d’avion, ombrage « Lisible » du relief, courbes de niveau) et le relief en 3D où les pilotes et leurs traces sont à leur altitude réelle (bouton 2D / 3D), période de 30 min à 72 h ou personnalisée, suivi en direct, recherche (nom, voile, logiciel, appareil), filtres type / vu depuis / altitude, couleur par pilote ou par altitude, fiche pilote, trace complète, export GPX, blocage, effacement, retrait d'une alerte ; état de la base et du disque. Accès en lecture (⚙ › Accès en lecture) : un code par organisme (une fédération…), qui ouvre la même carte avec les vols de l'historique, pilotes cachés de la carte publique compris, sans points au sol, appareils, pilotes bloqués ni action. |
| Autres logiciels | Doc publique servie par le serveur (`/docs/` : [guide d'intégration](public/docs/INTEGRATION.md), [protocole](public/docs/PROTOCOL.md), [client d'exemple](public/docs/example.mjs)), GeoJSON (`/api/v1/live.geojson`), et **compatibilité LiveTrack24** : XCSoar, LK8000… envoient sans changement en réglant l'adresse du serveur. |

Technique : Node.js 24, TypeScript exécuté tel quel (sans compilation), SQLite intégré à Node (`node:sqlite`, mode
WAL), une seule dépendance (`ws`). Un processus tient des milliers de pilotes : la fenêtre du direct (1 h) est en
mémoire, la base ne sert qu'à l'historique et au redémarrage.

Sécurité : voir [SECURITY.md](SECURITY.md).

## Lancer

```bash
npm install
ADMIN_TOKEN=un-mot-de-passe npm run dev     # http://localhost:8080/admin/
npm run sim -- http://localhost:8080 12      # 12 pilotes simulés autour d'Annecy, avec des coupures réseau
npm run check                                # types + tests
```

**Essayer avec un téléphone, sur le même réseau ou non** : `npm run local`. Lance le serveur et un tunnel Cloudflare
gratuit et sans compte (`winget install Cloudflare.cloudflared`), puis affiche l'adresse à coller dans l'appli, avec
la clé, et le mot de passe du back-office (aussi dans `data/local.txt`). Clé et mot de passe sont gardés d'un lancement
à l'autre ; l'adresse du tunnel change à chaque fois, donc les liens de suivi aussi : pour l'essai seulement.

## Configuration (variables d'environnement)

| Variable | Défaut | |
|---|---|---|
| `PORT`, `HOST` | `8080`, `0.0.0.0` | |
| `DATA_DIR` | `./data` | dossier de la base `live.db` |
| `APP_KEYS` | vide | clés fixes : `wsnav:clé1,xcsoar:clé2`. Les autres se créent au back-office (⚙). **Aucune clé nulle part = serveur ouvert à tous** (développement) |
| `ADMIN_TOKEN` | vide | mot de passe du back-office ; vide = fermé |
| `CONTACT` | vide | où demander une clé de logiciel, public dans `GET /api/v1` |
| `RETENTION_HOURS` | `72` | historique gardé |
| `MAX_DB_MB` | `2048` | place maximale des points |
| `MIN_FREE_DISK_MB` | `500` | place libre gardée sur le disque |
| `LIVE_WINDOW_MIN` | `60` | trace gardée en mémoire ; reprise possible après une coupure de moins de cette durée |
| `PUSH_EVERY` / `MIN_PUSH_EVERY` | `3` / `1` | période d'envoi aux abonnés par défaut / la plus courte permise (s) |
| `DEFAULT_TRAIL_S` | `600` | trace envoyée avec un pilote nouveau (s) |
| `LT24` | `1` | compatibilité LiveTrack24 |
| `TRUST_PROXY` | `0` | `1` derrière Caddy / nginx (IP du client dans `X-Forwarded-For`) |
| `PILOT_TTL_DAYS` | `90` | un pilote sans aucun point depuis ce délai est oublié |
| `RATE_HTTP_PER_MIN`, `MAX_WS_PER_IP`, `MAX_BATCH` | `600`, `20`, `5000` | limites |
| `RATE_NEW_DEVICE_PER_MIN`, `MAX_WS_PER_MIN` | `20`, `600` | appareils nouveaux par IP, messages WebSocket par connexion |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | vides | clés des notifications d'un lien de suivi (Web Push, base64url) ; vides = tirées au premier démarrage et gardées dans la base. Les changer coupe tous les abonnés |
| `PRIVACY_URL` | vide | politique de confidentialité de l'exploitant (`https://…`), liée par la barre des notifications d'un lien de suivi (ce qu'un proche accepte en les activant), par « À propos » de la carte publique et par la page des alertes ; publique dans `GET /api/v1` |
| `LEGAL_URL` | vide | mentions légales de l'exploitant (`https://…` : qui publie les pages publiques, son hébergeur), liées par « À propos » de la carte publique et par la page des alertes ; publique dans `GET /api/v1`. En France, une carte publique qui montre des pilotes nommés les demande (LCEN, art. 1-1) |
| `OBSTACLES_URL` | paquets de WeSoar | obstacles aériens dessinés sur la carte publique (lignes électriques, câbles, antennes, éoliennes) : l'adresse `https://…/` des paquets par carré de 1° de WS Nav (`index.json`, `45_6.json`, `ch/` pour l'OFAC) ; absent = `https://nav.wesoar.fr/obstacles/cells/`, `off` = aucun. Publique dans `GET /api/v1` (`obstacles`) |
| `SITES_URL` | paquets de WeSoar | décollages et atterrissages de vol libre (OpenStreetMap) dessinés sur la carte publique et le lien de suivi, comme dans l'appli WS Nav : l'adresse `https://…/` des paquets par carré de 1° (`index.json`, `45_6.json`) ; absent = `https://nav.wesoar.fr/sites/cells/` (un serveur qui les sert lui-même avec `PACKS_DIR` met `https://<son adresse>/data/sites/`), `off` = aucun. Publique dans `GET /api/v1` (`sites`) |
| `STATIONS_WINDSMOBI` | non | `1` : les balises météo de winds.mobi (FFVL, OpenWindMap / Pioupiou, Holfuy, MeteoSuisse, SLF, METAR…) sur la carte publique et le lien de suivi, lues par le serveur et gardées 3 min par endroit (`GET /api/v1/stations`). Seulement avec l'accord de winds.mobi |
| `STATIONS_URL` | aucun | un serveur de balises au format de winds.mobi, sa clé dans l'adresse (`https://…/stations.php?key=…`) : le serveur la lui envoie dans l'en-tête `X-WSNav-Key`, jamais aux pages. Mêlé à winds.mobi, une même balise gardée une fois |
| `WIND_URL` | aucun | le vent prévu de la carte publique (bouton sous le zoom, particules) : le serveur de vent de WS Nav, sa clé dans l'adresse (`https://…/wind.php?key=…`). Lu par le serveur, qui lui envoie la clé dans l'en-tête `X-WSNav-Key`, jamais aux pages ; 24 Mo de cases gardées en mémoire au plus (`GET /api/v1/wind`). `GET /api/v1` dit `wind: true` quand il est servi |
| `AIRSPACES_URL` | exports d'openAIP | où le serveur lit les espaces aériens de ses cartes (`fr_asp_v2.txt`… par pays, OpenAIR v2) ; absent = `https://storage.openaip.net/openaip-system-exports/`, `off` = aucun. Seul le serveur s'y connecte (rien à ajouter à la CSP des pages). `GET /api/v1` dit `airspaces: true` quand ils sont servis |
| `VAPID_SUBJECT` | `CONTACT` | qui joindre pour les services de notification (`mailto:…` ou `https://…`) ; sans lui ni `CONTACT` : l'adresse du serveur |

## Déployer (VPS)

Un petit VPS suffit (1 vCPU, 1–2 Go de RAM, 20 Go de disque), sous Debian par exemple, avec un sous-domaine
(enregistrement A/AAAA vers le VPS).

**Docker (conseillé)** — Caddy devant, HTTPS automatique :

```bash
git clone https://github.com/wesoar-fr/open-paragliders-network.git && cd open-paragliders-network
cp deploy/.env.example deploy/.env      # domaine, APP_KEYS (openssl rand -hex 24), ADMIN_TOKEN (openssl rand -base64 32)
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Mise à jour : `git pull && docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build`. Les
clients WebSocket se reconnectent seuls avec leur curseur ; au redémarrage, la mémoire du direct est rechargée depuis
la base (les clients reçoivent une image complète, `reset`).

**Sans Docker** : Node 24, `deploy/open-paragliders-network.service` (systemd) et Caddy (`deploy/Caddyfile`, remplacer `live:8080`
par `127.0.0.1:8080`) ou nginx avec `proxy_read_timeout 1h` et les en-têtes `Upgrade` / `Connection`.

Sauvegarde : inutile pour un historique de 72 h ; la base se reconstruit avec les envois suivants. Les identifiants
d'appareils réservés sont dans la même base.

## Brancher un logiciel

- **WS Nav** : Menu › Trafic & live › Open Paragliders Network › Adresse du serveur (`https://…/?key=…`), ou au build
  (`VITE_LIVE_SERVER`), voir le dépôt `ws-nav`.
- **XCSoar / LK8000** : suivi LiveTrack24, serveur = le nom de domaine, utilisateur et mot de passe au choix (réservés
  au premier usage).
- **Tout autre logiciel** : `https://<serveur>/docs/` (en anglais, pour les développeurs d'autres apps).

## Organisation

```
src/config.ts    variables d'environnement
src/fix.ts       point : validation, format compact, zones
src/profile.ts   profil du pilote
src/store.ts     SQLite : pilotes, points (anneau 72 h / place), sessions LiveTrack24
src/live.ts      mémoire du direct : traces récentes, journal, curseurs, mises à jour par abonné
src/service.ts   appareils et secrets, envoi, oubli, bannissements, entretien chaque minute
src/daymap.ts    carte publique : dernier vol du jour de chaque pilote, distances recalculées en tâche de fond
src/apps.ts      logiciels autorisés : clés créées, renouvelées, révoquées au back-office
src/readers.ts   accès en lecture au back-office : un code par organisme
src/http.ts      API HTTP, back-office, fichiers
src/openair.ts   lecture des fichiers OpenAIR (zones, arcs, cercles, limites)
src/airspaces.ts espaces aériens des cartes : pays d'une vue, fichiers d'openAIP gardés, GeoJSON d'une vue
src/wind.ts      vent prévu de la carte publique : index et cases du serveur de vent, gardés
src/ws.ts        WebSocket
src/lt24.ts      LiveTrack24
public/live/     carte publique du jour (servie à /)
public/admin/    carte du back-office
public/lib/      partagé : basemap.js (fond et relief), ground-worker.js (le fond fait en images, gardées par le navigateur), air3d.js (pilotes en l'air en 3D), xc.js (distances, triangles,
                 points XContest / CFD), flights.js (découpage en vols), obstacles.js, sites.js, stations.js et airspaces.js
                 (obstacles, décollages et atterrissages, balises météo, espaces aériens), wind.js (vent prévu en particules, carte publique), ground.js (hauteur du sol sous un pilote) ; xc.js et flights.js servent aussi au serveur
public/track/    page d'un lien de suivi
public/sos/      page publique des SOS
public/docs/     doc des développeurs, servie à /docs/
test/            tests (node --test)
tools/simulate.ts pilotes simulés
tools/local.ts   essai depuis ce PC avec un tunnel
```

## Licence

Code de WeSoar, écrit par Alexandre Pereira, ouvert sous licence [ISC](LICENSE) : chacun peut l'utiliser, le modifier,
l'héberger et le redistribuer, en gardant la mention de copyright et le texte de la licence. La documentation des
développeurs et son exemple (`public/docs/`) sont sous la même licence.

MapLibre GL JS, servi depuis `public/vendor/maplibre-gl-6.14.0/`, reste sous sa licence BSD à 3 clauses (`LICENSE.txt`
du même dossier). Le fond de carte est celui de l'appli WS Nav, servi par nav.wesoar.fr/maps (tuiles Protomaps, données © contributeurs
OpenStreetMap, ODbL) et le relief de Mapterhorn (données ouvertes de chaque pays, Copernicus GLO-30 ailleurs) : leurs mentions sont affichées sur chaque carte. Les obstacles, décollages et atterrissages des cartes viennent
d'OpenStreetMap (ODbL) et, en Suisse, de l'OFAC (données ouvertes, source citée sur la carte). Les espaces aériens
viennent d'openAIP (© openAIP / Garrecht Avionik GmbH, CC BY-NC 4.0, montrés gratuitement avec leur accord écrit) :
« Espaces aériens © openAIP (CC BY-NC 4.0) » est affiché sur chaque carte qui les montre, et ils ne doivent jamais
être vendus ni servir à un service payant.
