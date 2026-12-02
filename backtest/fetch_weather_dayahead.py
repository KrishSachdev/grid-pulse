"""Fetch day-ahead weather FORECASTS (not observations) for the backtest.

Uses Open-Meteo's Previous Runs API: `<var>_previous_day1` is the value the
weather model predicted for that hour one day earlier. That is what a real
forecaster would have had at midnight before the target day, so the backtest
never uses weather it could not have known.

Writes data/history/weather/maharashtra_dayahead.csv (hourly, IST,
population-weighted over the same 4 cities as the live collector).

    python -m backtest.fetch_weather_dayahead
"""
from __future__ import annotations

import csv
import json
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlencode

from collector.config import WEATHER_POINTS

START, END = "2026-07-25", "2026-12-02"
VARS = ["temperature_2m", "relative_humidity_2m", "apparent_temperature",
        "precipitation", "cloud_cover"]
OUT = Path(__file__).resolve().parent.parent / "data/history/weather/maharashtra_dayahead.csv"


def fetch(lat: float, lon: float) -> dict:
    q = urlencode({"latitude": lat, "longitude": lon, "start_date": START, "end_date": END,
                   "timezone": "Asia/Kolkata",
                   "hourly": ",".join(v + "_previous_day1" for v in VARS)})
    url = "https://previous-runs-api.open-meteo.com/v1/forecast?" + q
    req = urllib.request.Request(url, headers={"User-Agent": "grid-pulse-backtest"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())["hourly"]
        except OSError:
            if attempt == 4:
                raise
            time.sleep(3 * (attempt + 1))
    raise RuntimeError("unreachable")


def main() -> None:
    pts = WEATHER_POINTS["maharashtra"]
    data = [(p["weight"], fetch(p["lat"], p["lon"])) for p in pts]
    times = data[0][1]["time"]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["hour_ist"] + VARS)
        for i, t in enumerate(times):
            row = [t]
            for v in VARS:
                vals = [(wt, h[v + "_previous_day1"][i]) for wt, h in data]
                vals = [(wt, x) for wt, x in vals if x is not None]
                tot = sum(wt for wt, _ in vals)
                row.append(round(sum(wt * x for wt, x in vals) / tot, 2) if vals else "")
            w.writerow(row)
    print(f"wrote {len(times)} hours -> {OUT}")


if __name__ == "__main__":
    main()
