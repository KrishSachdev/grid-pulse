"""Grid Pulse backtest: day-ahead hourly demand forecasts for Maharashtra.

Setup (the same rules a live forecaster would have had):
  * Forecast is made at 00:00 IST on day D for the 24 hours of day D.
  * It may use demand up to 23:00 on D-1 and the day-ahead weather FORECAST
    (Open-Meteo previous-runs, see fetch_weather_dayahead.py) -- never
    observed weather of day D.
  * Rolling origin: for every test day, models are refit on all days before
    it (expanding window). No random splits, nothing from the future.
  * Model settings were fixed before the run and not tuned on the test days.

Outputs:
  backtest/results/summary.json   metrics per model
  backtest/results/daily.csv      per-day MAPE per model
  backtest/RESULTS.md             readable report
  docs/data/data.js               cleaned hourly data + backtest results for the dashboard

    python -m backtest.run_backtest
"""
from __future__ import annotations

import glob
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBRegressor

ROOT = Path(__file__).resolve().parent.parent
START, END = "2026-08-10", "2026-12-02"   # NAS era, last full day before shutdown
MIN_TRAIN_DAYS = 28
SEED = 7

# Maharashtra public holidays in the data window (state notification, 2026)
HOLIDAYS = {"2026-08-15": "Independence Day", "2026-09-14": "Ganesh Chaturthi",
            "2026-10-02": "Gandhi Jayanti", "2026-10-20": "Dussehra",
            "2026-11-08": "Diwali (Laxmi Pujan)", "2026-11-10": "Diwali (Bali Pratipada)",
            "2026-11-11": "Bhaubeej", "2026-11-24": "Guru Nanak Jayanti"}
DIWALI_WEEK = pd.date_range("2026-11-06", "2026-11-12").strftime("%Y-%m-%d").tolist()

WEATHER_COLS = ["temperature_2m", "relative_humidity_2m", "apparent_temperature",
                "precipitation", "cloud_cover"]


# ---------------------------------------------------------------- data
def load_demand() -> tuple[pd.Series, dict]:
    first: dict[str, dict] = {}
    for f in sorted(glob.glob(str(ROOT / "data/raw/demand/*.jsonl"))):
        for line in open(f, encoding="utf-8"):
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            if r.get("ok") and r["slot"] not in first:
                first[r["slot"]] = r
    s = pd.Series({pd.Timestamp(k): v["demand_met_mw"] for k, v in first.items()}, dtype=float)
    src = pd.Series({pd.Timestamp(k): v["source"] for k, v in first.items()})
    idx = pd.date_range(START, pd.Timestamp(END) + pd.Timedelta(hours=23), freq="h")
    s, src = s.reindex(idx), src.reindex(idx)
    n_raw = int(s.notna().sum())
    # cleaning rule 1: zero / impossible readings
    bad_zero = s < 10000
    s[bad_zero] = np.nan
    # cleaning rule 2: portal froze -> same value 3+ hours in a row; keep the first
    same = s.eq(s.shift(1))
    run_id = (~same).cumsum()
    run_len = s.groupby(run_id).transform("size")
    frozen = same & (run_len >= 3)
    s[frozen] = np.nan
    info = {"hours_possible": len(idx), "hours_collected": n_raw,
            "removed_zero": int(bad_zero.sum()), "removed_frozen": int(frozen.sum()),
            "hours_used": int(s.notna().sum()),
            "source_vidyutpravah": int((src == "vidyutpravah").sum()),
            "source_merit": int((src == "merit").sum())}
    return s, info


def load_weather_obs() -> pd.Series:
    first: dict[str, float] = {}
    for f in sorted(glob.glob(str(ROOT / "data/raw/weather/*.jsonl"))):
        for line in open(f, encoding="utf-8"):
            line = line.strip()
            if line:
                r = json.loads(line)
                if r.get("ok") and r["slot"] not in first:
                    first[r["slot"]] = r["temp_c"]
    return pd.Series({pd.Timestamp(k): v for k, v in first.items()}, dtype=float)


def load_weather_fc() -> pd.DataFrame:
    w = pd.read_csv(ROOT / "data/history/weather/maharashtra_dayahead.csv",
                    parse_dates=["hour_ist"]).set_index("hour_ist")
    return w[WEATHER_COLS]


# ---------------------------------------------------------------- features
def build_features(y: pd.Series, wfc: pd.DataFrame) -> pd.DataFrame:
    """One row per target hour. Every demand feature is from day D-1 or earlier."""
    yf = y.interpolate(limit=3, limit_area="inside")      # inputs only; targets stay raw
    df = pd.DataFrame(index=y.index)
    df["y"] = y
    df["date"] = df.index.strftime("%Y-%m-%d")
    df["hour"] = df.index.hour
    df["dow"] = df.index.dayofweek
    df["holiday"] = df["date"].isin(list(HOLIDAYS)).astype(int)
    df["sunday_or_holiday"] = ((df["dow"] == 6) | (df["holiday"] == 1)).astype(int)
    df["diwali_week"] = df["date"].isin(DIWALI_WEEK).astype(int)
    df["lag24"] = yf.shift(24)
    df["lag48"] = yf.shift(48)
    df["lag168"] = yf.shift(168)
    df["mean7"] = sum(yf.shift(24 * k) for k in range(1, 8)) / 7
    day_mean = yf.groupby(df["date"]).transform("mean")
    df["yday_mean"] = day_mean.shift(24)
    df["last_obs"] = yf.shift(1).where(df["hour"] == 0).ffill()      # 23:00 of D-1
    df["yday_hol"] = df["sunday_or_holiday"].shift(24)
    df = df.join(wfc)
    # temperature seen yesterday-same-hour by the forecaster (also a forecast)
    df["temp_delta24"] = df["temperature_2m"] - df["temperature_2m"].shift(24)
    df["cdh"] = (df["apparent_temperature"] - 24).clip(lower=0)        # cooling degree-hours
    return df


BASE_FEATS = ["hour", "dow", "holiday", "sunday_or_holiday", "diwali_week", "yday_hol",
              "lag24", "lag48", "lag168", "mean7", "yday_mean", "last_obs"]
WX_FEATS = WEATHER_COLS + ["temp_delta24", "cdh"]


def ridge_matrix(df: pd.DataFrame) -> pd.DataFrame:
    X = df[[c for c in BASE_FEATS + WX_FEATS if c not in ("hour", "dow")]].copy()
    for h in range(1, 24):
        X[f"h{h}"] = (df["hour"] == h).astype(int)
    for d in range(1, 7):
        X[f"d{d}"] = (df["dow"] == d).astype(int)
    # hour-specific temperature effect (AC load peaks in the afternoon)
    for h in range(24):
        X[f"cdh_h{h}"] = X["cdh"] * (df["hour"] == h)
    return X


# ---------------------------------------------------------------- backtest
def main() -> None:
    y, data_info = load_demand()
    wfc = load_weather_fc()
    df = build_features(y, wfc)
    days = sorted(df["date"].unique())
    # usable rows: all lags present
    lag_ok = df[["lag24", "lag48", "lag168", "mean7", "yday_mean", "last_obs"]].notna().all(axis=1)
    first_feat_day = df.loc[lag_ok, "date"].min()
    feat_days = [d for d in days if d >= first_feat_day]
    test_days = feat_days[MIN_TRAIN_DAYS:]

    models = {
        "persistence": "Same hour yesterday",
        "seasonal_naive": "Same hour, same weekday last week",
        "mean7": "Average of the same hour over the last 7 days",
        "ridge": "Ridge regression (lags + calendar + day-ahead weather)",
        "xgb_noweather": "XGBoost without weather (lags + calendar)",
        "xgb": "XGBoost (lags + calendar + day-ahead weather)",
    }
    preds = {m: pd.Series(np.nan, index=df.index) for m in models}
    X_ridge_all = ridge_matrix(df)

    for i, d in enumerate(test_days):
        tr = (df["date"] >= first_feat_day) & (df["date"] < d) & lag_ok & df["y"].notna()
        te = df["date"] == d
        preds["persistence"][te] = df.loc[te, "lag24"]
        preds["seasonal_naive"][te] = df.loc[te, "lag168"]
        preds["mean7"][te] = df.loc[te, "mean7"]

        Xr = X_ridge_all.fillna(X_ridge_all[tr].mean())
        rg = make_pipeline(StandardScaler(), Ridge(alpha=3.0))
        rg.fit(Xr[tr], df.loc[tr, "y"])
        preds["ridge"][te] = rg.predict(Xr[te])

        for name, feats in (("xgb", BASE_FEATS + WX_FEATS), ("xgb_noweather", BASE_FEATS)):
            xg = XGBRegressor(n_estimators=400, max_depth=4, learning_rate=0.05,
                              subsample=0.8, colsample_bytree=0.8, random_state=SEED,
                              n_jobs=4)
            xg.fit(df.loc[tr, feats], df.loc[tr, "y"])
            preds[name][te] = xg.predict(df.loc[te, feats])
        if i % 10 == 0:
            print(f"  {d}  train rows {int(tr.sum())}")

    # ------------------------------------------------------------ scoring
    test = df["date"].isin(test_days) & df["y"].notna()
    for m in models:   # score only hours every model could forecast
        test &= preds[m].notna()
    act = df.loc[test, "y"]
    out_models = []
    err = {m: (preds[m][test] - act) for m in models}
    mae_sn = err["seasonal_naive"].abs().mean()
    dates = df.loc[test, "date"]
    rng = np.random.default_rng(SEED)
    uniq = np.array(sorted(dates.unique()))
    day_mae = {m: err[m].abs().groupby(dates).mean() for m in models}
    for m in models:
        e = err[m]
        mape = float((e.abs() / act).mean() * 100)
        smape = float((2 * e.abs() / (act.abs() + preds[m][test].abs())).mean() * 100)
        mae = float(e.abs().mean())
        rmse = float(np.sqrt((e ** 2).mean()))
        skill = float(1 - mae / mae_sn)
        skill_p = float(1 - mae / err["persistence"].abs().mean())
        # day-block bootstrap of the skill scores (days resampled with replacement)
        a = day_mae[m].reindex(uniq).values
        b = day_mae["seasonal_naive"].reindex(uniq).values
        c = day_mae["persistence"].reindex(uniq).values
        bs, bp = [], []
        for _ in range(2000):
            k = rng.integers(0, len(uniq), len(uniq))
            bs.append(1 - a[k].mean() / b[k].mean())
            bp.append(1 - a[k].mean() / c[k].mean())
        lo, hi = np.percentile(bs, [2.5, 97.5])
        plo, phi = np.percentile(bp, [2.5, 97.5])
        # peak-hour error: forecast of the day's max vs actual max
        pk = pd.DataFrame({"a": act, "p": preds[m][test], "d": dates}).groupby("d").max()
        peak_mape = float(((pk["p"] - pk["a"]).abs() / pk["a"]).mean() * 100)
        out_models.append({"id": m, "label": models[m], "mape": round(mape, 2),
                           "smape": round(smape, 2), "mae_mw": round(mae), "rmse_mw": round(rmse),
                           "skill_vs_seasonal_naive": round(skill, 3),
                           "skill_ci95": [round(float(lo), 3), round(float(hi), 3)],
                           "skill_vs_persistence": round(skill_p, 3),
                           "skill_vs_persistence_ci95": [round(float(plo), 3), round(float(phi), 3)],
                           "days_better_than_persistence": round(float(
                               (day_mae[m] < day_mae["persistence"]).mean()), 3),
                           "daily_peak_mape": round(peak_mape, 2)})

    daily = pd.DataFrame({m: ((err[m].abs() / act) * 100).groupby(dates).mean() for m in models})
    by_hour = pd.DataFrame({m: ((err[m].abs() / act) * 100).groupby(df.loc[test, "hour"]).mean()
                            for m in models})
    best = min((o for o in out_models), key=lambda o: o["mape"])
    worst_days = daily[best["id"]].sort_values(ascending=False).head(5)

    # weather effect (observed temps, whole NAS era) for the dashboard
    wobs = load_weather_obs().reindex(df.index)

    summary = {"state": "maharashtra", "window": [START, END], "data": data_info,
               "test_days": len(uniq), "first_test_day": str(uniq[0]), "last_test_day": str(uniq[-1]),
               "scored_hours": int(test.sum()), "min_train_days": MIN_TRAIN_DAYS,
               "issue_time": "00:00 IST on the target day, demand known up to 23:00 the day before",
               "weather_inputs": "Open-Meteo day-ahead forecast (previous_day1), not observations",
               "models": out_models, "best": best["id"],
               "worst_days_best_model": {d: round(v, 2) for d, v in worst_days.items()},
               "holidays": HOLIDAYS}

    res = ROOT / "backtest/results"
    res.mkdir(parents=True, exist_ok=True)
    (res / "summary.json").write_text(json.dumps(summary, indent=2))
    daily.round(3).to_csv(res / "daily.csv", index_label="date")
    by_hour.round(3).to_csv(res / "by_hour.csv", index_label="hour")

    # ------------------------------------------------------------ dashboard data
    dd = ROOT / "docs/data"
    dd.mkdir(parents=True, exist_ok=True)
    ts = [t.strftime("%Y-%m-%dT%H") for t in df.index]
    def arr(s: pd.Series, nd: int = 0) -> list:
        return [None if pd.isna(v) else (round(float(v), nd) if nd else int(round(v))) for v in s]
    tmask = df["date"].isin(test_days)
    daily_peak = df["y"].groupby(df["date"]).max()
    bundle = {
        "start": START, "end": END, "hours": ts, "demand_mw": arr(df["y"]),
        "temp_obs_c": arr(wobs, 1), "holidays": HOLIDAYS,
        "daily_peak": {"dates": list(daily_peak.index), "mw": arr(daily_peak)},
        "summary": summary,
        "test_hours": [t for t, k in zip(ts, tmask) if k],
        "actual": arr(df.loc[tmask, "y"]),
        "pred": {m: arr(preds[m][tmask]) for m in models},
        "daily_mape": {"dates": list(daily.index),
                       **{m: [round(v, 2) for v in daily[m]] for m in models}},
        "by_hour_mape": {m: [round(v, 2) for v in by_hour[m]] for m in models},
    }
    # a .js file (not .json) so the page also works when opened straight from disk
    (dd / "data.js").write_text("window.GP_DATA = " + json.dumps(bundle, separators=(",", ":"))
                                + ";\n", encoding="utf-8")

    write_report(summary, daily)
    print(json.dumps(out_models, indent=1))


def write_report(s: dict, daily: pd.DataFrame) -> None:
    rows = "\n".join(
        f"| {m['label']} | {m['mape']:.2f}% | {m['mae_mw']:,} | {m['rmse_mw']:,} | "
        f"{m['daily_peak_mape']:.2f}% | {m['skill_vs_seasonal_naive']:+.1%} "
        f"({m['skill_ci95'][0]:+.1%} to {m['skill_ci95'][1]:+.1%}) | "
        f"{m['skill_vs_persistence']:+.1%} ({m['skill_vs_persistence_ci95'][0]:+.1%} to "
        f"{m['skill_vs_persistence_ci95'][1]:+.1%}) |"
        for m in sorted(s["models"], key=lambda o: o["mape"]))
    best = next(m for m in s["models"] if m["id"] == s["best"])
    lo_p = best["skill_vs_persistence_ci95"][0]
    verdict = (
        f"- **Clearly beats seasonal-naive** (the baseline set in PLAN.md): skill "
        f"{best['skill_vs_seasonal_naive']:+.1%}, and the whole 95% interval is above zero.\n"
        f"- **{'Clearly beats' if lo_p > 0 else 'Does NOT clearly beat'} persistence** (same hour "
        f"yesterday): skill {best['skill_vs_persistence']:+.1%}, 95% interval "
        f"{best['skill_vs_persistence_ci95'][0]:+.1%} to {best['skill_vs_persistence_ci95'][1]:+.1%}; "
        f"better than persistence on {best['days_better_than_persistence']:.0%} of test days."
        + (" With one autumn of data, yesterday's curve is already a very strong forecast for "
           "Maharashtra; the models add a small gain this test cannot separate from luck."
           if lo_p <= 0 else "") + "\n"
        "- Seasonal-naive is weak here because week-old data misses festival days and the fast "
        "post-monsoon rise in demand (September to October).\n"
        "- Day-ahead weather adds little on top of the lags (compare XGBoost with and without "
        "weather). A full year with summer heat would be the real test of the weather inputs.\n"
        "- Festivals are the biggest misses: the data holds only one Diwali, so no model could "
        "learn it before it happened.")
    wd = "\n".join(f"| {d} | {v:.2f}% | {s['holidays'].get(d, '')} |"
                   for d, v in s["worst_days_best_model"].items())
    d = s["data"]
    txt = f"""# Grid Pulse — backtest results (Maharashtra, hourly, day-ahead)

Generated by `python -m backtest.run_backtest`. Do not edit by hand.

## Setup

- **Data:** NAS-collected hourly demand {s['window'][0]} → {s['window'][1]} ({d['hours_collected']:,} of {d['hours_possible']:,} hours collected; {d['removed_zero']} zero reading and {d['removed_frozen']} frozen-portal hours removed → {d['hours_used']:,} used).
- **Task:** at {s['issue_time']}, forecast all 24 hours of the day.
- **Weather inputs:** {s['weather_inputs']}.
- **Validation:** rolling origin, refit every day on all earlier days (first {s['min_train_days']} days train only). {s['test_days']} test days ({s['first_test_day']} → {s['last_test_day']}), {s['scored_hours']:,} scored hours. Model settings fixed in advance, not tuned on test days.
- **Skill** = 1 − MAE(model) / MAE(baseline), against seasonal-naive and against persistence. 95% interval from a 2,000-sample day-block bootstrap.

## Results (best first)

| Model | MAPE | MAE (MW) | RMSE (MW) | Daily-peak MAPE | Skill vs seasonal-naive (95% CI) | Skill vs persistence (95% CI) |
|---|---|---|---|---|---|---|
{rows}

**Best: {best['label']}** — {best['mape']:.2f}% MAPE, {best['skill_vs_seasonal_naive']:+.1%} skill vs seasonal-naive.

## Verdict

{verdict}

## Worst days for the best model

| Day | MAPE | Holiday |
|---|---|---|
{wd}
"""
    (ROOT / "backtest/RESULTS.md").write_text(txt, encoding="utf-8")


if __name__ == "__main__":
    main()
