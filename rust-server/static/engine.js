// rust-server/static/engine.js
// In-browser engine: same output as the Go aggregator + Rust nowcast server, calling the
// public APIs directly. Used when the page is served statically (e.g. GitHub Pages).
(function () {
  'use strict';

  const OM_FORECAST = 'https://api.open-meteo.com/v1/forecast';
  const WET_MM_15 = 0.05;
  const DRY_MM_15 = 0.03;
  const cache = new Map();

  const num = (v, fb = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
  const at = (arr, i, fb) => (arr && i >= 0 && i < arr.length && arr[i] != null ? arr[i] : fb);
  const roundTo = (v, p) => Math.round(v * 10 ** p) / 10 ** p;
  const interp = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));
  const hhmm = (ts) => (typeof ts === 'string' && ts.length >= 16 ? ts.slice(11, 16) : '--:--');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getJSON(url, { ttl = 0, retries = 1 } = {}) {
    const hit = cache.get(url);
    if (hit && hit.exp > Date.now()) return hit.val;
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await sleep(600);
      let res;
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      } catch (e) {
        lastErr = e;
        continue;
      }
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        if (res.status === 429 || res.status >= 500) continue;
        throw lastErr;
      }
      const val = await res.json();
      if (ttl) cache.set(url, { val, exp: Date.now() + ttl });
      return val;
    }
    // Stale-on-error: an expired copy beats an empty screen.
    if (hit) return hit.val;
    throw lastErr;
  }

  // ---------- Classification ----------

  function classifyPrecipitation(mm15) {
    const rate = mm15 * 4;
    if (rate <= 0.1) return 'Sem chuva';
    if (rate < 0.5) return 'Chuvisco';
    if (rate < 2.5) return 'Chuva fraca';
    if (rate < 7.6) return 'Chuva moderada';
    if (rate < 30) return 'Chuva forte';
    return 'Tempestade';
  }

  function wmoLabel(code) {
    if (code === 0) return 'Céu limpo';
    if (code === 1) return 'Predominantemente limpo';
    if (code === 2) return 'Parcialmente nublado';
    if (code === 3) return 'Nublado / Encoberto';
    if (code === 45 || code === 48) return 'Nevoeiro';
    if ([51, 53, 55].includes(code)) return 'Garoa / Chuvisco';
    if (code === 56 || code === 57) return 'Garoa congelante';
    if (code === 61) return 'Chuva fraca';
    if (code === 63) return 'Chuva moderada';
    if (code === 65) return 'Chuva forte';
    if (code === 66 || code === 67) return 'Chuva congelante';
    if ([71, 73, 75, 77].includes(code)) return 'Neve';
    if (code === 80) return 'Pancadas leves';
    if (code === 81) return 'Pancadas moderadas';
    if (code === 82) return 'Pancadas fortes';
    if (code === 85 || code === 86) return 'Pancadas de neve';
    if (code === 95) return 'Trovoada';
    if (code === 96 || code === 99) return 'Trovoada com granizo';
    return 'Condição variável';
  }

  function fmtMinutes(m) {
    if (m < 60) return `${m} min`;
    if (m % 60 === 0) return `${m / 60}h`;
    return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
  }

  const cur15Index = (om) => {
    const i = (om.minutely_15.time || []).findIndex((t) => t >= om.current.time);
    return i < 0 ? 0 : i;
  };
  const curHourIndex = (om) => {
    const prefix = (om.current.time || '').slice(0, 13);
    const i = (om.hourly.time || []).findIndex((t) => t.startsWith(prefix));
    return i < 0 ? 0 : i;
  };

  // ---------- Nowcast (port of analyzer.rs) ----------

  function buildNowcastSlices(om) {
    const base15 = cur15Index(om);
    const baseHr = curHourIndex(om);
    const m15 = om.minutely_15;
    const hr = om.hourly;
    const c = om.current;
    const last15 = Math.max(0, (m15.precipitation || []).length - 1);
    const lastHr = Math.max(0, (hr.cloud_cover || []).length - 1);
    const targets = [
      ['Agora', 0], ['+10 min', 10], ['+20 min', 20], ['+30 min', 30], ['+45 min', 45],
      ['+1 hora', 60], ['+2 horas', 120], ['+3 horas', 180], ['+6 horas', 360], ['+12 horas', 720],
    ];

    return targets.map(([label, mins]) => {
      const e15 = base15 + mins / 15;
      const i0 = Math.min(Math.floor(e15), last15);
      const i1 = Math.min(i0 + 1, last15);
      const f15 = e15 - Math.floor(e15);
      const eHr = baseHr + mins / 60;
      const h0 = Math.min(Math.floor(eHr), lastHr);
      const h1 = Math.min(h0 + 1, lastHr);
      const fHr = eHr - Math.floor(eHr);

      let precip, wind, cloud, code, isDay;
      if (mins === 0) {
        [precip, wind, cloud, code, isDay] = [num(c.precipitation), num(c.wind_speed_10m), num(c.cloud_cover), c.weather_code, c.is_day];
      } else {
        const p0 = num(at(m15.precipitation, i0, c.precipitation));
        const p1 = num(at(m15.precipitation, i1, p0));
        const w0 = num(at(m15.wind_speed_10m, i0, c.wind_speed_10m));
        const w1 = num(at(m15.wind_speed_10m, i1, w0));
        const c0 = num(at(hr.cloud_cover, h0, c.cloud_cover));
        const c1 = num(at(hr.cloud_cover, h1, c0));
        precip = roundTo(interp(p0, p1, f15), 2);
        wind = roundTo(interp(w0, w1, f15), 1);
        cloud = Math.round(interp(c0, c1, fHr));
        code = mins >= 60 ? at(hr.weather_code, Math.min(Math.round(eHr), lastHr), c.weather_code) : at(m15.weather_code, i0, c.weather_code);
        isDay = at(hr.is_day, h0, 1);
      }
      const prob0 = num(at(hr.precipitation_probability, h0, 0));
      const prob1 = num(at(hr.precipitation_probability, h1, prob0));
      return {
        label,
        offset_minutes: mins,
        precipitation_mm: precip,
        rain_probability_pct: Math.round(interp(prob0, prob1, fHr)),
        cloud_cover_pct: cloud,
        wind_kmh: wind,
        intensity: classifyPrecipitation(precip),
        weather_label: wmoLabel(code),
        weather_code: code,
        is_day: isDay,
      };
    });
  }

  function buildRainTimeline(om) {
    const base = cur15Index(om);
    const m15 = om.minutely_15;
    const out = [];
    for (let step = 0; step < 16; step++) {
      const mm = at(m15.precipitation, base + step, null);
      if (mm == null) break;
      out.push({
        offset_minutes: step * 15,
        time: hhmm(at(m15.time, base + step, '')),
        precipitation_mm: roundTo(mm, 2),
        intensity: classifyPrecipitation(mm),
      });
    }
    return out;
  }

  function computeRainEta(om) {
    const base = cur15Index(om);
    const c = om.current;
    const p = (om.minutely_15.precipitation || []).map((v) => num(v));
    const times = om.minutely_15.time || [];
    const isRaining = num(c.precipitation) > WET_MM_15 || num(c.rain) > WET_MM_15 || num(c.showers) > WET_MM_15;

    let maxRain = num(c.precipitation);
    let peak = null;
    let arrives = null;
    let clears = null;
    const end = Math.min(base + 48, p.length);
    for (let idx = base; idx < end; idx++) {
      const mm = p[idx];
      const mins = (idx - base) * 15;
      maxRain = Math.max(maxRain, mm);
      if (mm > WET_MM_15 && (!peak || mm > peak.mm)) peak = { mins, mm };
      if (mins === 0) continue;
      if (isRaining) {
        const nextDry = idx + 1 >= p.length || p[idx + 1] <= DRY_MM_15;
        if (!clears && mm <= DRY_MM_15 && nextDry) clears = { mins, idx };
      } else if (!arrives && mm > WET_MM_15) {
        arrives = { mins, idx };
      }
    }

    const common = {
      peak_in_minutes: peak ? peak.mins : null,
      peak_mm: roundTo(peak ? peak.mm : 0, 2),
      max_rain_12h_mm: roundTo(maxRain, 2),
    };
    const peakText =
      peak && peak.mins > 0
        ? ` Pico de ${classifyPrecipitation(peak.mm).toLowerCase()} (${(peak.mm * 4).toFixed(1)} mm/h) em ~${fmtMinutes(peak.mins)}.`
        : '';

    if (isRaining) {
      const nowMm = Math.max(num(c.precipitation), num(c.rain));
      const rate = (nowMm * 4).toFixed(1);
      let headline, detail;
      if (clears && clears.mins <= 90) {
        headline = `Chuva passando em ~${fmtMinutes(clears.mins)} (às ${hhmm(times[clears.idx])})`;
        detail = `${classifyPrecipitation(nowMm)} agora (${rate} mm/h), com tendência de parar em cerca de ${fmtMinutes(clears.mins)}.${peakText}`;
      } else if (clears) {
        headline = `Chuva continua até ~${hhmm(times[clears.idx])} (${fmtMinutes(clears.mins)})`;
        detail = `Chuva ativa agora (${rate} mm/h). Previsão de parar em ${fmtMinutes(clears.mins)}.${peakText}`;
      } else {
        headline = 'Chuva persistente nas próximas horas';
        detail = `Precipitação contínua prevista nas próximas 12h (pico de ${(maxRain * 4).toFixed(1)} mm/h).`;
      }
      return { status: 'raining', headline, detail, is_raining_now: true, arrives_in_minutes: null, clears_in_minutes: clears ? clears.mins : null, ...common };
    }

    if (arrives) {
      const when = hhmm(times[arrives.idx]);
      const headline = arrives.mins <= 30 ? `Chuva chegando em ~${arrives.mins} min! (às ${when})` : `Chuva prevista em ~${fmtMinutes(arrives.mins)} (às ${when})`;
      return {
        status: 'approaching',
        headline,
        detail: `Começa como ${classifyPrecipitation(p[arrives.idx]).toLowerCase()}.${peakText} Acompanhe a aproximação no radar ao vivo.`,
        is_raining_now: false,
        arrives_in_minutes: arrives.mins,
        clears_in_minutes: null,
        ...common,
      };
    }

    const baseHr = curHourIndex(om);
    const hr = om.hourly;
    for (let h = 1; h <= 12; h++) {
      const prob = at(hr.precipitation_probability, baseHr + h, null);
      if (prob == null) break;
      if (prob >= 50) {
        return {
          status: 'possible',
          headline: `Possível chuva por volta das ${hhmm(hr.time[baseHr + h])} (${Math.round(prob)}%)`,
          detail: `Os modelos indicam ${Math.round(prob)}% de chance de chuva em ~${h}h, sem sinal forte no nowcast de 15 min ainda.`,
          is_raining_now: false,
          arrives_in_minutes: null,
          clears_in_minutes: null,
          ...common,
        };
      }
    }

    return {
      status: 'clear',
      headline: 'Sem chuva prevista nas próximas 12 horas',
      detail: `Cobertura de nuvens em ${Math.round(num(c.cloud_cover))}%. Acompanhe o movimento das nuvens pelo satélite.`,
      is_raining_now: false,
      arrives_in_minutes: null,
      clears_in_minutes: null,
      ...common,
    };
  }

  // ---------- Insights ----------

  function dewPoint(t, rh) {
    const a = 17.62, b = 243.12;
    const g = Math.log(Math.min(100, Math.max(1, rh)) / 100) + (a * t) / (b + t);
    return (b * g) / (a - g);
  }
  function comfortLabel(dp) {
    if (dp < 10) return 'Ar seco';
    if (dp < 16) return 'Confortável';
    if (dp < 19) return 'Levemente úmido';
    if (dp < 22) return 'Abafado';
    if (dp < 25) return 'Muito abafado';
    return 'Opressivo';
  }
  const BF_LIMITS = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
  const BF_LABELS = ['Calmaria', 'Aragem', 'Brisa leve', 'Brisa fraca', 'Brisa moderada', 'Brisa forte', 'Vento fresco', 'Vento forte', 'Ventania', 'Ventania forte', 'Tempestade', 'Tempestade violenta', 'Furacão'];
  function aqiInfo(a) {
    if (a <= 50) return [1, 'Boa'];
    if (a <= 100) return [2, 'Moderada'];
    if (a <= 150) return [3, 'Ruim p/ sensíveis'];
    if (a <= 200) return [4, 'Ruim'];
    if (a <= 300) return [5, 'Muito ruim'];
    return [6, 'Perigosa'];
  }

  function buildInsights(om, aq) {
    const c = om.current;
    const baseHr = curHourIndex(om);
    const dp = dewPoint(num(c.temperature_2m), num(c.relative_humidity_2m));
    const wind = num(c.wind_speed_10m);
    const bf = BF_LIMITS.filter((l) => wind >= l).length;
    const pNow = num(at(om.hourly.pressure_msl, baseHr, c.pressure_msl));
    const p3h = num(at(om.hourly.pressure_msl, baseHr + 3, pNow));
    const delta = roundTo(p3h - pNow, 1);
    const trend = delta >= 1.5 ? 'Subindo (tempo firmando)' : delta <= -1.5 ? 'Caindo (pode piorar)' : 'Estável';
    const aqi = aq?.current?.us_aqi;
    const aqiMeta = Number.isFinite(aqi) ? aqiInfo(aqi) : null;
    const d = om.daily;
    const tmax = d.temperature_2m_max?.[0];
    const tmin = d.temperature_2m_min?.[0];

    let summary = `${Math.round(num(c.temperature_2m))}°C agora, sensação de ${Math.round(num(c.apparent_temperature))}°C, ${wmoLabel(c.weather_code).toLowerCase()}.`;
    if (Number.isFinite(tmax) && Number.isFinite(tmin)) summary += ` Hoje entre ${Math.round(tmin)}° e ${Math.round(tmax)}°.`;
    if (num(c.wind_gusts_10m) >= 50) summary += ` Rajadas fortes de até ${Math.round(c.wind_gusts_10m)} km/h.`;

    const sun = d.sunshine_duration?.[0];
    const light = d.daylight_duration?.[0];
    return {
      dew_point_c: roundTo(dp, 1),
      comfort: comfortLabel(dp),
      beaufort: bf,
      beaufort_label: BF_LABELS[bf],
      gust_kmh: Math.round(num(c.wind_gusts_10m)),
      pressure_hpa: Math.round(num(c.pressure_msl)),
      pressure_trend: trend,
      pressure_delta_3h: delta,
      aqi: Number.isFinite(aqi) ? aqi : null,
      aqi_label: aqiMeta ? aqiMeta[1] : null,
      aqi_level: aqiMeta ? aqiMeta[0] : null,
      sunshine_hours_today: Number.isFinite(sun) ? roundTo(sun / 3600, 1) : null,
      daylight_hours_today: Number.isFinite(light) ? roundTo(light / 3600, 1) : null,
      summary,
    };
  }

  // ---------- Sources ----------

  function forecastUrl(lat, lon) {
    return (
      `${OM_FORECAST}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m' +
      '&minutely_15=precipitation,rain,weather_code,visibility,wind_speed_10m' +
      '&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,precipitation,rain,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,wind_speed_10m,wind_direction_10m,uv_index,apparent_temperature,wind_gusts_10m,is_day,pressure_msl' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunshine_duration,daylight_duration,precipitation_hours' +
      '&forecast_minutely_15=48&forecast_hours=48&forecast_days=7&timezone=auto'
    );
  }

  async function weather(lat, lon, city) {
    const errors = [];
    const settle = (name, promise) =>
      promise.catch((e) => {
        errors.push(`${name}: ${e.message}`);
        return null;
      });
    const [om, rv, aq] = await Promise.all([
      settle('open-meteo', getJSON(forecastUrl(lat, lon), { ttl: 3 * 60e3 })),
      settle('rainviewer', getJSON('https://api.rainviewer.com/public/weather-maps.json', { ttl: 2 * 60e3 })),
      settle(
        'air-quality',
        getJSON(
          `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=us_aqi,european_aqi,pm10,pm2_5,ozone,nitrogen_dioxide,carbon_monoxide&timezone=auto`,
          { ttl: 20 * 60e3 }
        )
      ),
    ]);

    const unavailable = {
      status: 'unavailable',
      headline: 'Dados meteorológicos temporariamente indisponíveis',
      detail: 'Não foi possível obter a série de previsão agora. Tentando novamente em instantes.',
      is_raining_now: false,
      arrives_in_minutes: null,
      clears_in_minutes: null,
      peak_in_minutes: null,
      peak_mm: 0,
      max_rain_12h_mm: 0,
    };
    if (om) {
      om.minutely_15 = om.minutely_15 || {};
      om.hourly = om.hourly || {};
      om.daily = om.daily || {};
    }

    return {
      city,
      latitude: lat,
      longitude: lon,
      fetched_at: new Date().toISOString(),
      engine: 'Browser Nowcast Engine (modo estático)',
      open_meteo: om,
      rain_viewer: rv,
      air_quality: aq,
      climatempo: { status: 'not_mapped' },
      nowcast_slices: om ? buildNowcastSlices(om) : [],
      rain_timeline: om ? buildRainTimeline(om) : [],
      rain_eta: om ? computeRainEta(om) : unavailable,
      insights: om ? buildInsights(om, aq) : null,
      stale_sources: [],
      errors,
    };
  }

  const GRID_N = 7;
  const GRID_STEP = 0.35;
  const parseGMT = (s) => Date.parse(`${s}:00Z`) / 1000;

  function sampleAt(times, vals, t) {
    const n = Math.min(times.length, vals.length);
    if (!n) return 0;
    if (t <= times[0]) return num(vals[0]);
    if (t >= times[n - 1]) return num(vals[n - 1]);
    let i = 1;
    while (i < n && times[i] <= t) i++;
    const f = (t - times[i - 1]) / (times[i] - times[i - 1]);
    return num(vals[i - 1]) + (num(vals[i]) - num(vals[i - 1])) * f;
  }

  async function futureRadar(lat, lon) {
    const half = Math.floor(GRID_N / 2);
    const coords = [];
    for (let dy = -half; dy <= half; dy++) {
      for (let dx = -half; dx <= half; dx++) coords.push([lat + dy * GRID_STEP, lon + dx * GRID_STEP]);
    }
    const url =
      `${OM_FORECAST}?latitude=${coords.map((c) => c[0].toFixed(3)).join(',')}&longitude=${coords.map((c) => c[1].toFixed(3)).join(',')}` +
      '&minutely_15=precipitation&hourly=cloud_cover&past_minutely_15=2&forecast_minutely_15=20&past_hours=1&forecast_hours=6&timezone=GMT';
    const raw = await getJSON(url, { ttl: 10 * 60e3 });
    if (!Array.isArray(raw) || raw.length !== coords.length) throw new Error('grade incompleta');

    const series = raw.map((item) => ({
      pt: (item.minutely_15?.time || []).map(parseGMT),
      pv: item.minutely_15?.precipitation || [],
      ct: (item.hourly?.time || []).map(parseGMT),
      cv: item.hourly?.cloud_cover || [],
    }));
    const horizons = [[10, '+10 min'], [20, '+20 min'], [30, '+30 min'], [45, '+45 min'], [60, '+1 hora'], [90, '+1h30'], [120, '+2 horas'], [180, '+3 horas'], [240, '+4 horas']];
    const now = Math.floor(Date.now() / 1000);
    return {
      center_lat: lat,
      center_lon: lon,
      step_deg: GRID_STEP,
      grid_size: GRID_N,
      frames: horizons.map(([mins, label]) => {
        const ts = now + mins * 60;
        return {
          offset_minutes: mins,
          label,
          timestamp: ts,
          points: coords.map(([pLat, pLon], i) => ({
            lat: pLat,
            lon: pLon,
            precip_mm: roundTo(sampleAt(series[i].pt, series[i].pv, ts + 450), 2),
            cloud_pct: Math.round(sampleAt(series[i].ct, series[i].cv, ts)),
          })),
        };
      }),
    };
  }

  async function search(q) {
    const data = await getJSON(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=pt&format=json`,
      { ttl: 24 * 3600e3 }
    );
    return data.results || [];
  }

  let lastNominatim = 0;
  async function reverse(lat, lon) {
    const wait = lastNominatim + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    lastNominatim = Date.now();
    const r = await getJSON(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=16&addressdetails=1&accept-language=pt-BR`,
      { ttl: 24 * 3600e3, retries: 0 }
    );
    const a = r.address || {};
    const first = (...v) => v.find((x) => x) || '';
    const city = first(a.city, a.town, a.village, a.municipality, a.county);
    const hood = first(a.suburb, a.neighbourhood, a.quarter, a.city_district, a.hamlet);
    const label = hood && city && hood !== city ? `${hood}, ${city}` : first(city, r.name, a.state, a.country);
    return { label, name: r.name || '', city, state: a.state || '', country: a.country || '' };
  }

  window.ClimaEngine = { weather, futureRadar, search, reverse, _test: { computeRainEta, buildNowcastSlices, dewPoint } };
})();
