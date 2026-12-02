/* Grid Pulse dashboard: static, no libraries. Data: window.GP_DATA from data/data.js */
(function () {
  "use strict";
  const D = window.GP_DATA;
  const status = document.getElementById("status");
  if (!D) {
    status.hidden = false;
    status.textContent = "Could not load data/data.js. Run: python -m backtest.run_backtest";
    return;
  }
  const S = D.summary;
  const NS = "http://www.w3.org/2000/svg";
  const M = Object.fromEntries(S.models.map(m => [m.id, m]));
  const BEST = S.best;
  const NAMES = {
    persistence: "Persistence (yesterday)", seasonal_naive: "Seasonal-naive (last week)",
    mean7: "7-day average", ridge: "Ridge regression", xgb_noweather: "XGBoost, no weather",
    xgb: "XGBoost + weather"
  };
  const BASELINES = new Set(["persistence", "seasonal_naive", "mean7"]);
  // fixed colour per entity (never by rank)
  const COLOR = { actual: "var(--actual)", [BEST]: "var(--s1)", persistence: "var(--s2)", seasonal_naive: "var(--s3)" };

  const fmt = n => n == null ? "–" : Math.round(n).toLocaleString("en-IN");
  const pct = (x, d = 1) => (x * 100 >= 0 ? "+" : "−") + Math.abs(x * 100).toFixed(d) + "%";
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayLabel = iso => { const [, m, d] = iso.slice(0, 10).split("-"); return +d + " " + MON[+m - 1]; };
  const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const weekday = iso => WD[new Date(iso.slice(0, 10) + "T12:00:00").getDay()];

  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function niceTicks(lo, hi, n) {
    const span = hi - lo, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => span / s <= n) || mag * 10;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
    return out;
  }

  // ---------- tooltip
  const tip = document.getElementById("tip");
  function showTip(ev, title, rows) {
    tip.innerHTML = "";
    const t = document.createElement("div"); t.className = "t"; t.textContent = title; tip.appendChild(t);
    rows.forEach(r => {
      const row = document.createElement("div"); row.className = "r";
      const a = document.createElement("span");
      if (r.color) { const dot = document.createElement("i"); dot.className = "dot"; dot.style.background = r.color; a.appendChild(dot); }
      a.appendChild(document.createTextNode(r.name));
      const b = document.createElement("span"); b.textContent = r.value;
      row.append(a, b); tip.appendChild(row);
    });
    tip.hidden = false;
    const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
    let x = ev.clientX + pad, y = ev.clientY + pad;
    if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
    if (y + h > innerHeight - 8) y = ev.clientY - h - pad;
    tip.style.left = Math.max(8, x) + "px"; tip.style.top = Math.max(8, y) + "px";
  }
  const hideTip = () => { tip.hidden = true; };

  // ---------- line chart with crosshair
  function lineChart(host, o) {
    host.innerHTML = "";
    const W = Math.max(300, host.clientWidth), H = o.height || 260;
    const m = { l: 52, r: o.rightPad || 12, t: 10, b: 26 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": o.aria || "" }, host);
    const n = o.xs.length;
    let lo = Infinity, hi = -Infinity;
    o.series.forEach(s => s.values.forEach(v => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }));
    if (o.yMin != null) lo = o.yMin;
    const padY = (hi - lo) * 0.06; if (o.yMin == null) lo -= padY; hi += padY;
    const ticks = niceTicks(lo, hi, 5);
    lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks[ticks.length - 1]);
    const X = i => m.l + (n === 1 ? 0 : i / (n - 1)) * (W - m.l - m.r);
    const Y = v => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    ticks.forEach(t => {
      el("line", { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: "gridline" }, svg);
      const tx = el("text", { x: m.l - 6, y: Y(t) + 4, "text-anchor": "end" }, svg); tx.textContent = o.yFmt(t);
    });
    el("line", { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: "axis" }, svg);
    const every = o.xTickEvery(W);
    o.xs.forEach((x, i) => {
      if (!every(i)) return;
      el("line", { x1: X(i), x2: X(i), y1: H - m.b, y2: H - m.b + 4, class: "axis" }, svg);
      const tx = el("text", { x: X(i), y: H - m.b + 16, "text-anchor": "middle" }, svg); tx.textContent = o.xFmt(x, i);
    });
    (o.marks || []).forEach(mk => {
      const i = o.xs.indexOf(mk.x); if (i < 0) return;
      el("line", { x1: X(i), x2: X(i), y1: m.t, y2: H - m.b, class: "gridline", "stroke-dasharray": "2 3" }, svg);
      const tx = el("text", { x: X(i) + 3, y: m.t + 10 }, svg); tx.textContent = mk.label;
    });
    o.series.forEach(s => {
      let d = "", pen = false;
      s.values.forEach((v, i) => {
        if (v == null) { pen = false; return; }
        d += (pen ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1); pen = true;
      });
      const p = el("path", { d, fill: "none", "stroke-width": s.width || 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
      p.style.stroke = s.color;
      if (s.dash) p.setAttribute("stroke-dasharray", s.dash);
    });
    // hover
    const cross = el("line", { y1: m.t, y2: H - m.b, class: "cross", visibility: "hidden" }, svg);
    const dots = o.series.map(s => { const c = el("circle", { r: 4, visibility: "hidden", "stroke-width": 2 }, svg); c.style.fill = s.color; c.style.stroke = "var(--panel)"; return c; });
    const hit = el("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, class: "hit" }, svg);
    function move(ev) {
      const r = svg.getBoundingClientRect();
      const px = (ev.clientX - r.left) * (W / r.width);
      const i = Math.max(0, Math.min(n - 1, Math.round((px - m.l) / (W - m.l - m.r) * (n - 1))));
      cross.setAttribute("x1", X(i)); cross.setAttribute("x2", X(i)); cross.setAttribute("visibility", "visible");
      o.series.forEach((s, k) => {
        const v = s.values[i];
        if (v == null) { dots[k].setAttribute("visibility", "hidden"); return; }
        dots[k].setAttribute("cx", X(i)); dots[k].setAttribute("cy", Y(v)); dots[k].setAttribute("visibility", "visible");
      });
      showTip(ev, o.tipTitle(o.xs[i], i), o.series.map(s => ({ name: s.name, color: s.color, value: s.values[i] == null ? "no data" : o.tipFmt(s.values[i]) })));
    }
    function leave() { cross.setAttribute("visibility", "hidden"); dots.forEach(d => d.setAttribute("visibility", "hidden")); hideTip(); }
    hit.addEventListener("pointermove", move); hit.addEventListener("pointerdown", move);
    hit.addEventListener("pointerleave", leave);
  }

  function legend(host, items) {
    host.innerHTML = "";
    items.forEach(it => {
      const k = document.createElement("span"); k.className = "key";
      const sw = document.createElement("span"); sw.className = "sw" + (it.dash ? " dash" : "");
      sw.style.background = it.color; sw.style.color = it.color;
      k.append(sw, document.createTextNode(it.name)); host.appendChild(k);
    });
  }

  // ---------- stats
  const best = M[BEST];
  document.getElementById("badge").textContent = `Finished project · data ${dayLabel(D.start)} – ${dayLabel(D.end)} 2026`;
  document.getElementById("statHours").textContent = `${(S.data.hours_collected / S.data.hours_possible * 100).toFixed(1)}%`;
  document.getElementById("statHoursL").textContent = `of hours collected (${fmt(S.data.hours_collected)} of ${fmt(S.data.hours_possible)})`;
  document.getElementById("statMape").textContent = best.mape.toFixed(2) + "%";
  document.getElementById("statMapeL").textContent = `average hourly error, ${NAMES[BEST]}`;
  document.getElementById("statSkillSn").textContent = pct(best.skill_vs_seasonal_naive, 0);
  document.getElementById("statSkillP").textContent = pct(best.skill_vs_persistence, 0);
  if (best.skill_vs_persistence_ci95[0] <= 0)
    document.getElementById("statSkillPL").textContent = "better than yesterday's curve (not significant)";

  // ---------- charts
  const tickDays = (xs, W, minGap) => {
    const days = xs.length / 24, per = Math.max(1, Math.ceil(days / ((W - 64) / minGap)));
    const steps = [1, 2, 7, 14, 28, 56]; const step = steps.find(s => s >= per) || 56;
    return i => xs[i].endsWith("T00") && (Math.round(i / 24) % step === 0);
  };
  function drawAll() {
    const host = document.getElementById("chartAll");
    lineChart(host, {
      xs: D.hours, aria: "Hourly Maharashtra demand from " + D.start + " to " + D.end,
      series: [{ name: "Demand", color: "var(--s1)", values: D.demand_mw, width: 1.25 }],
      yFmt: v => (v / 1000) + " GW", tipFmt: v => fmt(v) + " MW",
      xTickEvery: W => tickDays(D.hours, W, 70), xFmt: x => dayLabel(x),
      tipTitle: x => `${weekday(x)} ${dayLabel(x)}, ${x.slice(11)}:00` + (D.holidays[x.slice(0, 10)] ? " · " + D.holidays[x.slice(0, 10)] : ""),
      marks: [{ x: "2026-11-08T00", label: "Diwali" }, { x: "2026-09-14T00", label: "Ganesh Chaturthi" }],
      height: 260
    });
  }

  function drawScores() {
    const host = document.getElementById("chartScores"); host.innerHTML = "";
    const ms = S.models.slice().sort((a, b) => a.mape - b.mape);
    const W = Math.max(300, host.clientWidth), rowH = 34, lab = Math.min(190, W * 0.42), H = ms.length * rowH + 8;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "MAPE per method" }, host);
    const max = Math.max(...ms.map(m => m.mape)) * 1.15;
    const X = v => lab + v / max * (W - lab - 12);
    ms.forEach((m, i) => {
      const y = i * rowH + 6;
      const t = el("text", { x: lab - 8, y: y + 15, "text-anchor": "end", class: "lbl" }, svg); t.textContent = NAMES[m.id];
      const r = el("rect", { x: lab, y, width: Math.max(2, X(m.mape) - lab), height: 20, rx: 4 }, svg);
      r.style.fill = BASELINES.has(m.id) ? "var(--base)" : "var(--s1)";
      const v = el("text", { x: X(m.mape) + 6, y: y + 15, class: "lbl" }, svg); v.textContent = m.mape.toFixed(2) + "%";
      const hit = el("rect", { x: 0, y: y - 4, width: W, height: rowH, class: "hit" }, svg);
      const rows = [
        { name: "MAPE", value: m.mape.toFixed(2) + "%" }, { name: "Average miss", value: fmt(m.mae_mw) + " MW" },
        { name: "vs last week", value: pct(m.skill_vs_seasonal_naive) }, { name: "vs yesterday", value: pct(m.skill_vs_persistence) }];
      hit.addEventListener("pointermove", ev => showTip(ev, NAMES[m.id], rows));
      hit.addEventListener("pointerleave", hideTip);
    });
    const tb = document.getElementById("scoreTable");
    tb.innerHTML = "<thead><tr><th>Method</th><th>MAPE</th><th>Avg miss (MW)</th><th>RMSE (MW)</th><th>Daily-peak MAPE</th><th>Skill vs last week (95% CI)</th><th>Skill vs yesterday (95% CI)</th></tr></thead>";
    const body = document.createElement("tbody");
    ms.forEach(m => {
      const tr = document.createElement("tr");
      [NAMES[m.id], m.mape.toFixed(2) + "%", fmt(m.mae_mw), fmt(m.rmse_mw), m.daily_peak_mape.toFixed(2) + "%",
        `${pct(m.skill_vs_seasonal_naive)} (${pct(m.skill_ci95[0])} to ${pct(m.skill_ci95[1])})`,
        `${pct(m.skill_vs_persistence)} (${pct(m.skill_vs_persistence_ci95[0])} to ${pct(m.skill_vs_persistence_ci95[1])})`
      ].forEach(c => { const td = document.createElement("td"); td.textContent = c; tr.appendChild(td); });
      body.appendChild(tr);
    });
    tb.appendChild(body);
    document.getElementById("scoreDesc").textContent =
      `Average hourly error (MAPE) over ${S.test_days} test days, ${dayLabel(S.first_test_day)} – ${dayLabel(S.last_test_day)}. Lower is better. Grey = simple baselines, blue = trained models. Hover a bar for details.`;
  }

  // forecast-vs-actual day explorer
  const testDays = D.daily_mape.dates;
  const DAY_SERIES = [
    { id: "actual", name: "Actual", color: COLOR.actual, width: 2.5 },
    { id: BEST, name: NAMES[BEST], color: COLOR[BEST] },
    { id: "persistence", name: NAMES.persistence, color: COLOR.persistence, dash: "5 4" },
    { id: "seasonal_naive", name: NAMES.seasonal_naive, color: COLOR.seasonal_naive, dash: "2 4" }
  ];
  const sel = document.getElementById("daySelect");
  testDays.forEach(d => { const op = document.createElement("option"); op.value = d; op.textContent = `${weekday(d)} ${dayLabel(d)}` + (D.holidays[d] ? " · " + D.holidays[d] : ""); sel.appendChild(op); });
  sel.value = "2026-11-08";
  if (!sel.value) sel.value = testDays[testDays.length - 1];
  function drawDay() {
    const d = sel.value, i0 = D.test_hours.indexOf(d + "T00");
    const pick = arr => arr.slice(i0, i0 + 24);
    const k = testDays.indexOf(d);
    const series = DAY_SERIES.map(s => ({ ...s, values: s.id === "actual" ? pick(D.actual) : pick(D.pred[s.id]) }));
    lineChart(document.getElementById("chartDay"), {
      xs: D.test_hours.slice(i0, i0 + 24), series, aria: "Forecast vs actual demand on " + d,
      yFmt: v => (v / 1000).toFixed(v % 1000 ? 1 : 0) + " GW", tipFmt: v => fmt(v) + " MW",
      xTickEvery: W => (i => i % (W < 500 ? 6 : 3) === 0), xFmt: x => x.slice(11) + ":00",
      tipTitle: x => `${dayLabel(x)}, ${x.slice(11)}:00`, height: 280
    });
    document.getElementById("dayDesc").textContent =
      `Error that day: ${NAMES[BEST]} ${D.daily_mape[BEST][k].toFixed(1)}%, yesterday's curve ${D.daily_mape.persistence[k].toFixed(1)}%, last week's curve ${D.daily_mape.seasonal_naive[k].toFixed(1)}%.` +
      (D.holidays[d] ? ` Holiday: ${D.holidays[d]}.` : "");
    document.getElementById("prevDay").disabled = k <= 0;
    document.getElementById("nextDay").disabled = k >= testDays.length - 1;
  }
  legend(document.getElementById("legendDay"), DAY_SERIES);
  sel.addEventListener("change", drawDay);
  document.getElementById("prevDay").addEventListener("click", () => { const k = testDays.indexOf(sel.value); if (k > 0) { sel.value = testDays[k - 1]; drawDay(); } });
  document.getElementById("nextDay").addEventListener("click", () => { const k = testDays.indexOf(sel.value); if (k < testDays.length - 1) { sel.value = testDays[k + 1]; drawDay(); } });

  const ERR_SERIES = [
    { id: BEST, name: NAMES[BEST], color: COLOR[BEST] },
    { id: "persistence", name: NAMES.persistence, color: COLOR.persistence, dash: "5 4" },
    { id: "seasonal_naive", name: NAMES.seasonal_naive, color: COLOR.seasonal_naive, dash: "2 4" }
  ];
  function drawDaily() {
    lineChart(document.getElementById("chartDaily"), {
      xs: testDays, series: ERR_SERIES.map(s => ({ ...s, values: D.daily_mape[s.id] })), yMin: 0,
      aria: "Daily MAPE per test day", yFmt: v => v + "%", tipFmt: v => v.toFixed(1) + "%",
      xTickEvery: W => (i => i % (W < 420 ? 21 : 14) === 0), xFmt: x => dayLabel(x),
      tipTitle: x => `${weekday(x)} ${dayLabel(x)}` + (D.holidays[x] ? " · " + D.holidays[x] : ""), height: 240
    });
    legend(document.getElementById("legendDaily"), ERR_SERIES);
  }
  function drawHour() {
    const hrs = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
    lineChart(document.getElementById("chartHour"), {
      xs: hrs, series: ERR_SERIES.map(s => ({ ...s, values: D.by_hour_mape[s.id] })), yMin: 0,
      aria: "MAPE by hour of day", yFmt: v => v + "%", tipFmt: v => v.toFixed(1) + "%",
      xTickEvery: () => (i => i % 3 === 0), xFmt: x => x + ":00", tipTitle: x => x + ":00", height: 240
    });
    legend(document.getElementById("legendHour"), ERR_SERIES);
  }

  function drawScatter() {
    const host = document.getElementById("chartScatter"); host.innerHTML = "";
    const pts = [];
    D.hours.forEach((h, i) => { const t = D.temp_obs_c[i], y = D.demand_mw[i]; if (t != null && y != null) pts.push([t, y, h]); });
    const W = Math.max(300, host.clientWidth), H = 260, m = { l: 52, r: 12, t: 10, b: 30 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Temperature vs demand, hourly" }, host);
    const tx = pts.map(p => p[0]), ty = pts.map(p => p[1]);
    let x0 = Math.floor(Math.min(...tx)), x1 = Math.ceil(Math.max(...tx));
    const yt = niceTicks(Math.min(...ty) * 0.97, Math.max(...ty) * 1.02, 5);
    const y0 = yt[0], y1 = yt[yt.length - 1];
    const X = v => m.l + (v - x0) / (x1 - x0) * (W - m.l - m.r), Y = v => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
    yt.forEach(t => { el("line", { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: "gridline" }, svg); const a = el("text", { x: m.l - 6, y: Y(t) + 4, "text-anchor": "end" }, svg); a.textContent = (t / 1000) + " GW"; });
    niceTicks(x0, x1, 6).forEach(t => { const a = el("text", { x: X(t), y: H - m.b + 16, "text-anchor": "middle" }, svg); a.textContent = t + "°C"; });
    el("line", { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: "axis" }, svg);
    const g = el("g", {}, svg);
    pts.forEach(p => { const c = el("circle", { cx: X(p[0]).toFixed(1), cy: Y(p[1]).toFixed(1), r: 2, "fill-opacity": 0.35 }, g); c.style.fill = "var(--s1)"; });
    const ring = el("circle", { r: 5, visibility: "hidden", fill: "none", "stroke-width": 2 }, svg); ring.style.stroke = "var(--text)";
    const hit = el("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, class: "hit" }, svg);
    hit.addEventListener("pointermove", ev => {
      const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) * W / r.width, py = (ev.clientY - r.top) * W / r.width;
      let bestP = null, bd = 1e9;
      pts.forEach(p => { const d = (X(p[0]) - px) ** 2 + (Y(p[1]) - py) ** 2; if (d < bd) { bd = d; bestP = p; } });
      if (!bestP || bd > 400) { ring.setAttribute("visibility", "hidden"); hideTip(); return; }
      ring.setAttribute("cx", X(bestP[0])); ring.setAttribute("cy", Y(bestP[1])); ring.setAttribute("visibility", "visible");
      showTip(ev, `${dayLabel(bestP[2])}, ${bestP[2].slice(11)}:00`, [{ name: "Demand", value: fmt(bestP[1]) + " MW" }, { name: "Temperature", value: bestP[0].toFixed(1) + "°C" }]);
    });
    hit.addEventListener("pointerleave", () => { ring.setAttribute("visibility", "hidden"); hideTip(); });
  }

  // ---------- text
  function li(ul, html) { const l = document.createElement("li"); l.innerHTML = html; ul.appendChild(l); }
  const v = document.getElementById("verdict");
  const p = M.persistence, sn = M.seasonal_naive;
  li(v, `<strong>The models clearly beat last week's curve.</strong> ${NAMES[BEST]} misses by ${best.mape.toFixed(2)}% on average, against ${sn.mape.toFixed(2)}% for seasonal-naive: ${pct(best.skill_vs_seasonal_naive, 0)} skill, 95% range ${pct(best.skill_ci95[0], 0)} to ${pct(best.skill_ci95[1], 0)}.`);
  li(v, best.skill_vs_persistence_ci95[0] > 0
    ? `<strong>They also beat yesterday's curve</strong> (${pct(best.skill_vs_persistence, 0)}).`
    : `<strong>They do not clearly beat yesterday's curve.</strong> Persistence misses by ${p.mape.toFixed(2)}%; the best model is ${pct(best.skill_vs_persistence, 0)} better, but the 95% range (${pct(best.skill_vs_persistence_ci95[0], 0)} to ${pct(best.skill_vs_persistence_ci95[1], 0)}) includes zero, and it wins on only ${Math.round(best.days_better_than_persistence * 100)}% of days. Yesterday is already a very strong guess for Maharashtra.`);
  li(v, `<strong>Weather adds little in autumn.</strong> XGBoost scores ${M.xgb.mape.toFixed(2)}% with day-ahead weather and ${M.xgb_noweather.mape.toFixed(2)}% without. Summer heat would be the real test.`);
  li(v, `<strong>Festivals are the big misses.</strong> The data holds one Diwali, so no model could learn it before it happened. Worst day: ${dayLabel(Object.keys(S.worst_days_best_model)[0])}, ${Object.values(S.worst_days_best_model)[0].toFixed(1)}%.`);

  const md = document.getElementById("method");
  li(md, `<strong>Data:</strong> a script on a home server (Synology NAS) read live Maharashtra demand every hour from ${dayLabel(D.start)} to ${dayLabel(D.end)} 2026 and saved it to the public repo. ${fmt(S.data.hours_collected)} of ${fmt(S.data.hours_possible)} hours collected. ${S.data.removed_zero} zero reading and ${S.data.removed_frozen} hours where the portal froze (same value 3+ hours) were removed.`);
  li(md, `<strong>Task:</strong> at midnight, forecast all 24 hours of the coming day, using demand up to 23:00 the day before.`);
  li(md, `<strong>Weather:</strong> the day-ahead weather <em>forecast</em> (Open-Meteo previous-day runs), not the weather that actually happened, so the test never peeks at the future.`);
  li(md, `<strong>Rolling test:</strong> for each of ${S.test_days} test days, every model was retrained on all earlier days only. The first ${S.min_train_days} days were training only. Model settings were fixed before the test, not tuned on it.`);
  li(md, `<strong>Baselines:</strong> persistence (same hour yesterday), seasonal-naive (same hour, same weekday last week) and a 7-day average. <strong>Skill</strong> = 1 − model error ÷ baseline error; 95% ranges from a 2,000-sample bootstrap over days.`);
  li(md, `<strong>Models:</strong> ridge regression and XGBoost on yesterday's and last week's demand, the hour, weekday, Maharashtra public holidays, and the weather forecast.`);

  // ---------- draw + redraw on resize
  function drawAllCharts() { drawAll(); drawScores(); drawDay(); drawDaily(); drawHour(); drawScatter(); }
  drawAllCharts();
  let lastW = innerWidth, rt;
  addEventListener("resize", () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(rt); rt = setTimeout(drawAllCharts, 150); });
})();
