# Generates docs/ResiliRoute_Technical_Documentation.pdf (requires reportlab; macOS system fonts).
# Usage: python3 scripts/make_docs.py docs/ResiliRoute_Technical_Documentation.pdf
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER
from reportlab.platypus import (BaseDocTemplate, PageTemplate, Frame, Paragraph, Spacer, Table, TableStyle,
                                PageBreak, KeepTogether, NextPageTemplate, CondPageBreak)
from reportlab.graphics.shapes import Drawing, Rect, String, Line, Polygon
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import sys

OUT = sys.argv[1]
F = '/System/Library/Fonts/Supplemental/'
pdfmetrics.registerFont(TTFont('Arial', F + 'Arial.ttf'))
pdfmetrics.registerFont(TTFont('Arial-Bold', F + 'Arial Bold.ttf'))
pdfmetrics.registerFont(TTFont('Arial-Italic', F + 'Arial Italic.ttf'))
pdfmetrics.registerFont(TTFont('Arial-BoldItalic', F + 'Arial Bold Italic.ttf'))
pdfmetrics.registerFont(TTFont('Menlo', '/System/Library/Fonts/Menlo.ttc', subfontIndex=0))
from reportlab.pdfbase.pdfmetrics import registerFontFamily
registerFontFamily('Arial', normal='Arial', bold='Arial-Bold', italic='Arial-Italic', boldItalic='Arial-BoldItalic')

FOREST = colors.HexColor('#1e3a2c')
FOREST3 = colors.HexColor('#3d6b55')
CORAL = colors.HexColor('#e05d3c')
SAGE = colors.HexColor('#e6ece4')
PAPER = colors.HexColor('#f5f4ee')
INK = colors.HexColor('#111d17')
INK2 = colors.HexColor('#3a4740')
INK3 = colors.HexColor('#69766e')
LINE = colors.HexColor('#d3d9cf')

LIVE = 'https://resiliroute-ner.vercel.app'
REPO = 'https://github.com/SaiSiddharth007/resiliroute'

ss = {
    'h1': ParagraphStyle('h1', fontName='Arial-Bold', fontSize=20, leading=24, textColor=FOREST, spaceBefore=4, spaceAfter=10),
    'h2': ParagraphStyle('h2', fontName='Arial-Bold', fontSize=13.5, leading=17, textColor=INK, spaceBefore=12, spaceAfter=6),
    'h3': ParagraphStyle('h3', fontName='Arial-Bold', fontSize=11, leading=14, textColor=FOREST3, spaceBefore=8, spaceAfter=4),
    'body': ParagraphStyle('body', fontName='Arial', fontSize=9.6, leading=14, textColor=INK2, spaceAfter=6),
    'small': ParagraphStyle('small', fontName='Arial', fontSize=8.2, leading=11, textColor=INK3),
    'cell': ParagraphStyle('cell', fontName='Arial', fontSize=8.2, leading=10.8, textColor=INK2),
    'cellb': ParagraphStyle('cellb', fontName='Arial-Bold', fontSize=8.2, leading=10.8, textColor=INK),
    'head': ParagraphStyle('head', fontName='Arial-Bold', fontSize=7.8, leading=10, textColor=colors.white),
    'bullet': ParagraphStyle('bullet', fontName='Arial', fontSize=9.6, leading=14, textColor=INK2, leftIndent=12, bulletIndent=2, spaceAfter=3),
    'formula': ParagraphStyle('formula', fontName='Menlo', fontSize=8.1, leading=12, textColor=INK, backColor=SAGE, borderPadding=(5, 6, 5, 6), leftIndent=6, rightIndent=6, spaceBefore=4, spaceAfter=8),
    'eyebrow': ParagraphStyle('eyebrow', fontName='Arial-Bold', fontSize=8, leading=10, textColor=CORAL, spaceAfter=2),
}

def P(t, s='body'): return Paragraph(t, ss[s])
def B(items): return [Paragraph(i, ss['bullet'], bulletText='•') for i in items]

def table(rows, widths, header=True, zebra=True):
    data = []
    for r_i, row in enumerate(rows):
        data.append([Paragraph(str(c), ss['head'] if (header and r_i == 0) else (ss['cellb'] if c_i == 0 else ss['cell'])) for c_i, c in enumerate(row)])
    t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
    style = [
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 5), ('RIGHTPADDING', (0, 0), (-1, -1), 5),
        ('TOPPADDING', (0, 0), (-1, -1), 4), ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LINEBELOW', (0, 0), (-1, -1), 0.4, LINE),
    ]
    if header: style += [('BACKGROUND', (0, 0), (-1, 0), FOREST)]
    if zebra:
        for i in range(1 if header else 0, len(data)):
            if i % 2 == 0: style.append(('BACKGROUND', (0, i), (-1, i), colors.HexColor('#f3f5f0')))
    t.setStyle(TableStyle(style))
    return t

W = A4[0] - 36 * mm

def on_page(c, doc):
    c.saveState()
    c.setFillColor(INK3); c.setFont('Arial', 7.5)
    c.drawString(18 * mm, 10 * mm, 'ResiliRoute — technical documentation')
    c.drawRightString(A4[0] - 18 * mm, 10 * mm, f'{doc.page}')
    c.setStrokeColor(LINE); c.setLineWidth(0.5); c.line(18 * mm, 13.5 * mm, A4[0] - 18 * mm, 13.5 * mm)
    c.restoreState()

def on_cover(c, doc):
    w, h = A4
    c.saveState()
    c.setFillColor(FOREST); c.rect(0, 0, w, h, fill=1, stroke=0)
    # route motif
    c.setStrokeColor(CORAL); c.setLineWidth(5); c.setLineCap(1)
    p = c.beginPath(); p.moveTo(40 * mm, 92 * mm); p.curveTo(80 * mm, 92 * mm, 90 * mm, 140 * mm, 125 * mm, 150 * mm); p.curveTo(150 * mm, 158 * mm, 160 * mm, 165 * mm, 172 * mm, 178 * mm); c.drawPath(p)
    c.setStrokeColor(colors.HexColor('#8fbf9f')); c.setLineWidth(1.6); c.setDash(2, 5)
    p = c.beginPath(); p.moveTo(35 * mm, 120 * mm); p.curveTo(60 * mm, 118 * mm, 75 * mm, 100 * mm, 82 * mm, 95 * mm); c.drawPath(p)
    c.setDash()
    c.setFillColor(PAPER); c.circle(40 * mm, 92 * mm, 5 * mm, fill=1, stroke=0)
    c.setStrokeColor(CORAL); c.setLineWidth(3); c.circle(172 * mm, 178 * mm, 5 * mm, fill=1, stroke=1)
    c.setFillColor(colors.HexColor('#b9d3c1')); c.setFont('Arial-Bold', 9)
    c.drawString(22 * mm, h - 30 * mm, 'TRANSPORTATION & LOGISTICS · NORTH EASTERN REGION')
    c.setFillColor(colors.white); c.setFont('Arial-Bold', 46)
    c.drawString(22 * mm, h - 58 * mm, 'ResiliRoute')
    c.setFont('Arial', 17); c.setFillColor(colors.HexColor('#dfe9e2'))
    c.drawString(22 * mm, h - 70 * mm, 'Disaster-resilient, terrain-aware routing')
    c.drawString(22 * mm, h - 78 * mm, "for India's North Eastern Region")
    c.setFont('Arial-Bold', 12); c.setFillColor(CORAL)
    c.drawString(22 * mm, h - 96 * mm, 'Technical documentation — architecture, models and every data source')
    c.setFillColor(colors.white); c.setFont('Arial', 10)
    y = 58 * mm
    for label, val in [('Live app', LIVE), ('Source code', REPO), ('Version', '1.0 · 22 December 2026')]:
        c.setFillColor(colors.HexColor('#b9d3c1')); c.setFont('Arial-Bold', 8.5); c.drawString(22 * mm, y, label.upper())
        c.setFillColor(colors.white); c.setFont('Arial', 10.5); c.drawString(55 * mm, y, val)
        y -= 8 * mm
    c.restoreState()

def arch_diagram():
    d = Drawing(W, 270)
    def box(x, y, w, h, title, lines, fill, tc=colors.white, lc=None):
        d.add(Rect(x, y, w, h, rx=6, ry=6, fillColor=fill, strokeColor=None))
        d.add(String(x + 8, y + h - 15, title, fontName='Arial-Bold', fontSize=9, fillColor=tc))
        for i, l in enumerate(lines):
            d.add(String(x + 8, y + h - 29 - i * 11, l, fontName='Arial', fontSize=7.4, fillColor=lc or tc))
    def arrow(x1, y1, x2, y2, col=INK3):
        d.add(Line(x1, y1, x2, y2, strokeColor=col, strokeWidth=1.2))
        import math
        a = math.atan2(y2 - y1, x2 - x1)
        s = 5
        d.add(Polygon([x2, y2, x2 - s * math.cos(a - 0.45), y2 - s * math.sin(a - 0.45), x2 - s * math.cos(a + 0.45), y2 - s * math.sin(a + 0.45)], fillColor=col, strokeColor=None))
    cw = (W - 40) / 3
    box(0, 120, cw, 150, 'Open data sources', ['OpenStreetMap · OSRM · Overpass', 'Open-Meteo forecast & archive', 'NASA POWER · NASA EONET', 'NDMA SACHET (IMD / SDMA CAP)', 'GDACS · USGS earthquakes', 'AWS terrain tiles · OpenFreeMap', 'RainViewer · Photon', 'TomTom traffic (optional key)'], SAGE, INK, INK2)
    box(cw + 20, 120, cw, 150, 'Vercel · Mumbai (bom1)', ['api/index.js → one function', '/route  engine.js (A* + scoring)', '/corridors  live corridor board', '/hazards  merged hazard feed', '/insights  history & climate', '/mesh  driver reports, trips, SOS', '/traffic · /health', 'CDN-cached static PWA (Vite)'], FOREST)
    box(2 * cw + 40, 120, cw, 150, 'Clients (drivers: no login)', ['Planner — ranked routes', 'Drive mode — voice, re-route,', '   dead-man switch, SOS', 'Live operations — control room', 'Insights — history & climate', 'Offline: on-device A* over', '   cached corridor network', 'Installable PWA'], CORAL)
    box(0, 0, cw, 95, 'Build-time network (scripts/)', ['build-network.js: 38 corridors,', '4,841 km, 1-km terrain profile,', '10,978 OSM bridges, 2014-25', 'rainfall climatology'], colors.HexColor('#eef0e8'), INK, INK2)
    box(cw + 20, 0, cw, 95, 'GitHub Actions · hourly', ['collect.js: corridor snapshot,', 'daily risk index, archive of', 'driver reports → data branch', '(backfill.js seeded 120 days)'], FOREST3)
    box(2 * cw + 40, 0, cw, 95, 'GitHub data branch', ['history/daily.json', 'history/recent.json', 'history/snapshots-*.ndjson', 'history/reports/*'], colors.HexColor('#eef0e8'), INK, INK2)
    arrow(cw, 195, cw + 18, 195); arrow(2 * cw + 20, 195, 2 * cw + 38, 195)
    arrow(2 * cw + 38, 175, 2 * cw + 22, 175)
    arrow(cw / 2, 118, cw / 2, 97); arrow(cw + 20 + cw / 2, 97, cw + 20 + cw / 2, 118)
    arrow(2 * cw + 20, 48, 2 * cw + 38, 48)
    arrow(2 * cw + 40 + cw / 2, 97, 2 * cw - 10, 128, FOREST3)
    return d

story = []
story.append(NextPageTemplate('body'))
story.append(PageBreak())

# 1 Overview
story += [P('1 · OVERVIEW', 'eyebrow'), P('What ResiliRoute is', 'h1'),
          P('ResiliRoute is a working web application that plans routes for drivers and logistics operators in the North Eastern Region (NER). The goal is to <b>move essential cargo safely when weather, terrain and disasters disrupt mountain roads</b>.'),
          P(f'Anyone can use it straight away. Drivers need no login and no app-store install; only the control room has a PIN. It runs in a phone or desktop browser and can be installed as a Progressive Web App. Live at <b>{LIVE}</b>; source at <b>{REPO}</b>.')]
story.append(table([
    ['Capability', 'What the user gets'],
    ['Resilient route planning', 'Up to four real roads on the map with time labels, and one-tap choice of Balanced (recommended), Fastest or Safest. Each shows ETA, distance, a 0–100 risk score, diesel litres and cost, CO2, climb, bridges and plain-language advisories. Vehicle, weight and cargo can be changed in place. Routes that leave India are rejected.'],
    ['3D corridor models', 'Interactive relief of Sela Pass, the Teesta Valley and Dimapur–Kohima on the home page, built from real elevation data. A rain slider recolours the road using the same risk model.'],
    ['Time-aware risk', 'Every kilometre is scored for the forecast hour the vehicle will actually reach it, not for "today" in general.'],
    ['Departure advisor', 'The recommended route is re-simulated for departures up to 48 h ahead. The advisor says when leaving later is meaningfully safer, and why (for example, more of the hill sections are driven in daylight).'],
    ['Live corridor board', 'All 38 NER corridors are scored continuously: Open / Caution / High / Severe / Disrupted, with rainfall, 24-h risk peak, alerts and reports.'],
    ['Official alerts', 'IMD / SDMA warnings from NDMA SACHET with exact district polygons, intersected with each route at the time of passage.'],
    ['Driver hazard mesh', 'One-tap reports (landslide, blockage, flood, accident, bridge limit, fog, traffic, road work). Reports are queued offline, confirmed or cleared by other drivers, and confidence-weighted.'],
    ['Drive mode', 'Turn-by-turn guidance in a recorded human-sounding voice that also works offline, warnings before reported hazards, automatic re-routing when off route, a re-centre button, screen wake-lock, and a demo simulator.'],
    ['Dead-man switch & SOS', 'If the vehicle stops unexpectedly, the app asks the driver to check in. With no answer, it sends an SOS with the last position. The control room sees the vehicle, a search corridor along the road ahead, and can acknowledge back to the driver.'],
    ['Live operations', 'PIN-protected control-room dashboard: vehicles on trips, SOS queue, hazard feed, corridor table, rain radar, earthquakes, desktop alerts and alarm sound.'],
    ['Insights (history)', 'Daily corridor risk index, 12 months of rainfall, 2014–2025 monsoon calendar, earthquakes since 2000, past floods and cyclones, and the hourly snapshot log.'],
    ['Offline resilience', 'The corridor network (289 kB) is stored on the device. Without signal, routing falls back to A* on the phone using the last downloaded link risks.'],
], [42 * mm, W - 42 * mm]))

# 2 Methodology mapping
story += [CondPageBreak(60 * mm), P('2 · HOW IT WORKS', 'eyebrow'), P('Methodology', 'h1'),
          P('The method has six steps. Each one maps directly onto a component of the running system:')]
story.append(table([
    ['Step', 'Implementation', 'Where in code'],
    ['1 · Data collection & processing', 'Hourly weather (72 h back + 72 h ahead), official CAP alerts, satellite-detected events, earthquakes, driver reports, terrain and bridges.', 'server/sources/*'],
    ['2 · Study zone & network prep', '34 towns and 38 strategic corridor links (4,841 km) with OSM road geometry, 1-km elevation profile, grade, relief, curvature-based speeds, bridges and 12-year rainfall climatology.', 'shared/places.js, scripts/build-network.js'],
    ['3 · ML cost / risk model', 'Link-cost model: a rainfall intensity–duration trigger (Caine) × terrain susceptibility, plus independent hazard components combined probabilistically. Each link is benchmarked against its own 12-year rainfall climatology.', 'shared/risk.js'],
    ['4 · Route optimisation', 'A* on the corridor graph proposes alternatives (penalty method). OSRM turns them into real road geometry. Each candidate is simulated km by km in time and ranked by generalised cost.', 'shared/network.js, server/engine.js'],
    ['5 · Dynamic network update', 'Live corridor board recomputed continuously; driver reports can close links (blocked) or raise their cost; history snapshot recorded every hour.', 'server/corridors.js, scripts/collect.js'],
    ['6 · User applications', 'Planner, drive mode (voice, alerts, offline), dead-man switch and SOS, live operations, insights.', 'src/views/*'],
], [38 * mm, 98 * mm, W - 136 * mm]))
story.append(P('<b>Scope note.</b> A Bluetooth (BLE) peer-to-peer mesh between vehicles and YOLOv8 dashcam detection are not part of this release. A web browser cannot run BLE peer-to-peer or always-on dashcam inference in the background, so this release reaches the same goals in a browser-native way. Reports are stored and forwarded: queued on the phone without signal, sent automatically when signal returns, and re-announced every minute. Hazard detection comes from drivers plus official and satellite feeds. BLE and on-device vision remain on the roadmap for a native Flutter client (section 10).', 'small'))

# 3 Architecture
story += [PageBreak(), P('3 · ARCHITECTURE', 'eyebrow'), P('System architecture', 'h1'), arch_diagram(), Spacer(1, 8)]
story.append(table([
    ['Layer', 'Technology', 'Notes'],
    ['Front end', 'Vite 8, vanilla JavaScript (ES modules), MapLibre GL JS 6.23, Lucide icons 1.94, Geist / Geist Mono fonts', 'Single-page app with routes /, /plan, /ops, /insights. Hand-built SVG charts. Day and night map themes. PWA manifest and service worker.'],
    ['Maps', 'OpenFreeMap vector tiles (positron / dark styles), AWS terrain tiles as hillshade', 'Basemap tinted to the brand palette; hillshade shows the terrain behind the risk scores.'],
    ['Back end', 'Node.js 22 on Vercel Functions, region bom1 (Mumbai)', 'One function (api/index.js) dispatches every endpoint, so warm caches and mesh state are shared. Max duration 60 s. Responses are CDN-cached where safe.'],
    ['Shared logic', 'Isomorphic JS in shared/', 'Geo maths, the A* corridor graph and the risk model run identically on the server and in the browser (offline mode).'],
    ['Pipelines', 'GitHub Actions (cron 7 * * * *)', 'Hourly collector writes the history log to the repository\'s data branch.'],
    ['Storage', 'Upstash Redis (free plan, Mumbai) for the driver mesh; GitHub data branch for history; device localStorage', 'Driver reports, trips and SOS are stored in Redis with an in-memory copy for fast reads. If Redis is unreachable, the app falls back to memory (section 7).'],
], [24 * mm, 62 * mm, W - 86 * mm]))

# 4 Data sources
story += [PageBreak(), P('4 · DATA', 'eyebrow'), P('Every data source used', 'h1'),
          P('All sources below are open or publicly available and need no API key, except TomTom, which uses a free key. Every source was exercised during development and testing. Attribution is shown in the app footer and on map attribution controls.')]
story.append(table([
    ['Source', 'Used for', 'Endpoint / access', 'Licence / terms'],
    ['OpenStreetMap', 'Road network geometry, road names and refs, bridges', 'via OSRM and Overpass (below)', 'ODbL 1.0 — © OpenStreetMap contributors'],
    ['OSRM (Project OSRM demo server; FOSSGIS routed-car)', 'Road routing and alternatives, via-point routes, turn-by-turn maneuvers', 'router.project-osrm.org/route/v1/driving; fallback routing.openstreetmap.de/routed-car', 'Public demo services, fair-use policies; OSM data ODbL'],
    ['Overpass API', 'One-time extract of 10,978 highway bridges (motorway/trunk/primary/secondary) in the NER bounding box, incl. maxweight tags', 'overpass-api.de/api/interpreter', 'OSM data ODbL; fair use'],
    ['OpenFreeMap', 'Vector basemap (positron day / dark night styles)', 'tiles.openfreemap.org/styles/*', 'Free, no key; OpenMapTiles schema; OSM data ODbL'],
    ['AWS Open Data Terrain Tiles (Mapzen "terrarium")', 'Elevation profiles every 1–2 km (zoom 10 build, zoom 9 runtime), grade and relief; map hillshade', 's3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', 'Open data; blend of SRTM, GMTED2010, ETOPO1 and others — attribution per the terrain-tiles documentation'],
    ['Open-Meteo Forecast API', 'Hourly precipitation, weather code, visibility, wind gusts and temperature, 3 days back + 3 days ahead, on a 0.25° grid; recent daily rainfall', 'api.open-meteo.com/v1/forecast', 'Data CC BY 4.0; free API for non-commercial use'],
    ['Open-Meteo Historical Weather API (ERA5)', '120-day hourly rainfall backfill of the risk index; last 12 months of daily rainfall per corridor', 'archive-api.open-meteo.com/v1/archive', 'CC BY 4.0 (ERA5 by Copernicus / ECMWF)'],
    ['NASA POWER', '2014–2025 daily precipitation (PRECTOTCORR) at 76 points: monthly climatology, heavy-rain days, p95/p99 daily and 3-day extremes', 'power.larc.nasa.gov/api/temporal/daily/point', 'NASA open data; attribution requested'],
    ['NDMA SACHET (CAP Integrated Alert System)', 'Official IMD / SDMA alerts for Assam, Meghalaya, Manipur, Mizoram, Nagaland, Tripura, Arunachal Pradesh and Sikkim: event, severity, urgency, expiry, area and polygons', 'sachet.ndma.gov.in/cap_public_website/rss/rss_{state}.xml; FetchXMLFile; FetchPolygonXMLFile', 'Government of India public alerting service'],
    ['NASA EONET v3', 'Open natural events (floods, storms, landslides; wildfires shown but not scored); event history since 2010', 'eonet.gsfc.nasa.gov/api/v3/events', 'NASA open data'],
    ['GDACS', 'Current disaster alerts (14 days) and historical floods, cyclones and earthquakes since 2010 for India, Bangladesh, Myanmar, Bhutan', 'gdacs.org/gdacsapi/api/events/geteventlist/SEARCH', 'EU JRC / UN OCHA; free with attribution'],
    ['USGS Earthquake Catalog (FDSN)', 'Earthquakes M3+ in the last 7 days (live; M4.5+ within 80 km raises slope risk); M4.5+ since 2000 for history (735 events)', 'earthquake.usgs.gov/fdsnws/event/1/query', 'US Government public domain'],
    ['Natural Earth (via world-atlas)', 'Borders of Bangladesh, Bhutan, Myanmar and Nepal, used to reject routes that leave India', 'npm world-atlas, countries-10m', 'Public domain'],
    ['RainViewer', 'Live precipitation radar overlay (latest frame, max zoom 7 on the free tier)', 'api.rainviewer.com/public/weather-maps.json; tilecache.rainviewer.com', 'Free public API with attribution'],
    ['Photon (komoot)', 'Place search and autocomplete biased to the NER; reverse geocoding for map pins and GPS', 'photon.komoot.io/api, /reverse', 'Public instance, fair use; OSM data ODbL'],
    ['TomTom Routing & Traffic', 'Live, usual and empty-road travel time and traffic jams for each route; live traffic colours on roads and on the chosen route, from vector flow tiles through a server proxy', 'api.tomtom.com/routing/1/calculateRoute; /traffic/map/4/tile; /maps/orbis/* as fallback', 'Commercial API, free plan; key kept as a Vercel secret'],
    ['ResiliRoute driver mesh (own data)', 'Driver hazard reports, confirmations and clearances; trip heartbeats; SOS and acknowledgements', 'POST/GET /api/mesh; hourly archive to data branch', 'Generated by users of the app'],
], [33 * mm, 52 * mm, 50 * mm, W - 135 * mm]))
story += [P('Evaluated but not used', 'h3')]
story += B(['<b>NASA Global Landslide Catalog / COOLR</b>: the data.nasa.gov and ArcGIS endpoints were unreachable during development. Landslide susceptibility is therefore derived from terrain (relief, grade, elevation) and rainfall climatology instead of a point inventory.',
            '<b>ntfy.sh public pub/sub</b>: first planned as the driver-mesh relay. Its servers refused publishes from the development network, so it was replaced by ResiliRoute\'s own validated, rate-limited /api/mesh.',
            '<b>Open-Meteo Elevation API</b>: its free request budget is too small for kilometre-scale route profiles, so it was replaced by AWS terrain tiles decoded in-process.'])

story += [P('Software libraries & assets', 'h3')]
story.append(table([
    ['Component', 'Version', 'Licence'],
    ['MapLibre GL JS', '6.23', 'BSD-3-Clause'],
    ['Lucide icons', '1.94', 'ISC'],
    ['three.js (3D corridor models)', '0.188', 'MIT'],
    ['Kokoro-82M (used once to record the voice clips)', '1.0', 'Apache 2.0'],
    ['Vite (build tool)', '8.4', 'MIT'],
    ['Geist, Geist Mono (Google Fonts)', 'variable', 'SIL Open Font License 1.1'],
    ['Node.js runtime', '22', 'MIT'],
], [70 * mm, 30 * mm, W - 100 * mm]))

# 5 Model
story += [PageBreak(), P('5 · MODEL', 'eyebrow'), P('Risk model and link cost', 'h1'),
          P('Each candidate route is cut into 1 km segments (1.5–2 km on very long trips). The engine walks the route forward in time: for every segment it looks up the weather for the hour the vehicle arrives, scores eight hazard components, adjusts speed, and advances the clock.')]
story += [P('Rainfall trigger (landslides)', 'h3'),
          P('Rain is compared against the Caine (1980) global intensity–duration threshold for shallow landslides over 1, 3, 6, 12, 24, 48 and 72-hour windows ending at the hour of passage. The worst exceedance ratio E drives the trigger:'),
          P('I_c(D) = 14.82 · D^-0.39  mm/h      E = max over D of [ mean rain over D / I_c(D) ]<br/>trigger = clamp((E − 0.25) / 1.0, 0, 1)', 'formula'),
          P('Terrain susceptibility (0–1)', 'h3'),
          P('hill = clamp((relief − 30)/250)   mount = clamp((elev − 100)/1000)   steep = clamp((|grade| − 3)/9)<br/>s = clamp(0.5·hill + 0.25·mount + 0.25·steep)        (relief = elevation range within ±2 km)', 'formula')]
story.append(table([
    ['Component', 'Formula / rule'],
    ['Landslide', 'trigger × (0.15 + 0.85·s)'],
    ['Hill-road exposure', '0.12·s + 0.05·clamp((|grade| − 6)/6)'],
    ['Flooding', 'lowland × clamp((rain24 − 40)/120); lowland = 1 (elev < 150 m, relief < 60 m), 0.35 (elev < 300 m), else 0.05'],
    ['Low visibility', '0.45 × clamp((1000 − visibility m)/900)'],
    ['High winds', '0.3 × clamp((gust km/h − 50)/50)'],
    ['Night hill driving', '0.3·s when the sun is more than 6° below the horizon at that place and time'],
    ['Official alerts', 'max over active CAP polygons covering the point of severity (Extreme 1, Severe 0.7, Moderate 0.4, Minor 0.2) × relevance (landslide/flood/very heavy rain 1; heavy rain 0.8; fog 0.6; earthquake 0.6; thunderstorm 0.55; snow/cold 0.35; other 0.25). EONET/GDACS events within 25 km add up to 0.6 (flood) or 0.4, decaying with distance.'],
    ['Driver reports', 'type weight × confidence (blocked 1.0, landslide 0.75, bridge 0.7, flood 0.65, accident 0.45, fog 0.4, road work 0.2, traffic 0.15). confidence = min(1, 0.5 + 0.2·(confirmations − 1)) × (1 − 0.5·age/TTL). "Blocked" with confidence ≥ 0.5 closes the route.'],
    ['Recent earthquake', 'clamp((M − 4)/2.5) × (1 − d/80 km) × (0.3 + 0.7·s), for M ≥ 4.5 in the last 72 h'],
], [34 * mm, W - 34 * mm]))
story += [P('Combination, scoring and ranking', 'h3'),
          P('segment risk = 1 − Π(1 − c_i)                       (probabilistic OR of independent hazards)<br/>route score = 100 × (0.5·mean + 0.35·p90 + 0.15·peak)   (length-weighted)<br/>labels: < 25 Low · < 45 Moderate · < 65 High · otherwise Severe<br/>cost = ETA × (1 + (0.2 + 2.3·safety) × (score/100)^1.3) + 600 min × bridge violations   (blocked → ∞)', 'formula'),
          P('Ranking marks the route with the lowest cost as <b>Recommended</b>, the lowest ETA as <b>Fastest</b> and the lowest score as <b>Safest</b>. The Balanced route uses <i>safety</i> = 0.6. Scores within one point of the lowest count as equally safe, and the quicker road is chosen. Corridor status on the live board uses r = max(risk now, 0.8 × 24-h peak): ≥ 0.70 Severe, ≥ 0.48 High, ≥ 0.25 Caution, otherwise Open; any confident blockage marks it Disrupted.')]
story += [P('Realistic speeds', 'h3'),
          P('Routing engines assume about 80 km/h on every national highway. ResiliRoute recalibrates each kilometre from its geometry and terrain, then applies the vehicle class, weather and traffic:'),
          P('curvature: 60 / (1 + 1.5·(sinuosity − 1))     hills: relief > 150 m → max(30, 60 − 0.05·(relief − 150))<br/>steep (>6%): × max(0.7, 1 − 0.03·(grade − 6))     car speed = min(engine, curvature, hills) × steep, floor 10 km/h<br/>vehicle: × speed factor, capped at vmax; grade > 4%: × max(0.45, 1 − sensitivity·(grade − 4)·0.05)<br/>rain ≥ 2.5 / 7.6 / 16 mm/h: × 0.9 / 0.8 / 0.7    visibility < 1000 / 500 / 200 m: × 0.9 / 0.8 / 0.6', 'formula'),
          P('Calibration check: Guwahati–Shillong 99 km → 2 h 15 min (car); Jiribam–Imphal 214 km → 6 h 37 min; Bomdila–Tawang 171 km → 6 h 21 min. Typical published car travel times are similar.', 'small')]
story.append(table([
    ['Vehicle', 'Default GVW', 'Speed factor', 'Max km/h', 'Diesel L/100 km', 'Idle L/h'],
    ['Car / SUV', '2 t', '1.00', '80', '7', '0.8'],
    ['Light truck (LCV)', '7.5 t', '0.88', '65', '14', '1.2'],
    ['Truck · 2-axle', '16 t', '0.78', '55', '25', '2.0'],
    ['Multi-axle truck', '35 t', '0.70', '50', '33', '2.6'],
    ['Tanker / hazmat', '30 t', '0.68', '45', '32', '2.4'],
    ['Bus', '16 t', '0.80', '60', '26', '2.0'],
], [38 * mm, 24 * mm, 24 * mm, 22 * mm, 30 * mm, W - 138 * mm]))
story += [Spacer(1, 6), P('fuel (L) = km/100 × L/100km + GVW·g·ascent / (0.33 × 36 MJ/L) + idle L/h × delay h        CO2 = 2.68 kg/L', 'formula'),
          P('<b>Traffic.</b> Each route is checked with TomTom Routing, which returns the current travel time, the usual time for that hour and the time on empty roads. Cars take the TomTom time directly. For vehicles over 3.5 t the terrain model is kept where it is slower, because TomTom does not model a loaded truck climbing; the app never promises less than TomTom measures. If TomTom is unavailable or the free quota (20,000 route checks a month) runs out, a time-of-day estimate is used and labelled. Keys that only work with the newer Orbis API are supported automatically.'),
          P('<b>Departure advisor.</b> The recommended route is re-simulated for departures 0–48 h ahead, while still inside the 72-h forecast. A waiting penalty of 3.6 min per hour is added. The advisor recommends a later window only when the risk score drops by at least 6 points, and names the component that improves most.'),
          P('<b>IMD rainfall categories</b> (24 h): light 2.5–15.5 mm, moderate 15.6–64.4, heavy 64.5–115.5, very heavy 115.6–204.4, extremely heavy ≥ 204.5 mm.')]

# 6 API
story += [PageBreak(), P('6 · BACKEND', 'eyebrow'), P('API reference', 'h1'), P(f'Base URL: <b>{LIVE}/api</b>. JSON over HTTPS, CORS-enabled. No sign-in is needed, except for trip and SOS data (control-room PIN).')]
story.append(table([
    ['Endpoint', 'Purpose', 'Request / response', 'Caching'],
    ['POST /route', 'Plan, score and rank routes', 'Body: from {lat, lon, label}, to, vehicle (car | lcv | truck | multi | tanker | bus), weightT, cargo (general | perishable | medical | relief | fuel), clockH, departAt (ISO, ≤ 48 h), safety 0–1, fuelPrice. Returns routes[] (name, distanceKm, etaMin, arrival, breakdown, score, risk, components, terrain, bridges, fuel, hazards, checkpoints, profile, riskKm, encoded geometry, steps, advisories, tags), advisor, sources.', 'none'],
    ['GET /corridors', 'Live corridor board', 'links[] with riskNow, rainRisk, riskPeak, peakAt, rain72/24/past24, maxIntensity, minVis, alerts, reports, blocked, trafficDelayMin, status; plus summary.', 'CDN 10 min'],
    ['GET /hazards', 'Merged live hazards', 'official[] (CAP with polygons), eonet[], gdacs[], quakes[], crowd[] (folded driver reports), status per source. ?fresh=1 bypasses caches.', 'CDN 90 s'],
    ['GET /insights', 'History and climate', 'kind=history (daily index + hourly snapshots), kind=quakes (since 2000), kind=events (since 2010), kind=rain&amp;link=ID (12 months + climatology).', 'CDN 10 min – 12 h'],
    ['GET|POST /mesh', 'Driver mesh', 'POST {channel: reports | fleet, messages[]}: validated, bounded to NER, rate-limited (120 per min per IP), no sign-in. GET ?channel=reports is public. GET ?channel=fleet (trips, SOS) and posting an acknowledgement need a control-room session. GET ?ack=ID tells a driver whether their SOS was acknowledged.', 'none'],
    ['/ops', 'Control-room sign-in', 'GET status, POST {pin} to sign in, DELETE to sign out.', 'none'],
    ['GET /traffic', 'Traffic provider and tiles', 'No params: {provider}. ?z&amp;x&amp;y: TomTom live traffic as vector road lines, North East only (key stays server-side).', 'CDN 4 min'],
    ['GET /health', 'Status', 'Upstream source status, traffic provider, region.', 'none'],
], [24 * mm, 28 * mm, W - 70 * mm, 18 * mm]))

# 7 Pipelines & storage
story += [P('7 · DATA PIPELINES', 'eyebrow'), P('History, storage and the driver mesh', 'h1')]
story += B(['<b>scripts/build-network.js</b> (one-off, re-runnable): OSRM geometry for 38 links; elevation every 1 km from terrain tiles; grade, relief, susceptibility and realistic speed per km; bridges matched within 40 m of each link; NASA POWER climatology at two points per link. Writes public/data/network.json (browser and offline use) and server/data/*.js.',
            '<b>scripts/backfill.js</b>: 120 days of hourly rainfall per corridor (Open-Meteo ERA5 archive + recent analysis) turned into a daily rain-and-terrain risk index. Seeded history/daily.json.',
            '<b>scripts/collect.js</b> via <b>.github/workflows/collect.yml</b>, hourly: computes the live corridor board and appends a snapshot (risk now, 24-h peak, past/next 24-h rain, traffic delay, status). Rolls today\'s value into the daily index on the same rain-and-terrain basis as the backfill, archives driver reports, and commits to the <b>data</b> branch. The app reads it through raw.githubusercontent.com.',
            '<b>Driver mesh storage.</b> Reports, trips and SOS are written to Upstash Redis (store resiliroute-mesh, free plan, Mumbai). Polls are answered from an in-memory copy, and Redis is asked only for a small version counter every 12–30 s. One control-room screen open all month uses about 174K of the 500K free monthly commands. Driver reports stay live for up to 72 h and are archived hourly to the public data branch. Trips and SOS stay visible for 24 h; SOS and acknowledgements are also kept in a permanent Redis log that no public endpoint exposes. If Redis is down or over quota, messages are accepted in memory and written once it is back, because every device re-announces its live items every 60 s. Messages sent without signal wait on the device and are delivered by arrival time, so a late SOS still reaches screens that are already open.',
            '<b>Control-room PIN.</b> The PIN is checked on the server and never sent to the browser. Signing in sets a signed, HttpOnly, 12-hour cookie that renews while the screen is open. One address gets 5 attempts per 15 minutes, and all addresses together 60. Drivers never need it: they can report hazards, share trips and send SOS without signing in. Trip and SOS responses are never stored in the browser cache.',
            '<b>Offline mode.</b> network.json and the last corridor board and hazards are cached on the device. When the network is unavailable, the planner runs A* over the corridor graph, pricing each link by its last known risk, and labels the result as an on-device estimate. The service worker caches the app shell, data and visited map tiles.'])

# 8 Deployment
story += [CondPageBreak(70 * mm), P('8 · OPERATIONS', 'eyebrow'), P('Deployment & configuration', 'h1')]
story.append(table([
    ['Item', 'Value'],
    ['Production URL', LIVE + '   (also resiliroute-woad.vercel.app)'],
    ['Repository', REPO + '  — branches: main (code), data (history log)'],
    ['Hosting', 'Vercel, framework Vite, region bom1 (Mumbai), function api/index.js (maxDuration 60 s)'],
    ['Scheduled job', 'GitHub Actions "Collect corridor history", hourly at minute 7, Node 22'],
    ['Local development', 'npm install → npm run dev (front end and API at http://localhost:5173)'],
    ['Rebuild network data', 'npm run build:network'],
    ['Redeploy', 'npx vercel deploy --prod (from the project folder)'],
    ['TOMTOM_API_KEY', 'Live traffic for route plans and the map layer. Set as a Vercel secret. Without it the app uses the time-of-day estimate.'],
    ['KV_REST_API_URL / KV_REST_API_TOKEN', 'Redis storage for the driver mesh. Set in production by the Upstash integration; not used in local development.'],
    ['OPS_PIN', 'Control-room PIN, at least 4 characters (longer is safer). Until it is set, Live operations stays locked. Changing it signs everyone out after a redeploy.'],
    ['RR_PUBLIC_URL (optional)', 'URL the collector archives driver reports from; defaults to the production URL.'],
], [44 * mm, W - 44 * mm]))

# 9 Testing
story += [P('9 · QUALITY', 'eyebrow'), P('Verification performed', 'h1')]
story += B(['Guwahati → Imphal returned three real alternative corridors: NH 27/NH 2 via Dimapur, NH 6/NH 37 via Shillong–Silchar, and NH 27/NH 37 via Haflong. The first was recommended. ETAs, fuel, bridges (139 on the recommended route) and advisories were checked.',
            'Dynamic re-routing: a "road blocked" report placed on the Kohima–Imphal NH 2 link made the planner tag the NH 2 route as blocked and recommend the NH 6/NH 37 corridor instead. Test reports were cleared afterwards.',
            'Drive mode (demo simulator): turn-by-turn, 3-D follow camera, voice prompts, risk-ahead display. Stopping the vehicle triggered the dead-man check-in; letting it expire sent an automatic SOS. The SOS appeared in Live operations and was acknowledged.',
            'Departure advisor: Silchar → Aizawl at night recommended leaving 4 h later (risk 32 → 8), explained as "more of the hill sections are driven in daylight".',
            'Offline router: Guwahati → Aizawl produced the NH 6/NH 306 corridor via Shillong–Silchar and the Haflong alternative, with no live API calls.',
            'Production checks: all endpoints return 200 from bom1; all five live hazard sources report "ok"; a cold route plan takes about 4–7 s; two GitHub Actions collector runs succeeded and the data branch updated.',
            'Driver mesh storage on the live site: a test report and an SOS delivered 30 minutes late were returned correctly in 40 of 40 parallel reads, and again in 40 of 40 after a redeploy cleared server memory. Redis outage and recovery were tested against a local stand-in.',
            'Control-room PIN: trip and SOS data was refused without a session, with forged cookies and with altered URLs; strangers could not acknowledge an SOS; of 20 simultaneous guesses, 5 were checked and 15 blocked; drivers could still send SOS without signing in.',
            'Border check: Guwahati → Agartala and Shillong → Agartala had been routed through 183 km of Bangladesh. All tested trips now stay in India.',
            'Voice: all 208 recorded lines were transcribed by a separate speech recogniser and matched the script, apart from spelling ("bear" and "bare").',
            'Layouts checked at 1440 px desktop and a 375 px phone, in day and night themes.'])

# 10 Limitations
story += [CondPageBreak(60 * mm), P('10 · HONEST LIMITS', 'eyebrow'), P('Limitations and roadmap', 'h1')]
story += B(['<b>Traffic history</b> on the Insights page is estimated from daily patterns, not measured. Live and usual traffic on route plans is measured by TomTom.',
            '<b>Control-room access</b> is one shared PIN, so the log cannot show which operator acknowledged an SOS. Individual operator accounts would be needed for that.',
            '<b>Redis free plan</b> (500K commands a month) suits demos and pilots. A large live fleet needs a paid plan.',
            '<b>Risk thresholds</b> use a global landslide threshold (Caine 1980) and expert weights. They have not been calibrated against a ground-truth NER landslide and closure inventory. With district or BRO closure records, the weights can be fitted (for example by gradient boosting).',
            '<b>Bridges</b>: OpenStreetMap rarely records load ratings in the NER (2 of 10,978 bridges). Limits come mainly from driver reports and posted signs.',
            '<b>Public services</b> (OSRM demo, Open-Meteo, Photon, RainViewer) are free shared infrastructure with fair-use limits. Production scale would need self-hosted OSRM and Photon, and commercial weather and traffic plans.',
            '<b>Service worker</b> registration could not be verified in the browser used for testing, which blocks service workers. The file is served correctly and passes a syntax check. Verify it in Chrome on Android before relying on offline cold starts.',
            '<b>Roadmap</b>: native Flutter client with BLE peer-to-peer report exchange; on-device YOLOv8-nano blockage detection from a dashcam; IRC bridge-load registry integration; SMS/USSD fallback for feature phones; Assamese, Bengali, Hindi and other NER language packs; NDRF / SDMA integration for SOS dispatch.'])

story += [Spacer(1, 6), P('ResiliRoute is an advisory tool. Always follow instructions from NDMA, SDMAs, district administration and traffic police. Emergency 112 · NHAI highway helpline 1033 · disaster helplines 1070 (state) / 1077 (district).', 'small')]

doc = BaseDocTemplate(OUT, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=18 * mm, bottomMargin=20 * mm,
                      title='ResiliRoute — Technical documentation', author='ResiliRoute', subject='Technical documentation')
frame = Frame(18 * mm, 20 * mm, W, A4[1] - 38 * mm, id='f')
doc.addPageTemplates([PageTemplate('cover', frames=[frame], onPage=on_cover), PageTemplate('body', frames=[frame], onPage=on_page)])
doc.build(story)
print('wrote', OUT)
