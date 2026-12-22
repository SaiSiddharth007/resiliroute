# ResiliRoute

**Disaster-resilient, terrain-aware routing for India's North Eastern Region.**

**Live app: https://resiliroute-ner.vercel.app** — no sign-up. Open it, pick a start and destination, and drive.

## What it does

- **Plan resilient routes.** Alternative corridors come from A* on a 38-link North-East highway graph, turned into real road geometry by OSRM. Every kilometre is then priced for the hour the vehicle will actually reach it: forecast rain, visibility, wind, night driving on hill roads, official alerts, earthquakes, driver reports, gradient and bridges.
- **Balanced, Fastest and Safest.** All alternatives are drawn on the map with time labels; one tap switches between them. Routes that leave India or double back on themselves are rejected.
- **Live traffic colours.** Roads are green, orange, red or dark red by how fast they are moving now, and closed roads are marked (TomTom), and the chosen route is blue with its slow stretches coloured. A switch changes the map to road risk. Roads TomTom reports closed are ranked last, flagged in red, and announced in Drive mode.
- **Plain-language risk.** Every check shows the measured value behind it, including the ones that are clear.
- **Departure advisor.** The recommended route is re-simulated for departures over the next 48 hours, and the app says when leaving later is safer, and why.
- **Live corridor board.** All 38 corridors are scored continuously and shown as Open / Caution / High / Severe / Disrupted.
- **Official alerts.** IMD and State Disaster Management Authority warnings come from NDMA SACHET (CAP), with their district polygons.
- **Driver mesh.** One-tap hazard reports: landslide, blockage, flood, accident, bridge limit, fog, traffic. Reports made offline are queued and sent when signal returns. Other drivers can confirm or clear a report, and confidence decays with age.
- **Drive mode.** Turn-by-turn guidance in ResiliRoute's own recorded voice (works offline), warnings before reported hazards, off-route re-routing, and wake lock.
- **Dead-man switch and SOS.** If the vehicle stops unexpectedly, the app asks the driver to check in. With no answer, it sends an SOS with the last position, and the control room sees a search corridor along the route ahead.
- **Live operations dashboard (PIN-protected).** Vehicles on trips, SOS alerts with acknowledgement, the hazard feed, a corridor table, rain radar and earthquakes.
- **Insights.** A daily corridor risk index, 12 months of rainfall, a monsoon calendar (2014–2025), earthquakes since 2000, past disasters, and the hourly snapshot log.
- **Offline-first PWA.** The corridor network is stored on the phone, so routing falls back to on-device A* with the last known link risks when there is no signal.

## Architecture

```
index.html, src/          Vite + vanilla JS front end (MapLibre GL, hand-built SVG charts)
api/index.js              One Vercel function → server/routes/* (route, corridors, hazards, insights, mesh, traffic, health)
server/engine.js          Candidate generation, time-aware link-cost scoring, ranking, departure advisor
server/corridors.js       Live corridor board (dynamic network update)
server/sources/*          Weather, NDMA SACHET, EONET, GDACS, USGS, OSRM, terrain tiles, TomTom
server/opsauth.js         Control-room PIN: sessions and guess limiting
server/meshstore.js       Driver mesh store: Upstash Redis with an in-memory copy and automatic fallback
shared/                   Isomorphic: geo maths, A* corridor graph, risk model, places
scripts/build-network.js  Builds the study-zone network (OSM geometry, terrain, bridges, climatology)
scripts/backfill.js       Backfills the daily corridor risk index from archived rainfall
scripts/build-relief.js   Terrain grids for the 3D corridor models on the home page
scripts/build-voice.mjs   Records the guidance voice (src/lib/voiceLines.js → public/voice)
scripts/collect.js        Hourly collector (GitHub Actions) → `data` branch history log
```

### Risk model (link cost)

For each ~1 km segment, at the forecast hour the vehicle is there:

- **Landslide** = rain-trigger score × (0.15 + 0.85 × terrain susceptibility). The rain trigger uses the Caine (1980) intensity–duration threshold I = 14.82·D^-0.39 mm/h over 1–72 h windows. Susceptibility comes from elevation, local relief and grade.
- **Flooding** (low-lying valley roads × 24 h rain), **visibility**, **wind**, **night hill driving**, **official alerts** (severity × event relevance), **driver reports** (type × confidence), **recent earthquakes**, and **hill-road exposure**.
- The parts are combined as a probabilistic OR: risk = 1 − Π(1 − cᵢ).
- Route score = 0.5·mean + 0.35·p90 + 0.15·peak.
- Generalised cost = ETA × (1 + w·score^1.3), with a fixed balanced weight for the Balanced route. Blocked links are impassable, and bridge limits below the vehicle's weight are penalised.

Speeds are recalibrated per km for curvature, relief and gradient, because routing engines assume ~80 km/h on every highway. They are then adjusted per vehicle class, for weather and for traffic.

## Data sources

| Data | Source |
| --- | --- |
| Road network, routing, bridges | © OpenStreetMap contributors (ODbL), OSRM, Overpass |
| Base map | OpenFreeMap (OpenMapTiles) |
| Terrain / elevation | Mapzen terrain tiles on AWS Open Data (SRTM-based) |
| Hourly weather (72 h back + 72 h ahead) | Open-Meteo |
| Rainfall history | Open-Meteo archive (ERA5), NASA POWER (2014–2025) |
| Official alerts | NDMA SACHET CAP feeds (IMD / SDMAs) |
| Natural events | NASA EONET, GDACS |
| Earthquakes | USGS FDSN event service |
| Rain radar | RainViewer |
| Neighbouring borders | Natural Earth 1:10m (public domain) |
| Guidance voice | Recorded with Kokoro-82M (Apache 2.0) |
| Place search | Photon (komoot, OSM) |
| Live and usual traffic | TomTom Routing & Traffic |

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173 — front end + API
```

Rebuild the network dataset with `npm run build:network`.

## Configuration

| Variable | Effect |
| --- | --- |
| `TOMTOM_API_KEY` | Live, usual and empty-road travel times per route, plus live traffic colours on the map. Without it, a time-of-day estimate is used and labelled. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Redis storage for driver reports, trips and SOS. Set in production by the Upstash store `resiliroute-mesh` (free plan, Mumbai). Without them, or if Redis is unreachable, the app runs from memory, which is not shared between server instances. |
| `OPS_PIN` | PIN for Live operations, at least 4 characters (longer is safer). Until it is set, the control room stays locked. Changing it signs everyone out. |
| `RR_PUBLIC_URL` | Public URL the hourly collector archives driver reports from. |

> ResiliRoute is an advisory tool. Always follow instructions from NDMA, SDMAs, district administration and traffic police. Emergency: **112** · NHAI highway helpline **1033**.

## Documentation

Full technical documentation (architecture, risk model, API, every data source and licence): [`docs/ResiliRoute_Technical_Documentation.pdf`](docs/ResiliRoute_Technical_Documentation.pdf).
