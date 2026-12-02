# Grid Pulse dashboard

A static page: `index.html`, `style.css`, `app.js` and `data/data.js`. No build step, no libraries, no network calls. Charts are inline SVG drawn by `app.js`.

## Data

`data/data.js` sets `window.GP_DATA`. It is written by `python -m backtest.run_backtest` and holds the cleaned hourly demand and observed temperature (10 Aug – 2 Dec 2026), every test-day forecast from every method, and the backtest scores. It is a `.js` file (not `.json`) so the page also works when opened straight from disk.

## What's on it

- Key numbers: collection coverage, best model error, skill against both baselines.
- Hourly demand for the whole collection period.
- Error (MAPE) per method, with a full numbers table.
- Forecast vs actual for any test day (day picker).
- Error per test day and per hour of day.
- Temperature vs demand.
- What the test shows, and how it was run.

Hover any chart for exact values. Light and dark mode follow the system setting.

## Hosting

GitHub repo → Settings → Pages → Deploy from a branch → `main`, folder `/docs`.
