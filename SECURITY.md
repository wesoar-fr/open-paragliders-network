# Security

Open Paragliders Network carries pilots' live positions and names. If you find a vulnerability, please report it
privately through [GitHub's private reporting](https://github.com/wesoar-fr/open-paragliders-network/security/advisories/new)
rather than in a public issue. Please do not test against a server you do not operate.

## What the server does

- **Application keys** are stored as SHA-256 hashes, shown once at creation, and can be rotated or revoked from the
  back-office: open connections of a revoked application are closed at once.
- **Tracking links**: the token is drawn by the device and only its hash is stored. A new link kills the old one at once.
- **Notifications of a tracking link** (Web Push): a subscription is tied to the link's hash, so a new link or « forget »
  drops every subscriber at once. Messages are encrypted for the subscribed browser (RFC 8291) and never carry the
  token. The server only sends to the browsers' push services (an allow-list of hosts): a link holder cannot make it
  call any other address. The VAPID key pair is drawn once and kept in the database unless set in the environment.
- **SOS** (« needs help ») is public on purpose: `/sos` and `GET /api/v1/sos` need no key. They show the name, wing,
  position and recent track of pilots in `sos`, with no device, pilot id or app name, and nothing about other pilots.
- **Public map** (`/`, `GET /api/v1/map`) is public on purpose, like XContest Live: name, wing, type, position and the
  last flight of the day of each pilot, with no device, pilot secret, app or ids. A pilot whose profile says
  `public: false` is not on it; blocked pilots never are. The answer is the same for everyone for 3 s.
- **Read-only back-office access** (one code per organisation, e.g. a federation): created, rotated and revoked from
  the back-office like application keys (hash only, shown once; a revoked code's open pages are closed at once). With it
  the back-office map shows flights of the whole history, pilots off the public map included, but never ground fixes,
  device ids or blocked pilots, and no action: every other back-office route answers 403. Its requests are counted.
- **Banned devices** stay banned after their data is erased. A banned pilot can still erase their data.
- **Limits**: requests, device creation and WebSocket messages per client; failed back-office logins per client and in
  total; request size, decompressed size and connection count.
- **Behind a proxy**, the client address is the last entry of `X-Forwarded-For`, the one the proxy wrote: the first
  ones are chosen by the client. Set `TRUST_PROXY=1` only behind a proxy you control.
- **Pages** are served with a Content-Security-Policy, and third-party scripts with Subresource Integrity. Names come
  from pilots and are never inserted as HTML.
- **Back-office actions** are recorded in a journal, kept 30 days.
- **No IP address is stored on disk**, except in that journal. IP bans last 24 h and live in memory.

## What it does not do

- It is not a rescue service: an SOS is shown to other pilots and on a public page, and notified only to the people who
  asked for it on the pilot's tracking link. Push services can be late or drop a message.
- Pilots are identified by their device, not by a verified identity: a name is what the pilot typed, and an SOS can be
  false.
- The LiveTrack24 compatibility has no application key, because that protocol has none: it can be turned off (`LT24=0`).
- A banned person can come back on a new device: revoke the application, or ban the address for 24 h, knowing that a
  mobile operator shares one address between many people.
