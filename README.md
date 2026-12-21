# ResiliRoute history log

Open data recorded by the hourly collector (`.github/workflows/collect.yml` on `main`).

- `history/daily.json` — daily peak corridor risk index and rainfall per corridor (backfilled from archived hourly rainfall, then extended hourly)
- `history/recent.json` — hourly snapshots for the last 14 days: riskNow, riskPeak24h, rainPast24h, rainNext24h, trafficDelayMin, status
- `history/snapshots-YYYY-MM.ndjson` — permanent hourly snapshot log
- `history/reports/` — archived driver hazard reports
