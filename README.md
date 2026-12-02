# Grid Pulse

**Hourly electricity demand for Maharashtra, collected live for 115 days, and an honest test of day-ahead forecasts.**

India publishes live state electricity demand on government dashboards, but keeps no public hourly archive. Grid Pulse built one: a small script on a home server read Maharashtra's live demand and weather every hour from **10 August to 2 December 2026** and committed each reading to this repository. It then tested whether trained models can forecast tomorrow's 24 hours better than simple rules of thumb.

**Dashboard:** [`docs/`](docs/) (GitHub Pages: `https://krishsachdev.github.io/grid-pulse/`) · **Full results:** [`backtest/RESULTS.md`](backtest/RESULTS.md)

## Status: finished

This is a finished portfolio project, not a live service. Collection stopped on 3 December 2026. No daily forecasts are published.

## Results

At midnight, forecast each hour of the coming day. 74 test days (14 Sep – 2 Dec 2026), models retrained before each day on earlier days only.

| Method | Avg error (MAPE) | Skill vs last week's curve | Skill vs yesterday's curve |
|---|---|---|---|
| XGBoost + day-ahead weather | **3.11%** | **+49.8%** (95% CI +42% to +57%) | +7.7% (95% CI −4% to +18%) |
| Ridge regression + weather | 3.12% | +49.8% | +7.6% |
| XGBoost, no weather | 3.15% | +49.1% | +6.3% |
| Persistence (same hour yesterday) | 3.32% | +45.7% | — |
| 7-day average | 4.30% | +32.0% | −25.1% |
| Seasonal-naive (same hour last week) | 6.32% | — | −84.0% |

What it shows:

- **The models clearly beat seasonal-naive** (last week's curve) by about half.
- **They do not clearly beat persistence** (yesterday's curve). The gain is about 8%, but the 95% range includes zero and the best model wins on only 53% of days. In Maharashtra's autumn, yesterday is already a very good guess.
- **Weather adds little** in this season (3.11% with it, 3.15% without). Summer heat would be the real test.
- **Festivals are the biggest misses** (Diwali 8–9 Nov, Ganesh Chaturthi, Dussehra). The data holds only one Diwali, so no model could learn it in advance.

## How the test was honest

- **No look-ahead:** each forecast uses demand up to 23:00 the day before, and the day-ahead weather *forecast* (Open-Meteo previous-day runs), never the weather that actually happened.
- **Rolling origin:** for every test day, models are refit on all earlier days only. No random splits.
- **Fixed settings:** model settings were chosen before the test and not tuned on it.
- **Strong baselines:** scored against persistence and seasonal-naive, with bootstrap confidence intervals over days.
- **Data cleaning is stated:** 1 zero reading and 53 hours where a portal froze (same value 3+ hours in a row) were removed; 2,704 of 2,760 hours used.

## Data

| Source | What | Notes |
|---|---|---|
| [vidyutpravah.in](https://vidyutpravah.in) (Ministry of Power) | Live Maharashtra "Demand Met" (MW), read hourly | Main source |
| [meritindia.in](https://meritindia.in) (Ministry of Power) | Same figure | Failover; carried most hours in October and November 2026, when vidyutpravah was often unreachable |
| [Open-Meteo](https://open-meteo.com) | Hourly temperature, humidity, rain, cloud for Mumbai, Pune, Nagpur, Nashik (population-weighted) | Observed weather collected live; day-ahead forecasts fetched for the backtest |
| [Grid-India PSP reports](https://www.grid-india.in) | Daily peak + energy, 2023-04 → 2026-07 | Historical backfill only |

Collection coverage, 10 Aug – 2 Dec 2026: **2,758 of 2,760 hours** of demand (99.9%). Every failed reading is kept as a gap record (`"ok": false`), so nothing is silently missing.

```
data/
  raw/demand/YYYY-MM-DD.jsonl        hourly demand attempts (IST day files)
  raw/weather/YYYY-MM-DD.jsonl       hourly observed weather attempts
  history/psp/maharashtra.jsonl      daily peak + energy, 2023-04-01 → 2026-07-15
  history/weather/maharashtra_dayahead.csv   day-ahead weather forecasts used by the backtest
```

Demand record:
```json
{"ts_ist": "2026-09-25T00:00:02+05:30", "slot": "2026-09-25T00:00", "state": "maharashtra",
 "source": "vidyutpravah", "ok": true, "demand_met_mw": 25669}
```

## Run it yourself

```
pip install pandas numpy scikit-learn xgboost
python -m backtest.fetch_weather_dayahead   # optional: re-download day-ahead weather
python -m backtest.run_backtest             # ~30 s; writes backtest/results/, backtest/RESULTS.md, docs/data/data.js
```

Then open `docs/index.html` in a browser (works straight from disk, no server).

## Repository

| Folder | What |
|---|---|
| `collector/` | The collection scripts (stdlib-only Python 3.8; ran every 15 min on a Synology NAS, pushing to this repo). See [`collector/README.md`](collector/README.md). |
| `backtest/` | Day-ahead weather fetch, the backtest, and results |
| `docs/` | Static dashboard (plain HTML/CSS/JS, no libraries) |
| `data/` | All collected data |
| `DATA-SOURCES.md`, `PLAN.md` | Source research and the project log |

Why a home server: GitHub's cloud runners were blocked from the Indian grid portals (343 of 343 attempts failed, mid-July to 10 Aug 2026), so collection moved to a NAS in India on 10 Aug 2026.

## What I would do next

- Collect a full year, so summer heat and a second Diwali are in the data.
- Add a festival calendar feature that works from one year to the next.
- Add more states (Delhi, Gujarat, Tamil Nadu, Uttar Pradesh).

## Licence

Not yet declared — see the licence note in [`PLAN.md`](PLAN.md). Upstream sources keep their own terms.

## Author

Krish Sachdev — [github.com/KrishSachdev](https://github.com/KrishSachdev)
