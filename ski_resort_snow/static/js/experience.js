/**
 * Sierra Snow: interactive layer
 *  - Mountain cross-section hero (snow level paints the slope, freezing
 *    level, DGZ cloud band, per-elevation accumulation pills)
 *  - Particle snowfall whose rate, drift and phase follow the forecast hour
 *    (flakes turn to rain below the snow level)
 *  - 48h scrubber with play/pause
 *  - Verdict card (headline, best window to ride)
 *  - 7-day outlook strip that follows the elevation toggle
 *  - Source popover, scroll-spy nav, keyboard shortcuts, entry motion
 */
(() => {
  const VB_W = 800, VB_H = 400;
  const TX = { base: 150, mid: 390, summit: 575 };
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let state = { resort: null, hour: 0, playing: null, tl: {}, profile: [] };
  const SPEEDS = [1, 2, 4, 8], STEP_MS = 260;   // one forecast hour every 260 ms at 1x

  // ---- sky: color from the sun's elevation at the resort for the hour shown ----
  function sunElevation(date, lat, lon) {
    const rad = Math.PI / 180, d = date.getTime() / 86400000 - 10957.5;   // days from J2000.0
    const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, e = (23.439 - 0.00000036 * d) * rad;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
    const gmst = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
    const ha = (gmst * 15 + lon) * rad - ra;
    return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
  }
  // [sun elevation (deg), top, middle, horizon]
  const SKY = [
    [-18, "#050a16", "#08111f", "#0c1729"],
    [-10, "#08132a", "#0d1c38", "#16264a"],
    [-4, "#13254b", "#2a3561", "#6b4a63"],
    [0, "#24407a", "#4d5d8c", "#c27a5e"],
    [5, "#2f5d9a", "#5f87bb", "#e2ae82"],
    [14, "#2b5f9e", "#4f88c2", "#93bde2"],
    [40, "#2a62a8", "#4a8acb", "#8dbbe6"],
  ];
  const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const mix = (a, b, f) => { const x = hex(a), y = hex(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * f)).join(",")})`; };
  const mixRgb = (rgb, b, f) => { const x = rgb.match(/\d+/g).map(Number), y = hex(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * f)).join(",")})`; };
  function skyColors(elev, cloud) {
    let k = 0;
    while (k < SKY.length - 2 && elev > SKY[k + 1][0]) k++;
    const a = SKY[k], b = SKY[k + 1];
    const f = Math.max(0, Math.min(1, (elev - a[0]) / (b[0] - a[0])));
    let cols = [1, 2, 3].map(i => mix(a[i], b[i], f));
    if (cloud > 0) {   // overcast flattens the sky toward gray, more so in daylight
      const gray = elev > 0 ? "#6b7685" : "#141a24", w = Math.min(0.75, cloud / 100 * (elev > 0 ? 0.75 : 0.5));
      cols = cols.map(c => mixRgb(c, gray, w));
    }
    return cols;
  }
  function paintSky(time, resort, cloud) {
    const c = (resort && resort.coordinates) || { latitude: 39.2, longitude: -120.24 };
    const el = sunElevation(time, c.latitude, c.longitude);
    const cols = skyColors(el, cloud ?? 0);
    ["sky-top", "sky-mid", "sky-hor"].forEach((id, i) => { const s = $(id); if (s) s.style.stopColor = cols[i]; });
    const stars = $("sky-stars");
    if (stars) stars.style.opacity = (Math.max(0, Math.min(1, (-el - 6) / 10)) * (1 - Math.min(1, (cloud ?? 0) / 85))).toFixed(2);
    const stage = $("scene-stage");
    if (stage) stage.dataset.sun = el > 0 ? "day" : el > -6 ? "twilight" : "night";
    return el;
  }
  function starField() {
    let s = "";
    for (let i = 0; i < 46; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453 % 1 + 1) % 1 * 800, y = (Math.sin(i * 78.233) * 12543.123 % 1 + 1) % 1 * 190;
      s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(0.5 + (i % 3) * 0.35).toFixed(2)}" fill="#e2e8f0" opacity="${(0.35 + (i % 5) * 0.12).toFixed(2)}"/>`;
    }
    return s;
  }
  state.speed = (() => { try { const v = +localStorage.getItem("snow.playSpeed"); return SPEEDS.includes(v) ? v : 1; } catch (e) { return 1; } })();

  // ---------------------------------------------------------------- helpers
  const $ = id => document.getElementById(id);
  const fmtIn = v => U.snow(v ?? 0);
  const fmtFt = v => (v == null ? "n/a" : `${Math.round(v).toLocaleString()} ft`);
  const dayName = d => d.toLocaleDateString([], { weekday: "long" });      // in text
  const dayAxis = d => d.toLocaleDateString([], { weekday: "short" });      // on chart axes only
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const hourName = d => d.toLocaleTimeString([], { hour: "numeric" });
  const compass = deg => ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"][Math.round(deg / 22.5) % 16];

  // Elevation (ft) -> viewBox y. Two linear segments: 4k-10k gets most of
  // the height so the mountain reads; 10k-18k is compressed for the DGZ.
  // The lower segment starts at 4,000 ft (Tahoe), or lower for a site whose base is under 5,500 ft.
  let yLo = 4000;
  function yOf(ft) {
    if (ft == null) return null;
    if (ft <= 10000) return 380 - (Math.max(yLo - 1000, ft) - yLo) / (10000 - yLo) * 250;
    return 130 - (Math.min(19000, ft) - 10000) / 8000 * 112;
  }

  function seeded(i) { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); }

  // ---------------------------------------------------------------- conditions text
  /* Builds a factual description of one forecast hour. Criteria:
     snow rate (in/hr): light < 0.5, moderate 0.5-1, heavy >= 1
     rain/mix liquid rate (in/hr): light < 0.10, moderate 0.10-0.30, heavy > 0.30 (AMS glossary)
     no precipitation: < 0.005 in/hr liquid; sky from cloud cover (NWS): clear < 6%,
       mostly clear < 31%, partly cloudy < 56%, mostly cloudy < 94%, overcast >= 94%
     high wind: sustained >= 40 mph or gust >= 58 mph (NWS High Wind Warning thresholds) */
  const Conditions = {
    precip(st) {
      const liq = st.precip_in || 0, snow = st.snowfall_rate_in_hr || 0, ph = st.precip_phase;
      if (liq < 0.005 || ph === "dry") {
        const cc = st.cloud_cover_pct;
        const sky = cc == null ? "" : cc < 6 ? "clear" : cc < 31 ? "mostly clear" : cc < 56 ? "partly cloudy" : cc < 94 ? "mostly cloudy" : "overcast";
        return { kind: "none", text: `No precipitation${sky ? `, ${sky} (${Math.round(cc)}% cloud)` : ""}`, pop: st.precip_probability };
      }
      if (ph === "ice") return { kind: "ice", text: `Sleet/freezing rain risk, ${U.liquid(liq)}/hr liquid` };
      if (ph === "snow") {
        const cat = snow >= 1 ? "Heavy" : snow >= 0.5 ? "Moderate" : "Light";
        return { kind: "snow", text: `${cat} snow ${U.snow(snow, snow >= 1 ? 1 : 2)}/hr${st.slr != null ? `, SLR ${st.slr}:1` : ""}` };
      }
      const cat = liq > 0.30 ? "Heavy" : liq >= 0.10 ? "Moderate" : "Light";
      return { kind: ph, text: `${cat} ${ph === "mix" ? "rain/snow" : "rain"} ${U.liquid(liq)}/hr liquid${ph === "mix" ? `, ${Math.round((st.snow_fraction || 0) * 100)}% as snow` : ""}` };
    },
    wind(st) {
      const hw = (st.wind_mph || 0) >= 40 || (st.gust_mph || 0) >= 58;
      return `${st.wind_dir_deg != null ? compass(st.wind_dir_deg) + " " : ""}${Math.round(st.wind_mph || 0)} mph, gusts ${Math.round(st.gust_mph || 0)}${hw ? " (high-wind criteria)" : ""}`;
    },
  };
  window.Conditions = Conditions;

  // ---------------------------------------------------------------- mountain
  function ridgePath(el) {
    const b = el.base_ft, m = el.mid_ft, s = el.summit_ft;
    const lerp = (a, c, t) => a + (c - a) * t;
    const pts = [
      [0, yOf(b) + 8], [70, yOf(b) + 3], [TX.base, yOf(b)],
      [215, yOf(lerp(b, m, 0.32)) - 6], [265, yOf(lerp(b, m, 0.55)) + 5], [330, yOf(lerp(b, m, 0.86)) - 5],
      [TX.mid, yOf(m)],
      [440, yOf(lerp(m, s, 0.35)) + 6], [490, yOf(lerp(m, s, 0.62)) - 6], [535, yOf(lerp(m, s, 0.86)) + 2],
      [TX.summit, yOf(s)],
      [612, yOf(s - 260)], [645, yOf(s - 600) + 6], [690, yOf(lerp(b, s, 0.5))], [745, yOf(lerp(b, s, 0.36)) + 4], [800, yOf(lerp(b, s, 0.3))]
    ];
    // add small jaggies between points
    const out = [];
    pts.forEach((p, i) => {
      out.push(p);
      const q = pts[i + 1];
      if (!q) return;
      for (let k = 1; k < 3; k++) {
        const t = k / 3;
        out.push([lerp(p[0], q[0], t), lerp(p[1], q[1], t) + (seeded(i * 7 + k) - 0.5) * 7]);
      }
    });
    return "M" + out.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" L") + ` L800,${VB_H} L0,${VB_H} Z`;
  }



  // Faint couloir/gully strokes running down-slope from the ridge for texture
  function gullies(el) {
    let g = "";
    [[230, 0.35], [300, 0.6], [350, 0.85], [455, 0.4], [515, 0.7], [600, 0.95], [640, 0.8]].forEach(([x, k], i) => {
      const top = yOf(el.base_ft + (el.summit_ft - el.base_ft) * k) + 6;
      const len = 40 + seeded(i + 3) * 60;
      const dx = (x < TX.summit ? -1 : 1) * (8 + seeded(i) * 14);
      g += `<path d="M${x},${top} q${dx / 2},${len / 2} ${dx},${len}" stroke="rgba(15,23,42,0.28)" stroke-width="${1.5 + seeded(i + 9) * 2}" fill="none" stroke-linecap="round"/>`;
    });
    return g;
  }

  function buildScene(resort) {
    const svg = $("mountain-svg");
    if (!svg) return;
    const el = resort.elevations || { base_ft: 6200, mid_ft: 8000, summit_ft: 9000 };
    yLo = Math.max(0, Math.min(4000, Math.floor((el.base_ft - 1500) / 1000) * 1000));
    const ticks = [...Array(Math.max(0, (5000 - yLo) / 1000 - 1)).keys()].map(i => yLo + 1000 * (i + 1))
      .concat([5000, 6000, 7000, 8000, 9000, 10000, 12000, 14000, 16000, 18000]);
    const pill = (tier, label) => `
      <g class="mtn-pill" id="pill-${tier}" transform="translate(${TX[tier]},${yOf(el[`${tier}_ft`]) - 36})">
        <rect x="-58" y="-28" width="116" height="50" rx="10"/>
        <text text-anchor="middle" y="-10" fill="#94a3b8" font-size="9.5" font-weight="600">${label} ${el[`${tier}_ft`].toLocaleString()} ft</text>
        <text text-anchor="middle" y="8" fill="#fff" font-size="15" font-weight="700"><tspan id="pill-${tier}-val">--</tspan><tspan dx="8" fill="#fcd34d" id="pill-${tier}-temp">--</tspan></text>
        <path d="M-5,22 L0,28 L5,22 Z" fill="rgba(7,11,20,.82)"/>
      </g>
      <circle cx="${TX[tier]}" cy="${yOf(el[`${tier}_ft`])}" r="5" fill="#0b1220" stroke="#fff" stroke-width="2"/>
      <circle cx="${TX[tier]}" cy="${yOf(el[`${tier}_ft`])}" r="2.5" id="dot-${tier}" fill="#7dd3fc"/>`;

    svg.innerHTML = `
      <defs>
        <linearGradient id="skyFill" x1="0" y1="0" x2="0" y2="1"><stop id="sky-top" offset="0" style="stop-color:#08111f"/><stop id="sky-mid" offset=".55" style="stop-color:#0e1c33"/><stop id="sky-hor" offset="1" style="stop-color:#13233c"/></linearGradient>
        <linearGradient id="mtnFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#26364f"/><stop offset="1" stop-color="#0d1626"/></linearGradient>
        <linearGradient id="backFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b2a42"/><stop offset="1" stop-color="#101b2e"/></linearGradient>
        <linearGradient id="snowFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8fbff" stop-opacity=".92"/><stop offset=".55" stop-color="#d6ecfb" stop-opacity=".62"/><stop offset="1" stop-color="#a9d3f0" stop-opacity=".4"/></linearGradient>
        <linearGradient id="snowFillBack" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dbeafe" stop-opacity=".42"/><stop offset="1" stop-color="#93c5fd" stop-opacity=".16"/></linearGradient>
        <linearGradient id="shade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset=".72" stop-color="#000" stop-opacity="0"/><stop offset=".73" stop-color="#020617" stop-opacity=".28"/><stop offset="1" stop-color="#020617" stop-opacity=".38"/></linearGradient>
        <clipPath id="clipFront"><path d="${ridgePath(el)}"/></clipPath>
        <filter id="soft" x="-10%" y="-60%" width="120%" height="220%"><feGaussianBlur stdDeviation="7"/></filter>
        <pattern id="dgzHatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="#e0f2fe" stroke-width="1.4" stroke-opacity=".35"/></pattern>
      </defs>

      <rect x="0" y="0" width="800" height="${VB_H}" fill="url(#skyFill)"/>
      <g id="sky-stars" style="opacity:0">${starField()}</g>
      <g opacity=".9">${ticks.map(t => `<line x1="34" x2="800" y1="${yOf(t)}" y2="${yOf(t)}" stroke="rgba(255,255,255,0.035)"/>
        <text x="8" y="${yOf(t) + 3}" fill="#52627a" font-size="9" font-family="JetBrains Mono, monospace">${t / 1000}k</text>`).join("")}
        <path d="M24,${yOf(10000) + 3} l6,-3 M24,${yOf(10000) + 7} l6,-3" stroke="#52627a"/>
      </g>

      <g id="dgz-band">
        <rect id="dgz-cloud" x="20" width="760" rx="30" fill="#7dd3fc" filter="url(#soft)"/>
        <rect id="dgz-hatch" x="40" width="720" fill="url(#dgzHatch)"/>
      </g>

      <path d="${ridgePath(el)}" fill="url(#mtnFill)" stroke="rgba(255,255,255,0.08)"/>
      <g clip-path="url(#clipFront)">
        <rect x="0" y="0" width="800" height="${VB_H}" fill="url(#shade)"/>
        ${gullies(el)}
      </g>
      <path d="${ridgePath(el).split(" L800," + VB_H)[0]}" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="1.2"/>

    `;
    const ov = $("mountain-overlay");
    if (ov) ov.innerHTML = `
      <text id="dgz-label" x="96" fill="#bae6fd" font-size="11" font-weight="700" style="paint-order:stroke" stroke="#0a1426" stroke-width="3">Dendrite zone</text>
      <g class="mtn-line" id="fz-line">
        <line x1="34" x2="800" y1="0" y2="0" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="6 5" opacity=".9"/>
        <text x="76" y="-6" text-anchor="start" fill="#fcd34d" font-size="10.5" font-weight="700" style="paint-order:stroke" stroke="#0a1426" stroke-width="3" id="fz-text">Freezing</text>
      </g>


      ${pill("base", "Base")}${pill("mid", "Mid")}${pill("summit", "Summit")}
    `;
  }

  function updateScene(h) {
    const r = state.resort;
    if (!r) return;
    updateIndices(h);
    const tl = state.tl, prof = state.profile[h] || {};
    const el = r.elevations || {};

    // snow level paints the mountain
    const sl = prof.snow_level_ft ?? (tl.summit[h] || {}).snow_level_ft;
    const fz = prof.freezing_level_ft;

    const fzg = $("fz-line"); if (fzg) { fzg.style.transform = `translateY(${yOf(fz ?? 3000)}px)`; fzg.style.opacity = fz ? 1 : 0; }
    $("fz-text") && ($("fz-text").textContent = `Freezing ${fmtFt(fz)}`);

    // DGZ
    const cloud = $("dgz-cloud"), hatch = $("dgz-hatch"), lbl = $("dgz-label");
    if (prof.dgz_base_ft != null && prof.dgz_top_ft != null && cloud) {
      const y1 = yOf(prof.dgz_top_ft), y2 = yOf(prof.dgz_base_ft);
      const rh = (prof.dgz_rh_pct ?? 50) / 100;
      const cross = (prof.dgz_rh_pct ?? 0) >= 85 && (prof.dgz_lift_cm_s ?? 0) >= 10;
      cloud.setAttribute("y", y1); cloud.setAttribute("height", Math.max(6, y2 - y1));
      cloud.setAttribute("opacity", Math.max(0.08, (rh - 0.45) * 0.8).toFixed(2));
      hatch.setAttribute("y", y1 + 3); hatch.setAttribute("height", Math.max(2, y2 - y1 - 6));
      hatch.setAttribute("opacity", cross ? 1 : 0);
      lbl.setAttribute("y", (y1 + y2) / 2 + 4);
      lbl.textContent = `Dendrite zone · ${prof.dgz_rh_pct ?? "?"}% RH · ${cross ? "saturated and rising" : (prof.dgz_lift_cm_s ?? 0) >= 0 ? "weak lift" : "sinking"}`;
      $("dgz-band").style.opacity = 1; lbl.style.opacity = 1;
    } else if ($("dgz-band")) { $("dgz-band").style.opacity = 0; if (lbl) lbl.style.opacity = 0; }

    // pills
    ["base", "mid", "summit"].forEach(t => {
      const st = (tl[t] || [])[h] || {};
      const v = $(`pill-${t}-val`); if (v) v.textContent = U.metricSnow() ? `${U.snowBare(st.cumulative_snow_inches ?? 0)} cm` : `${U.snowBare(st.cumulative_snow_inches ?? 0)} in`;
      const ob = h === 0 && window.Obs ? Obs.forTier(r, t) : null;
      const tt = $(`pill-${t}-temp`); if (tt) tt.textContent = ob ? `${U.temp(ob.temp_f)}*` : U.temp(st.temp_f);
      const d = $(`dot-${t}`); if (d) d.setAttribute("fill", { snow: "#7dd3fc", mix: "#c084fc", rain: "#4ade80", ice: "#fb7185" }[st.precip_phase] || "#475569");
      const pillEl = $(`pill-${t}`); if (pillEl) pillEl.style.opacity = t === window.__snowTier ? 1 : 0.88;
    });

    // readout chips + dynamic title
    const sm = (tl.summit || [])[h] || {}, bs = (tl.base || [])[h] || {};
    const d = new Date(sm.time || Date.now());
    paintSky(d, r, sm.cloud_cover_pct);
    const rate = sm.snowfall_rate_in_hr || 0;
    const tier = window.__snowTier || "summit";
    const ts = (tl[tier] || [])[h] || sm;
    const pc = Conditions.precip(ts);
    const tierName = { base: "Base", mid: "Mid", summit: "Summit" }[tier];
    $("scene-title").textContent = `${tierName} ${(el[`${tier}_ft`] || 0).toLocaleString()} ft: ${pc.text}${pc.kind === "none" && pc.pop != null ? ` · ${pc.pop}% chance of precipitation` : ""}`;
    $("scene-eyebrow").textContent = `${r.short_name || r.name} · ${dayName(d)} ${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${hourName(d)} · +${h} h · ${((r.sources || {}).open_meteo || {}).model ? r.sources.open_meteo.model.label : "model"}`;

    const ro = $("scene-readout");
    const obT = h === 0 && window.Obs ? Obs.forTier(r, tier) : null;
    const pm = ((r.sources || {}).open_meteo || {}).profile_model;
    if (ro) ro.innerHTML = `
      <span class="chip"><svg><use href="#i-wind"/></svg>${obT
        ? `${tierName} wind (station, ${obT.observed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}) ${obT.wind_dir || ""} ${Math.round(obT.wind_mph ?? 0)} mph, gusts ${Math.round(obT.gust_mph ?? 0)}`
        : `${tierName} wind ${Conditions.wind(ts)}`}</span>
      ${fz ? `<span class="chip">Freezing level ${fmtFt(fz)}${pm ? ` (${pm.label})` : ""}</span>` : ""}`;

    // footnote for the station readings shown at hour 0
    const foot = $("scene-foot");
    if (foot) {
      const obs = h === 0 && window.Obs ? ["base", "mid", "summit"].map(t => [t, Obs.forTier(r, t)]).filter(x => x[1]) : [];
      foot.hidden = !obs.length;
      if (obs.length) {
        const nm = ob => String(ob.name || "").replace(/,?\s*el\.\s*[\d,]+'?\s*$/i, "");
        const at = obs[0][1].observed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const model = ((r.sources || {}).open_meteo || {}).model;
        const names = obs.map(([, ob]) => `${nm(ob)}${ob.elevation_ft ? ` (${ob.elevation_ft.toLocaleString()} ft)` : ""}`);
        foot.textContent = `* Measured at the resort's weather stations at ${at}: ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}.\n`
          + `Hour 0 shows these readings; from hour 1 on, every value is the ${model ? model.label : "selected model's"} forecast.`;
      }
    }

    // scrubber UI
    document.querySelectorAll(".hour-scrubber").forEach(rng => { rng.value = h; rng.style.setProperty("--p", `${(h / Math.max(1, rng.max)) * 100}%`); });
    document.querySelectorAll("[data-scrub-time]").forEach(el => { el.textContent = h === 0 ? `Now · ${hourName(d)}` : `${dayName(d)} ${hourName(d)} · +${h}h`; });

    if (window.Panels) window.Panels.onHour(h);

    // particles follow this hour
    snowFx.setConditions({
      liquid: sm.precip_in || 0,
      windMph: sm.wind_mph || 0,
      windDir: sm.wind_dir_deg ?? 225,
      snowLevelY: sm.precip_phase === "rain" ? -999 : 999,
      rainLevelY: sm.precip_phase === "rain" ? -999 : 999
    });
  }

  function buildScrubDays() {
    const tl = state.tl.summit || [];
    if (!tl.length) return;
    const n = tl.length - 1;
    const html = tl.map((x, i) => {
      const d = new Date(x.time);
      return d.getHours() === 0 ? `<span style="left:${(i / n) * 100}%">${dayAxis(d)}</span>` : "";
    }).join("");
    document.querySelectorAll("[data-scrub-days]").forEach(box => { box.innerHTML = html; });
    document.querySelectorAll(".hour-scrubber").forEach(r => { r.max = n; });
  }

  // ---------------------------------------------------------------- particles
  const snowFx = (() => {
    const canvas = $("snow-canvas");
    const ctx = canvas ? canvas.getContext("2d") : null;
    let W = 0, H = 0, dpr = 1, scale = 1, offY = 0, flakes = [], cond = { liquid: 0, windMph: 0, windDir: 225, snowLevelY: 999, rainLevelY: 999 };
    let enabled = true, visible = true, raf = null, last = 0;

    function resize() {
      if (!canvas) return;
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = r.width; H = r.height;
      canvas.width = W * dpr; canvas.height = H * dpr;
      scale = Math.max(W / VB_W, H / VB_H);
      offY = (H - VB_H * scale) / 2;
    }
    const target = () => Math.round(Math.min(340, cond.liquid * 1400 + (cond.liquid > 0.004 ? 25 : 0)));
    function spawn(top) {
      return { x: Math.random() * W, y: top ? -10 : Math.random() * H, r: 0.8 + Math.random() * 2.2, v: 0.6 + Math.random() * 0.8, ph: Math.random() * 6.28 };
    }
    function frame(t) {
      raf = null;
      if (!ctx || !enabled || !visible) return;
      const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
      const want = target();
      while (flakes.length < want) flakes.push(spawn(false));
      if (flakes.length > want) flakes.length = want;
      const drift = -Math.sin(cond.windDir * Math.PI / 180) * cond.windMph * 0.9;
      const ySnow = offY + cond.snowLevelY * scale, yRain = offY + cond.rainLevelY * scale;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        const isRain = f.y > yRain || (f.y > ySnow && f.r > 1.8);
        f.ph += dt * 2;
        f.y += (isRain ? 420 : 42) * f.v * dt;
        f.x += (drift * (isRain ? 0.5 : 1) + Math.sin(f.ph) * 10) * dt;
        if (f.y > H + 10 || f.x < -20 || f.x > W + 20) { Object.assign(f, spawn(true)); f.x = drift > 0 ? Math.random() * W - 40 : Math.random() * W + 40; }
        if (isRain) {
          ctx.strokeStyle = "rgba(125, 211, 252, 0.55)"; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(f.x - drift * 0.02, f.y - 9); ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(255,255,255,${0.45 + f.r * 0.18})`;
          ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
        }
      }
      raf = requestAnimationFrame(frame);
    }
    function kick() { if (!raf && enabled && visible && ctx) { last = performance.now(); raf = requestAnimationFrame(frame); } }
    window.addEventListener("resize", resize);
    if (canvas && "IntersectionObserver" in window) {
      new IntersectionObserver(e => { visible = e[0].isIntersecting; kick(); }).observe(canvas);
    }
    document.addEventListener("visibilitychange", () => { visible = !document.hidden; kick(); });
    return {
      init() { resize(); kick(); },
      setConditions(c) { cond = { ...cond, ...c }; kick(); },
      setEnabled(on) { enabled = on; if (!on && ctx) { ctx.clearRect(0, 0, canvas.width, canvas.height); } kick(); }
    };
  })();

  // ---------------------------------------------------------------- verdict
  function renderVerdict(resort) {
    const om = (resort.sources || {}).open_meteo || {};
    const tls = om.elevation_timelines || {};
    const summit = om.summit || {}, base = om.base || {};
    const s48 = summit.snow_48h_inches ?? 0, b48 = base.snow_48h_inches ?? 0, s7 = summit.snow_7d_total_inches ?? 0;
    const big = v => (U.metricSnow() ? U.snow(v, 0) : v >= 24 ? `${(v / 12).toFixed(v >= 36 ? 0 : 1)} ft` : U.snow(v, 0));

    const e = summit.ensemble || null;
    const rng = st => (st ? ` (ensemble p10–p90 ${U.snowBare(st.p10, 0)}–${U.snow(st.p90, 0)})` : "");
    $("verdict-headline").textContent = s48 >= 0.5 || s7 < 1
      ? `${U.snow(s48, 0)} next 48 h${rng(e && e.snow_48h)}`
      : (summit.hours_available ?? 168) < 160
        ? `${U.snow(s48, 0)} next 48 h · ${U.snow(s7, 0)} extended forecast (to +${summit.hours_available} h)`
        : `${U.snow(s48, 0)} next 48 h · ${U.snow(s7, 0)} next 7 days${rng(e && e.snow_7d)}`;
    const se = $("summary-eyebrow");
    if (se) se.textContent = `Summit ${((resort.elevations || {}).summit_ft || 0).toLocaleString()} ft · ${(om.model || {}).label || "model"}`;

    const facts = [];
    const stAll = tls.summit || [];
    const st = stAll.slice(0, 48);
    const liq48 = summit.liquid_48h_inches ?? st.reduce((a, x) => a + (x.precip_in || 0), 0);
    const bt = (tls.base || []).slice(0, 48).filter(x => (x.precip_in || 0) >= 0.01);
    const bliq = bt.reduce((a, x) => a + x.precip_in, 0);
    const bshare = bliq > 0 ? bt.reduce((a, x) => a + x.precip_in * (x.snow_fraction ?? 1), 0) / bliq : null;
    facts.push(`Liquid 48 h, summit: ${U.liquid(liq48)}${bshare != null ? ` · base: ${Math.round(bshare * 100)}% of ${U.liquid(bliq)} as snow (${fmtIn(b48)})` : ""}`);
    const sls = ((om.vertical_profile && om.vertical_profile.length ? om.vertical_profile : (tls.summit || [])).slice(0, 48)).map(p => p.snow_level_ft).filter(v => v != null);
    if (sls.length) facts.push(`Snow level range, 48 h: ${fmtFt(Math.min(...sls))} – ${fmtFt(Math.max(...sls))}`);
    const pk = st.reduce((m, x) => ((x.gust_mph || 0) > (m.gust_mph || 0) ? x : m), {});
    if (pk.time) facts.push(`Peak summit gust, 48 h: ${Math.round(pk.gust_mph)} mph, ${dayName(new Date(pk.time))} ${hourName(new Date(pk.time))} · ${st.filter(x => (x.gust_mph || 0) >= 45).length} h ≥ 45 mph`);
    const heavy = st.find(x => (x.snowfall_rate_in_hr || 0) >= 1);
    // rain in the next 72 h at each tier (liquid that falls as rain), when there is any
    const rain72 = ["summit", "mid", "base"].map(k => [k, (tls[k] || []).slice(0, 72).reduce((a, y) => a + (y.precip_in || 0) * (1 - (y.snow_fraction ?? 1)), 0)]);
    if (rain72.some(([, v]) => v >= 0.05)) facts.push(`Rain, next 72 h: ${rain72.filter(([, v]) => v >= 0.01).map(([k, v]) => `${k} ${U.liquid(v)}`).join(", ")}`);
    if (heavy) facts.push(`First hour ≥ ${U.snow(1, 0)}/hr: ${dayName(new Date(heavy.time))} ${hourName(new Date(heavy.time))}`);
    const ice = st.filter(x => x.precip_phase === "ice").length;
    if (ice) facts.push(`${ice} h with sleet/freezing-rain risk at the summit`);
    const rr = (resort.sources || {}).resort_official || {};
    const rmid = (rr.snow_areas || {}).mid || {};
    if (["success", "stale"].includes(rr.status) && rmid.new_7d_in != null)
      facts.push(`Resort report (mid ${rmid.elevation_ft ? rmid.elevation_ft.toLocaleString() + " ft" : ""}): ${U.snow(rmid.new_24h_in ?? 0)} 24 h · ${U.snow(rmid.new_7d_in)} 7 d · depth ${U.snow(rmid.base_depth_in)} · ${rr.lifts_open}/${rr.lifts_total} lifts`);
    const hz = (((resort.sources || {}).noaa_nws || {}).active_hazards || []).map(x => x.event).filter(Boolean);
    if (hz.length) facts.push(`NWS: ${[...new Set(hz)].join(", ")}`);
    const fl = $("verdict-facts");
    if (fl) fl.innerHTML = facts.map(f => `<li>${f}</li>`).join("");

    // best window: 9am-1pm hour maximizing new snow in prior 18h, penalising wind
    const mt = tls.mid || [];
    let best = null;
    stAll.forEach((x, i) => {
      const d = new Date(x.time), hr = d.getHours();
      if (hr < 9 || hr > 13) return;
      const fresh = stAll.slice(Math.max(0, i - 18), i + 1).reduce((a, y) => a + (y.snowfall_rate_in_hr || 0), 0);
      const midFresh = mt.slice(Math.max(0, i - 18), i + 1).reduce((a, y) => a + (y.snowfall_rate_in_hr || 0), 0);
      const gust = (mt[i] || x).gust_mph || 0;
      const score = midFresh + fresh * 0.4 - Math.max(0, gust - 40) * 0.35 - (x.snowfall_rate_in_hr > 2 ? 3 : 0);
      if (!best || score > best.score) best = { i, d, fresh, midFresh, gust, summitGust: x.gust_mph || 0, score };
    });
    if ($("best-label")) $("best-label").textContent = `Best window, 9 AM–1 PM, ${spanTxt(stAll, om._mid)}`;
    renderBluebird(tls, om._mid);
    if (best && best.midFresh >= 2) {
      $("best-when").textContent = `${dayName(best.d)}, ${hourName(best.d)}`;
      $("best-why").textContent = `${U.snow(best.midFresh, 0)} new at mid in prior 18 h · mid gust ${Math.round(best.gust)} mph · summit gust ${Math.round(best.summitGust)} mph`;
      $("best-when").dataset.hour = best.i;
    } else {
      $("best-when").textContent = "None";
      $("best-why").textContent = `Less than ${U.snow(2, 0)} new at mid in any 18 h window`;
      delete $("best-when").dataset.hour;
    }
  }

  // ---------------------------------------------------------------- bluebird index
  // 0-10 per hour at mid-mountain. Sky from cloud cover (clear 10, partly cloudy ~7-8, overcast ~2, linear between);
  // 0 in an hour with snow or rain; then small, continuous adjustments: chance of precipitation (up to −2),
  // gusts over 15 mph (−0.1 per mph, up to −3), visibility under 6 mi (−0.5 per mile, up to −2.5), cold under
  // 20 °F (−0.1 per °F, up to −2), and warmth over 20 °F (+0.02 per °F, up to +0.5). The day's index is the
  // 9 AM–3 PM mean.
  // "next 7 days", or the run's end when it is shorter or the mid-range view is on
  const spanTxt = (tl, mid) => {
    const end = tl.length ? new Date(tl[tl.length - 1].time) : null;
    if (mid && end) return `to ${dayName(end)}, ${end.toLocaleDateString([], { month: "short", day: "numeric" })}`;
    return tl.length >= 160 ? "next 7 days" : `to +${tl.length - 1} h`;
  };
  const SKY_PTS = [[0, 10], [20, 9.5], [50, 7.5], [75, 4.5], [90, 2.5], [100, 2]];
  function skyScore(c) {
    if (c == null) return null;
    for (let i = 1; i < SKY_PTS.length; i++) {
      const [x0, y0] = SKY_PTS[i - 1], [x1, y1] = SKY_PTS[i];
      if (c <= x1) return y0 + (y1 - y0) * (c - x0) / (x1 - x0);
    }
    return 2;
  }
  function bluebirdHour(x) {
    if (!x) return null;
    if ((x.precip_in || 0) >= 0.01 || (x.snowfall_rate_in_hr || 0) >= 0.05) return 0;
    const s = skyScore(x.cloud_cover_pct);
    if (s == null) return null;
    const pop = Math.min(2, (x.precip_probability || 0) / 50);
    const wind = Math.min(3, Math.max(0, (x.gust_mph ?? x.wind_mph ?? 0) - 15) * 0.1);
    const vis = x.visibility_mi != null ? Math.min(2.5, Math.max(0, 6 - x.visibility_mi) * 0.5) : 0;
    const cold = x.temp_f != null ? Math.min(2, Math.max(0, (20 - x.temp_f) * 0.1)) : 0;
    const warm = x.temp_f != null ? Math.min(0.5, Math.max(0, (x.temp_f - 20) * 0.02)) : 0;
    return Math.max(0, Math.min(10, s + warm - pop - wind - vis - cold));
  }
  function bluebirdDays(tl) {
    const byDay = {};
    tl.forEach((x, i) => {
      const d = new Date(x.time), h = d.getHours();
      if (h < 9 || h > 15) return;
      const k = d.toLocaleDateString("en-CA"), v = bluebirdHour(x);
      if (v == null) return;
      const day = (byDay[k] = byDay[k] || { k, d, vals: [], cloud: [], gust: [], precipH: 0, tmin: 99, i0: i });
      day.vals.push(v); day.cloud.push(x.cloud_cover_pct); day.gust.push(x.gust_mph ?? x.wind_mph ?? 0);
      if ((x.precip_in || 0) >= 0.01) day.precipH++;
      day.tmin = Math.min(day.tmin, x.temp_f ?? 99);
    });
    return Object.values(byDay).filter(d => d.vals.length >= 4).map(d => ({ ...d, score: d.vals.reduce((a, v) => a + v, 0) / d.vals.length }));
  }
  const cloudTxt = c => { const lo = Math.round(Math.min(...c)), hi = Math.round(Math.max(...c)); return lo === hi ? `${lo}%` : `${lo}–${hi}%`; };
  const dayWhy = d => `cloud ${cloudTxt(d.cloud)}${d.precipH ? ` · ${d.precipH} h with precipitation` : " · dry"} · gusts to ${Math.round(Math.max(...d.gust))} mph · low ${U.tempShort(d.tmin)}`;
  function renderBluebird(tls, mid) {
    const tl = tls.mid || tls.summit || [];
    const days = bluebirdDays(tl);
    const best = days.slice().sort((a, b) => b.score - a.score)[0];
    const def = $("bluebird-def");
    if (def) def.title = "Mean of hourly scores, 9 AM–3 PM, mid-mountain: sky from cloud cover (clear 10, partly cloudy about 7–8, overcast about 2); 0 in any hour with snow or rain; minus up to 2 for the chance of precipitation, 0.1 per mph of gust over 15 mph (up to 3), 0.5 per mile of visibility under 6 mi (up to 2.5) and 0.1 per °F under 20 °F (up to 2); plus 0.02 per °F over 20 °F (up to 0.5).";
    const lbl = $("bluebird-when-label");
    if (lbl) lbl.textContent = `Best day, 9 AM–3 PM, ${spanTxt(tl, mid)}`;
    const bw = $("bluebird-best"), why = $("bluebird-why");
    if (bw) { bw.textContent = best ? `${dayName(best.d)}, ${best.score.toFixed(1)}` : "--"; if (best) bw.dataset.hour = best.i0; else delete bw.dataset.hour; }
    if (why) why.textContent = best ? dayWhy(best) : "";
    state.bluebirdDays = days;
    updateIndices(state.hour || 0);
  }

  // both rings follow the selected hour: powder index for the 24-48 h from it, bluebird index for its day
  function updateIndices(h) {
    const tls = state.tl || {}, st = tls.summit || [], x = st[h];
    if (!x) return;
    const d = new Date(x.time);
    const sum = (n, key = "snowfall_rate_in_hr") => st.slice(h, h + n).reduce((a, y) => a + (y[key] || 0), 0);
    const s24 = sum(24), s48 = sum(48), gust = Math.max(0, ...st.slice(h, h + 24).map(y => y.gust_mph || 0));
    const powder = Math.max(1, Math.min(10, Math.max(s24, 0.6 * s48) * 0.55 - (gust > 60 ? 1.2 : gust > 45 ? 0.5 : 0)));
    const pv = $("kpi-powder-val"), pr = $("powder-ring"), pd = $("powder-def");
    if (pv) pv.textContent = powder.toFixed(1);
    if (pr) pr.style.strokeDashoffset = `${314.16 * (1 - powder / 10)}`;
    if (pd) pd.textContent = `From ${dayName(d)} ${hourName(d)}, summit · 24 h: ${U.snow(s24)} · 48 h: ${U.snow(s48)} · gusts to ${Math.round(gust)} mph`;
    const key = d.toLocaleDateString("en-CA");
    const day = (state.bluebirdDays || []).find(y => y.k === key) || (state.bluebirdDays || []).find(y => y.d > d);
    const bv = $("kpi-bluebird-val"), br = $("bluebird-ring"), bd = $("bluebird-def");
    if (bv) bv.textContent = day ? day.score.toFixed(1) : "--";
    if (br) br.style.strokeDashoffset = `${314.16 * (1 - Math.min(10, day ? day.score : 0) / 10)}`;
    if (bd) bd.textContent = day ? `${dayName(day.d)}, 9 AM–3 PM, mid-mountain: ${dayWhy(day)}` : "No daytime hours left in this run";
  }

  // ---------------------------------------------------------------- 7-day
  function outlookDays(resort) {
    const om = (resort.sources || {}).open_meteo || {};
    const tier = window.__snowTier || "summit";
    const t = om[tier] || {};
    let days = (t.daily_forecast || []).slice();
    // Drop a short "rest of tonight" stub when we have more than 7 days
    if (days.length > 7 && (days[0].hours ?? 24) < 12) days = days.slice(1);
    return { tier, t, days: om._mid ? days : days.slice(0, 7), all: t.daily_forecast || [], ens: t.ensemble, mid: !!om._mid };
  }

  function renderOutlook(resort) {
    const { tier, days, ens, mid } = outlookDays(resort);
    const h2 = $("outlook-title");
    if (h2) h2.textContent = mid ? "Mid-range forecast" : "Extended forecast";
    const om = (resort.sources || {}).open_meteo || {};
    const tl = (om.elevation_timelines || {})[tier] || [];
    const model = (om.model || {}).label || "Selected model";
    const sub = $("outlook-sub");
    const elev = (resort.elevations || {})[`${tier}_ft`];
    const short = tl.length && tl.length < 160;
    if (sub) sub.textContent = `${TIER_LABEL[tier]}${elev ? ` (${elev.toLocaleString()}')` : ""}` +
      (short ? ` · ${model} ends at +${tl.length - 1} h; the ensemble range continues to 7 days` : "");
    const dl = $("fan-det-label");
    if (dl) dl.textContent = short ? `${model} (to +${tl.length - 1} h)` : model;
    const foot = $("outlook-foot");
    if (foot) {
      const ex = ens && ens.extended;
      foot.textContent = (ens ? `Range: ${ens.members} ensemble runs (GEFS, ECMWF, ICON), converted to snow with ${model}'s snow fraction and SLR` +
        (ex ? ` (${ex.snow_factor_from}'s after +${ex.from_hour - 1} h)` : "") + "." : "Ensemble range unavailable.") +
        (mid ? "\nPast 7.5 days the ICON ensemble has ended and the range comes from GEFS and ECMWF ENS; past 15 days, GEFS alone." : "") +
        "\nHourly lines; 3- and 6-hourly model output later in a run is spread evenly by Open-Meteo.";
      foot.hidden = false;
    }
    renderFan(tl, ens, model, mid);
    renderDayTiles(days, ens, tl);
  }

  // Accumulated snow at every hour: ensemble 10th-90th / 25th-75th percentile bands and median, and the
  // selected model's running total (it stops where the model's run ends; the ensemble range continues).
  function renderFan(tl, ens, model, mid) {
    const box = $("fan-chart");
    if (!box) return;
    const eh = (ens && ens.cumulative_hourly) || [];
    const t0 = new Date((tl[0] || eh[0] || {}).time || Date.now()).getTime();
    if (!tl.length && !eh.length) { box.innerHTML = `<div class="mini-label">No outlook available.</div>`; return; }
    const H_SPAN = mid ? Math.max(168, tl.length, ((ens || {}).cumulative_hourly || []).length) : 168;
    const W = 1000, H = 200, padL = 46, padR = 150, padT = 10, padB = 26;
    const pw = W - padL - padR, ph = H - padT - padB;
    const hr = time => (new Date(time).getTime() - t0) / 3600e3;
    const det = tl.map(s => ({ h: hr(s.time), v: s.cumulative_snow_inches ?? 0, time: s.time }));
    const band = eh.map(e => ({ h: hr(e.time), ...e })).filter(e => e.h <= H_SPAN);
    const cv = v => U.snowNum(v ?? 0);
    const fixed = (((state.resort || {}).sources || {}).open_meteo || {}).scales;
    const maxV = Math.max(U.snowNum(6), fixed && fixed.cumulative_in ? U.snowNum(fixed.cumulative_in) / 1.1 : 0,
      ...band.map(b => cv(b.p90)), ...det.map(d => cv(d.v)));
    const step = U.metricSnow() ? 30 : 12, top = Math.max(step, Math.ceil((maxV * 1.05) / step) * step);   // ticks every 12 in (30 cm)
    const X = h => padL + Math.max(0, Math.min(1, h / H_SPAN)) * pw;
    const Y = v => padT + ph * (1 - Math.min(v, top) / top);
    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="var(--font-sans)">`;
    for (let v = 0; v <= top + 1e-6; v += step) {
      svg += `<line x1="${padL}" x2="${padL + pw}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,${v === 0 ? 0.16 : 0.05})"/>
        <text x="${padL - 8}" y="${Y(v) + 3.5}" fill="#6b7a90" font-size="10.5" text-anchor="end" font-family="var(--font-mono)">${+v.toFixed(1)}${v + step > top + 1e-6 ? " " + U.snowAxisUnit() : ""}</text>`;
    }
    // days: midnight lines, names centered on each day's span
    const mid0 = new Date(t0); mid0.setHours(24, 0, 0, 0);
    const mids = [];
    for (let m = mid0.getTime(); (m - t0) / 3600e3 < H_SPAN; m += 86400e3) mids.push((m - t0) / 3600e3);
    [0, ...mids].forEach((a, i) => {
      const b = i < mids.length ? mids[i] : H_SPAN;
      if (i > 0) svg += `<line x1="${X(a)}" x2="${X(a)}" y1="${padT}" y2="${padT + ph}" stroke="rgba(255,255,255,0.06)"/>`;
      if (b - a >= (H_SPAN > 200 ? 16 : 8)) svg += `<text x="${X((a + b) / 2)}" y="${H - 8}" fill="#a3afc2" font-size="11" text-anchor="middle" font-weight="600">${dayAxis(new Date(t0 + ((a + b) / 2) * 3600e3))}</text>`;
    });
    const path = (pts, key) => pts.map((p, i) => `${i ? "L" : "M"}${X(p.h).toFixed(1)},${Y(cv(p[key])).toFixed(1)}`).join(" ");
    const area = (lo, hi) => path(band, hi) + " " + band.slice().reverse().map(p => `L${X(p.h).toFixed(1)},${Y(cv(p[lo])).toFixed(1)}`).join(" ") + " Z";
    if (band.length) {
      svg += `<path d="${area("p10", "p90")}" fill="rgba(125,211,252,0.16)"/>`;
      svg += `<path d="${area("p25", "p75")}" fill="rgba(125,211,252,0.32)"/>`;
      svg += `<path d="${path(band, "p50")}" fill="none" stroke="#f8fafc" stroke-width="2.2" stroke-linejoin="round"/>`;
    }
    if (det.length) {
      svg += `<path d="${path(det, "v")}" fill="none" stroke="#f9a8d4" stroke-width="1.6" stroke-dasharray="4 4" stroke-linejoin="round"/>`;
      const e = det[det.length - 1];
      if (e.h < 159) svg += `<line x1="${X(e.h)}" x2="${X(e.h)}" y1="${padT}" y2="${padT + ph}" stroke="#f9a8d4" stroke-opacity="0.45" stroke-dasharray="2 3"/>
        <circle cx="${X(e.h)}" cy="${Y(cv(e.v))}" r="3.2" fill="#0b1220" stroke="#f9a8d4" stroke-width="2"/>
        <text x="${X(e.h) + 4}" y="${padT + 11}" fill="#f9a8d4" font-size="10.5">${esc(model)} ends +${Math.round(e.h)} h</text>`;
    }
    const lx = padL + pw + 12;
    const lastB = band[band.length - 1], lastD = det[det.length - 1];
    if (lastB) {
      svg += `<text x="${lx}" y="${Y(cv(lastB.p50)) - 4}" fill="#f8fafc" font-size="18" font-weight="700">${U.snow(lastB.p50)}</text>
        <text x="${lx}" y="${Y(cv(lastB.p50)) + 12}" fill="#a3afc2" font-size="11">median by ${dayName(new Date(lastB.time))}</text>
        <text x="${lx}" y="${Y(cv(lastB.p50)) + 27}" fill="#7dd3fc" font-size="11" font-family="var(--font-mono)">${U.snowBare(lastB.p10, 0)}–${U.snow(lastB.p90, 0)}</text>`;
    } else if (lastD) {
      svg += `<text x="${lx}" y="${Y(cv(lastD.v)) + 4}" fill="#f9a8d4" font-size="16" font-weight="700">${U.snow(lastD.v)}</text>`;
    }
    svg += `<line id="fan-cross" x1="0" x2="0" y1="${padT}" y2="${padT + ph}" stroke="#f8fafc" stroke-opacity="0.55" visibility="hidden"/>
      <rect id="fan-hit" class="fan-hit" x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="transparent"/></svg>`;
    box.innerHTML = svg;

    const tip = $("floating-tip"), svgEl = box.querySelector("svg"), cross = $("fan-cross"), hit = $("fan-hit");
    const at = (pts, h) => { let best = null; for (const p of pts) { if (p.h <= h + 0.5) best = p; else break; } return best; };
    const hourAt = ev => { const pt = svgEl.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const loc = pt.matrixTransform(svgEl.getScreenCTM().inverse()); return Math.max(0, Math.min(H_SPAN, (loc.x - padL) / pw * H_SPAN)); };
    hit.addEventListener("mousemove", ev => {
      const h = hourAt(ev), b = at(band, h), d = at(det, h), inRun = det.length && h <= det[det.length - 1].h + 0.5;
      cross.setAttribute("x1", X(h)); cross.setAttribute("x2", X(h)); cross.setAttribute("visibility", "visible");
      const when = new Date(t0 + Math.round(h) * 3600e3);
      tip.innerHTML = `<div class="tt-time">By ${when.toLocaleString([], { weekday: "long", hour: "numeric" })} · +${Math.round(h)} h</div>` +
        (b ? `<div class="tt-row"><span class="tt-label">Ensemble median</span><span class="tt-val">${U.snow(b.p50)}</span></div>
             <div class="tt-row"><span class="tt-label">80% of runs</span><span class="tt-val">${U.snowBare(b.p10)}–${U.snow(b.p90)}</span></div>` : "") +
        `<div class="tt-row"><span class="tt-label">${esc(model)}</span><span class="tt-val" style="color:#f9a8d4">${inRun && d ? U.snow(d.v) : "run ended"}</span></div>`;
      tip.style.display = "block";
      const w = tip.offsetWidth || 220;
      tip.style.left = `${Math.min(window.innerWidth - w - 12, ev.clientX + 14)}px`;
      tip.style.top = `${ev.clientY - 20}px`;
    });
    hit.addEventListener("mouseleave", () => { tip.style.display = "none"; cross.setAttribute("visibility", "hidden"); });
    hit.addEventListener("click", ev => {      // show that hour on the mountain, without moving the page
      const h = hourAt(ev), idx = (state.tl.summit || []).findIndex(x => hr(x.time) >= h - 0.5);
      if (idx >= 0) setHour(idx);
    });
  }

  // One scale for every day tile: shared by all days, tiers and models in this refresh (scales.daily_in),
  // falling back to the selected model's three tiers; rounded up to a nice number, never under 6 in.
  function dayScale() {
    const om = (state.resort || {}).sources ? state.resort.sources.open_meteo || {} : {};
    let m = ((om.scales || {}).daily_in) || 0;
    ["base", "mid", "summit"].forEach(k => ((om[k] || {}).daily_forecast || []).forEach(d => { m = Math.max(m, d.snow_p90 ?? 0, d.snowfall_inches ?? 0); }));
    const top = Math.max(6, m);
    const step = [3, 6, 12, 24, 48].find(s => top / s <= 4) || 48;
    return { top: Math.ceil(top / step) * step, step };
  }

  function renderDayTiles(days, ens, tl) {
    const box = $("day-strip");
    if (!box) return;
    box.classList.toggle("many", days.length > 7);
    // rain at this tier per day, from the hourly liquid that falls as rain
    const rainBy = {};
    (tl || []).forEach(x => { const k = new Date(x.time).toLocaleDateString("en-CA"); rainBy[k] = (rainBy[k] || 0) + (x.precip_in || 0) * (1 - (x.snow_fraction ?? 1)); });
    const { top: scale, step } = dayScale();
    const pct = v => `${Math.min(100, ((v ?? 0) / scale) * 100)}%`;
    const ticks = [];
    for (let v = 0; v <= scale + 1e-6; v += step) ticks.push(v);
    // 0 and the top labeled; ticks between every `step`
    const axis = `<div class="whisker-axis" aria-hidden="true"><span style="left:0">0</span><span style="left:100%">${U.snowBare(scale, 0)} ${U.snowSuffix().trim()}</span></div>`;
    const grid = ticks.slice(1, -1).map(v => `<i class="wtick" style="left:${pct(v)}"></i>`).join("");
    const todayKey = new Date().toLocaleDateString("en-CA");
    const thr = U.metricSnow() ? "15 cm" : '6"';
    box.innerHTML = days.map(d => {
      const dt = new Date(d.date + "T12:00");
      const ensOnly = !!d.ensemble_only, partial = !ensOnly && d.model_hours != null && d.model_hours < (d.hours ?? 24);
      const likely = d.snow_p50 ?? d.snowfall_inches ?? 0;
      const hasRange = d.snow_p10 != null;
      const g = d.max_gust_mph || 0;
      const gc = g >= 65 ? "var(--bad)" : g >= 45 ? "var(--warn)" : "var(--good)";
      const share = d.snow_share;
      const phase = share == null ? "" : (d.ice_hours || 0) >= 2 ? `<span class="phase-tag ice">ice risk</span>` : share >= 0.9 ? `<span class="phase-tag snow">snow</span>` : share >= 0.4 ? `<span class="phase-tag mix">mix</span>` : `<span class="phase-tag rain">rain</span>`;
      const name = d.date === todayKey ? ((d.hours ?? 24) < 24 ? "Rest of today" : "Today") : dayName(dt);
      return `<div class="day${d.date === todayKey ? " today" : ""}${likely >= 12 ? " big" : ""}${ensOnly ? " ens-only" : ""}" data-date="${d.date}"
          title="${ensOnly ? "Ensemble range only: the selected model's run has ended" : "Click to show this day on the mountain"}">
        <div class="day-name">${name} <span>${dt.getDate()}</span></div>
        <div class="day-likely">${U.snowBare(likely)}<small>${U.snowSuffix().trim()}</small></div>
        <div class="day-range">${hasRange ? `${U.snowBare(d.snow_p10)}–${U.snow(d.snow_p90)}` : "single forecast"}</div>
        <div class="whisker" aria-hidden="true">${grid}
          ${hasRange ? `<span class="w90" style="left:${pct(d.snow_p10)};width:calc(${pct(d.snow_p90)} - ${pct(d.snow_p10)})"></span>
          <span class="w50" style="left:${pct(d.snow_p25)};width:calc(${pct(d.snow_p75)} - ${pct(d.snow_p25)})"></span>
          <span class="wmed" style="left:${pct(d.snow_p50)}"></span>` : ""}
          ${ensOnly ? "" : `<span class="wdet" style="left:${pct(d.snowfall_inches)}" title="Selected model: ${U.snow(d.snowfall_inches)}${partial ? ` (first ${d.model_hours} h only)` : ""}"></span>`}
        </div>${axis}
        <div class="day-prob">${d.prob_6in != null ? `P(≥ ${thr}) <b>${d.prob_6in}%</b>` : "&nbsp;"}</div>
        ${!ensOnly && (rainBy[d.date] ?? d.rain_in ?? 0) >= 0.01 ? `<div class="day-rain">rain ${U.liquid(rainBy[d.date] ?? d.rain_in)}</div>` : ""}
        <div class="day-meta">${ensOnly ? `<span class="muted">ensemble only</span>` : `<span>${U.tempShort(d.temp_high_f)}/${U.tempShort(d.temp_low_f)}</span>${phase}<span class="day-gust"><i style="background:${gc}"></i>${Math.round(g)}</span>`}</div>
      </div>`;
    }).join("");
    box.querySelectorAll(".day:not(.ens-only)").forEach(el => el.addEventListener("click", () => {
      // show this day at 9 AM on the mountain scene; the page stays where it is
      const tl = state.tl.summit || [];
      const idx = tl.findIndex(x => { const t = new Date(x.time); return t.toLocaleDateString("en-CA") === el.dataset.date && t.getHours() >= 9; });
      if (idx >= 0) {
        setHour(idx);
        box.querySelectorAll(".day").forEach(x => x.classList.toggle("picked", x === el));
      }
    }));
  }

  // ---------------------------------------------------------------- powder banner
  function renderPowderBanner() {
    const el = $("powder-banner");
    if (!el || !snowData) return;
    const fav = Prefs.get("favResort"), thr = +Prefs.get("alertThreshold");
    const resort = snowData.resorts[fav];
    if (!resort || !thr) { el.hidden = true; return; }
    const summit = ((resort.sources || {}).open_meteo || {}).summit || {};
    const hit = (summit.daily_forecast || []).slice(0, 8).find(d => (d.snow_p50 ?? d.snowfall_inches ?? 0) >= thr);
    const key = hit ? `dismissed:${fav}:${hit.date}:${thr}` : null;
    let dismissed = false;
    try { dismissed = key && localStorage.getItem(key) === "1"; } catch (e) {}
    if (!hit || dismissed) { el.hidden = true; return; }
    const d = new Date(hit.date + "T12:00");
    const today = hit.date === new Date().toLocaleDateString("en-CA");
    const range = hit.snow_p10 != null ? ` <span>(${U.snowBare(hit.snow_p10)}–${U.snow(hit.snow_p90)}, p10–p90)</span>` : "";
    el.innerHTML = `<svg class="lead"><use href="#i-sparkle"/></svg>
      <div class="msg"><b>Snowfall alert (${U.snow(thr, 0)}+) · ${resort.short_name || resort.name} summit, ${today ? "today" : dayName(d) + " " + d.toLocaleDateString([], { month: "short", day: "numeric" })}:</b> median ${U.snow(hit.snow_p50 ?? hit.snowfall_inches)}${range}</div>
      <button class="go" type="button">See outlook</button>
      <button class="x" type="button" title="Dismiss for this storm"><svg><use href="#i-close"/></svg></button>`;
    el.hidden = false;
    el.querySelector(".go").onclick = () => { setResort(fav); $("outlook").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" }); };
    el.querySelector(".x").onclick = () => { try { localStorage.setItem(key, "1"); } catch (e) {} el.hidden = true; };
  }

  // ---------------------------------------------------------------- settings
  function syncSettingsUI() {
    document.querySelectorAll("#settings-pop .seg").forEach(seg => {
      const cur = String(Prefs.get(seg.dataset.pref));
      seg.querySelectorAll(".seg-btn").forEach(b => b.classList.toggle("active", b.dataset.val === cur));
    });
    const fav = Prefs.get("favResort");
    document.querySelectorAll(".tab-btn").forEach(b => {
      b.classList.toggle("is-fav", b.dataset.resort === fav);
      b.title = b.dataset.resort === fav ? "Home resort" : "";
    });
    // snow threshold labels follow units
    document.querySelectorAll('#settings-pop [data-pref="alertThreshold"] .seg-btn').forEach(b => {
      const v = +b.dataset.val; if (v) b.textContent = U.metricSnow() ? `${Math.round(v * 2.54 / 5) * 5}cm+` : `${v}"+`;
    });
  }

  // ---------------------------------------------------------------- count-up
  function countUp() {
    document.querySelectorAll("[data-count]").forEach(el => {
      const target = parseFloat(el.dataset.target);
      if (isNaN(target)) return;
      const from = parseFloat(el.dataset.shown || "0");
      el.dataset.shown = target;
      if (reduceMotion) { el.textContent = Math.round(target); return; }
      const t0 = performance.now(), dur = 900;
      const step = t => {
        const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
        el.textContent = Math.round(from + (target - from) * e);
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  // ---------------------------------------------------------------- control
  function setHour(h) {
    const n = (state.tl.summit || []).length;
    state.hour = Math.max(0, Math.min(n - 1, h));
    updateScene(state.hour);
  }

  function togglePlay(force) {
    const play = force ?? !state.playing;
    if (state.playing) { clearTimeout(state.playing); state.playing = null; }
    if (play) {
      if (state.hour >= (state.tl.summit || []).length - 1) setHour(0);
      // chained timeouts: a slow frame delays the next step instead of queueing steps
      const tick = () => {
        if (state.hour >= (state.tl.summit || []).length - 1) return togglePlay(false);
        setHour(state.hour + 1);
        state.playing = setTimeout(tick, STEP_MS / state.speed);
      };
      state.playing = setTimeout(tick, STEP_MS / state.speed);
    }
    document.querySelectorAll("[data-play]").forEach(btn => { btn.innerHTML = `<svg><use href="#i-${state.playing ? "pause" : "play"}"/></svg>`; });
  }

  function setSpeed(s) {
    state.speed = SPEEDS.includes(s) ? s : 1;
    try { localStorage.setItem("snow.playSpeed", String(state.speed)); } catch (e) { /* private mode */ }
    const stage = $("scene-stage");
    if (stage) stage.style.setProperty("--sky-ms", `${Math.round(STEP_MS / state.speed)}ms`);
    document.querySelectorAll("[data-speed]").forEach(b => {
      b.textContent = `${state.speed}×`;
      b.setAttribute("aria-label", `Playback speed ${state.speed}×`);
      b.classList.toggle("is-fast", state.speed > 1);
    });
    if (state.playing) togglePlay(true);   // restart at the new pace from the current hour
  }
  const nextSpeed = () => setSpeed(SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length]);

  function onRender(e) {
    const resort = e.detail.resort;
    const resortChanged = !state.resort || state.resort.id !== resort.id;
    state.resort = resort;
    const om = (resort.sources || {}).open_meteo || {};
    state.tl = om.elevation_timelines && om.elevation_timelines.summit ? om.elevation_timelines : { summit: om.hourly_timeline || [], mid: [], base: [] };
    state.profile = om.vertical_profile || [];
    window.__snowTier = window.__snowTier || "summit";
    if (resortChanged) buildScene(resort);
    buildScrubDays();
    setHour(resortChanged ? 0 : state.hour);
    renderVerdict(resort);
    renderOutlook(resort);
    renderPowderBanner();
    syncSettingsUI();
    countUp();
  }

  function setupChrome() {
    // scrubber
    document.querySelectorAll(".hour-scrubber").forEach(rng => rng.addEventListener("input", () => { togglePlay(false); setHour(+rng.value); }));
    document.querySelectorAll("[data-play]").forEach(b => b.addEventListener("click", () => togglePlay()));
    document.querySelectorAll("[data-speed]").forEach(b => b.addEventListener("click", nextSpeed));
    setSpeed(state.speed);
    $("best-when") && $("best-when").addEventListener("click", e => { const h = e.currentTarget.dataset.hour; if (h != null) setHour(+h); });
    $("bluebird-best") && $("bluebird-best").addEventListener("click", e => { const h = e.currentTarget.dataset.hour; if (h != null) setHour(+h); });
    const rbt = $("run-bar-toggle");
    rbt && rbt.addEventListener("click", () => { const bar = $("run-bar"), open = !bar.classList.contains("open"); bar.classList.toggle("open", open); rbt.setAttribute("aria-expanded", String(open)); });

    // snow toggle (persisted per viewer)
    const tog = $("toggle-snowfx");
    let pref = null;
    try { pref = localStorage.getItem("snowfx"); } catch (e) {}
    const on = pref == null ? !reduceMotion : pref === "1";
    if (tog) {
      tog.checked = on; snowFx.setEnabled(on);
      tog.addEventListener("change", () => { snowFx.setEnabled(tog.checked); try { localStorage.setItem("snowfx", tog.checked ? "1" : "0"); } catch (e) {} });
    }

    // sources popover
    const pill = $("source-pill"), pop = $("source-pop");
    if (pill && pop) {
      pill.addEventListener("click", ev => { ev.stopPropagation(); pop.hidden = !pop.hidden; pill.setAttribute("aria-expanded", String(!pop.hidden)); });
      document.addEventListener("click", ev => { if (!pop.hidden && !pop.contains(ev.target)) { pop.hidden = true; pill.setAttribute("aria-expanded", "false"); } });
    }

    // settings popover
    const sBtn = $("btn-settings"), sPop = $("settings-pop");
    if (sBtn && sPop) {
      sBtn.addEventListener("click", ev => { ev.stopPropagation(); sPop.hidden = !sPop.hidden; sBtn.setAttribute("aria-expanded", String(!sPop.hidden)); syncSettingsUI(); });
      document.addEventListener("click", ev => { if (!sPop.hidden && !sPop.contains(ev.target) && ev.target !== sBtn) { sPop.hidden = true; sBtn.setAttribute("aria-expanded", "false"); } });
      sPop.querySelectorAll(".seg").forEach(seg => seg.addEventListener("click", ev => {
        const b = ev.target.closest(".seg-btn"); if (!b) return;
        const key = seg.dataset.pref;
        Prefs.set(key, key === "alertThreshold" ? +b.dataset.val : b.dataset.val);
        syncSettingsUI();
        if (key === "favResort" || key === "alertThreshold") renderPowderBanner();
      }));
    }
    document.addEventListener("keydown", e => { if (e.key === "Escape" && sPop && !sPop.hidden) sPop.hidden = true; });

    // explainer
    const exBtn = $("btn-explainer"), ex = $("explainer");
    exBtn && exBtn.addEventListener("click", () => { ex.hidden = !ex.hidden; exBtn.setAttribute("aria-expanded", String(!ex.hidden)); exBtn.textContent = ex.hidden ? "How to read this" : "Hide explainer"; });

    // shortcuts
    const dlg = $("shortcuts-dialog");
    $("btn-shortcuts") && $("btn-shortcuts").addEventListener("click", () => dlg.showModal());
    document.addEventListener("keydown", e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" && e.target.type !== "range" && e.target.type !== "checkbox") return;
      if (tag === "textarea" || e.target.isContentEditable) return;
      const k = e.key.toLowerCase();
      if (k === "1" || k === "2") {     // the first / second resort of this site (Palisades / Alpine at Tahoe)
        const ids = Object.keys((snowData || {}).resorts || {});
        if (ids[+k - 1]) setResort(ids[+k - 1]);
      }
      else if (k === "b" || k === "m" || k === "s") setTier({ b: "base", m: "mid", s: "summit" }[k]);
      else if (k === " ") { e.preventDefault(); togglePlay(); }
      else if (k === "x") nextSpeed();
      else if ((k === "arrowright" || k === "arrowleft") && e.target.type !== "range") { e.preventDefault(); togglePlay(false); setHour(state.hour + (k === "arrowright" ? 1 : -1)); }
      else if ((k === "arrowup" || k === "arrowdown") && e.target.type !== "range" && window.stepRun) { e.preventDefault(); window.stepRun(k === "arrowup" ? 1 : -1); }
      else if (k === "f" && tog) { tog.checked = !tog.checked; tog.dispatchEvent(new Event("change")); }
      else if (k === "r") $("btn-refresh") && $("btn-refresh").click();
      else if (k === "[" || k === "]") {
        const chips = [...document.querySelectorAll(".model-chip:not([disabled])")];
        const i = chips.findIndex(c => c.classList.contains("active"));
        const nxt = chips[(i + (k === "]" ? 1 : chips.length - 1)) % chips.length];
        if (nxt) nxt.click();
      }
      else if (k === "?") dlg.open ? dlg.close() : dlg.showModal();
    });

    // scroll-spy
    const links = [...document.querySelectorAll(".section-nav a")];
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver(entries => {
        entries.forEach(en => {
          if (!en.isIntersecting) return;
          links.forEach(a => a.classList.toggle("active", a.getAttribute("href") === `#${en.target.id}`));
        });
      }, { rootMargin: "-45% 0px -50% 0px" });
      links.forEach(a => { const s = document.querySelector(a.getAttribute("href")); s && io.observe(s); });

      // entry motion
      const blocks = document.querySelectorAll(".block"); // hero stays static: above-the-fold content never waits on motion
      if (!reduceMotion) {
        blocks.forEach(b => b.classList.add("reveal"));
        const rv = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add("in"); rv.unobserve(en.target); } }), { threshold: 0.08 });
        blocks.forEach(b => rv.observe(b));
        setTimeout(() => blocks.forEach(b => b.classList.add("in")), 2500); // never leave content hidden
      }
    }
  }

  document.addEventListener("snow:render", onRender);
  document.addEventListener("snow:sethour", e => { togglePlay(false); setHour(e.detail.hour); });
  document.addEventListener("snow:tier", e => {
    window.__snowTier = e.detail.tier;
    if (state.resort) { renderOutlook(state.resort); updateScene(state.hour); }
  });
  document.addEventListener("DOMContentLoaded", () => { setupChrome(); snowFx.init(); });
})();
