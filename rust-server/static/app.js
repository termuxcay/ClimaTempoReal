// rust-server/static/app.js
'use strict';

const STORAGE_LAST = 'clima_last_location_v1';
const STORAGE_SAVED = 'clima_saved_locations_v1';
const STORAGE_PREFS = 'clima_prefs_v2';
const DEFAULT_LOC = { city: 'Angra dos Reis', lat: -23.0067, lon: -44.3181 };
const REFRESH_MS = 5 * 60 * 1000;
const SAT_LATENCY_S = 40 * 60; // GOES/Himawari imagery shows up in GIBS ~30-40 min late

const $ = (id) => document.getElementById(id);
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
const num = (v, fb = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
const fmtTime = (unix) =>
  new Date(unix * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}
function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

const prefs = Object.assign({ layerMode: 'both', mapStyle: 'light', notify: false }, loadJSON(STORAGE_PREFS, {}));
const savePrefs = () => saveJSON(STORAGE_PREFS, prefs);

const state = {
  ...DEFAULT_LOC,
  pinMode: false,
  frames: [],
  frameIdx: 0,
  playing: false,
  timer: null,
  map: null,
  baseLayer: null,
  marker: null,
  futureLayer: null,
  tileLayers: new Map(),
  rvHost: 'https://tilecache.rainviewer.com',
  futureRadar: null,
  lastData: null,
  lastLoadAt: 0,
  loadSeq: 0,
  recenter: true,
  pendingTiles: 0,
};

// ---------- Data source ----------
// 'server' = Go aggregator + Rust engine (local); 'direct' = engine.js calling public APIs
// straight from the browser (static hosting such as GitHub Pages).
const Api = {
  mode: null,
  async init() {
    if (this.mode) return this.mode;
    if (location.hostname.endsWith('github.io') || location.protocol === 'file:') return (this.mode = 'direct');
    try {
      const r = await fetch('api/health', { signal: AbortSignal.timeout(2500) });
      const h = r.ok ? await r.json() : null;
      this.mode = h?.go_aggregator === 'connected' ? 'server' : 'direct';
    } catch (_) {
      this.mode = 'direct';
    }
    return this.mode;
  },
  async weather(lat, lon, city) {
    if ((await this.init()) === 'server') {
      return fetchJSON(`api/weather?lat=${lat}&lon=${lon}&city=${encodeURIComponent(city)}`);
    }
    return window.ClimaEngine.weather(lat, lon, city);
  },
  async futureRadar(lat, lon) {
    if ((await this.init()) === 'server') return fetchJSON(`api/future-radar?lat=${lat}&lon=${lon}`, 45000);
    return window.ClimaEngine.futureRadar(lat, lon);
  },
  async search(q, signal) {
    if ((await this.init()) === 'server') {
      const res = await fetch(`api/search?q=${encodeURIComponent(q)}`, { signal });
      return res.json();
    }
    return window.ClimaEngine.search(q);
  },
  async reverse(lat, lon) {
    if ((await this.init()) === 'server') return fetchJSON(`api/reverse?lat=${lat}&lon=${lon}`);
    return window.ClimaEngine.reverse(lat, lon);
  },
};

// ---------- UI helpers ----------

function toast(msg, kind = 'info', ms = 4000) {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  box.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

const wmoEmoji = (code, isDay = 1) => {
  if (code === 0) return isDay ? '☀️' : '🌙';
  if (code === 1 || code === 2) return isDay ? '⛅' : '☁️';
  if (code === 3) return '☁️';
  if (code === 45 || code === 48) return '🌫️';
  if (code >= 51 && code <= 57) return '🌦️';
  if (code >= 61 && code <= 67) return '🌧️';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '🌨️';
  if (code >= 80 && code <= 82) return isDay ? '🌦️' : '🌧️';
  if (code >= 95) return '⛈️';
  return '🌤️';
};

function compassDir(deg) {
  const dirs = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function uvInfo(uv) {
  if (uv >= 11) return ['Extremo', 'bad'];
  if (uv >= 8) return ['Muito alto', 'bad'];
  if (uv >= 6) return ['Alto', 'warn'];
  if (uv >= 3) return ['Moderado', 'warn'];
  return ['Baixo', 'good'];
}

// Same palette as the canvas future layer and the legend.
function rainColor(rateMmH) {
  if (rateMmH >= 30) return '#d946ef';
  if (rateMmH >= 7.6) return '#ef4444';
  if (rateMmH >= 2.5) return '#f59e0b';
  if (rateMmH >= 0.5) return '#22c55e';
  if (rateMmH > 0.1) return '#06b6d4';
  return '#38bdf8';
}

function setActive(selector, predicate) {
  document.querySelectorAll(selector).forEach((b) => b.classList.toggle('active', predicate(b)));
}

function syncQuickPills() {
  setActive('.pill', (p) =>
    Math.abs(parseFloat(p.dataset.lat) - state.lat) < 0.01 && Math.abs(parseFloat(p.dataset.lon) - state.lon) < 0.01
  );
}

// ---------- Location ----------

function loadInitialLocation() {
  const params = new URLSearchParams(location.search);
  const lat = parseFloat(params.get('lat'));
  const lon = parseFloat(params.get('lon'));
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    state.city = params.get('city') || 'Local compartilhado';
    state.lat = lat;
    state.lon = lon;
    return;
  }
  const last = loadJSON(STORAGE_LAST, null);
  if (last && typeof last.lat === 'number' && typeof last.lon === 'number') {
    state.city = last.city || 'Local Selecionado';
    state.lat = last.lat;
    state.lon = last.lon;
  }
}

function persistLocation() {
  saveJSON(STORAGE_LAST, { city: state.city, lat: state.lat, lon: state.lon });
  const url = new URL(location.href);
  url.searchParams.set('lat', state.lat.toFixed(4));
  url.searchParams.set('lon', state.lon.toFixed(4));
  url.searchParams.set('city', state.city);
  history.replaceState(null, '', url);
}

function selectLocation(city, lat, lon, { reverse = false } = {}) {
  state.city = city;
  state.lat = lat;
  state.lon = lon;
  state.recenter = true;
  persistLocation();
  syncQuickPills();
  $('city-title').textContent = city;
  loadWeather();
  if (reverse) reverseLookup(lat, lon);
}

async function reverseLookup(lat, lon) {
  try {
    const r = await Api.reverse(lat, lon);
    if (!r?.label || state.lat !== lat || state.lon !== lon) return;
    state.city = r.label;
    $('city-title').textContent = r.label;
    persistLocation();
    updateTitle();
  } catch (_) {}
}

function getSavedLocations() {
  const list = loadJSON(STORAGE_SAVED, []);
  return Array.isArray(list) ? list : [];
}

function setSavedLocations(list) {
  saveJSON(STORAGE_SAVED, list);
  renderSavedBar();
}

function renderSavedBar() {
  const list = getSavedLocations();
  const bar = $('saved-bar');
  const container = $('saved-locations');
  bar.classList.toggle('hidden', !list.length);
  container.innerHTML = list
    .map(
      (item, idx) => `
      <span class="saved-pill" data-idx="${idx}" role="button" tabindex="0">
        <span class="go-pin">📍 ${esc(item.city)}</span>
        <button class="del-pin" data-del="${idx}" title="Remover" aria-label="Remover ${esc(item.city)}">×</button>
      </span>`
    )
    .join('');
}

// ---------- Map ----------

function applyBasemap(style) {
  prefs.mapStyle = style;
  savePrefs();
  setActive('.map-style-btn', (b) => b.dataset.style === style);
  if (!state.map) return;
  if (state.baseLayer) state.map.removeLayer(state.baseLayer);
  const attribution = 'Radar: RainViewer · Previsão: Open-Meteo · Satélite: NASA GIBS';
  state.baseLayer =
    style === 'earth'
      ? L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
          attribution: `&copy; Esri | ${attribution}`,
          maxNativeZoom: 18,
          maxZoom: 19,
        })
      : L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: `&copy; OpenStreetMap | ${attribution}`,
          maxNativeZoom: 19,
          maxZoom: 19,
          className: style === 'dark' ? 'dark-basemap' : 'light-basemap',
        });
  state.baseLayer.addTo(state.map);
}

// Canvas layer that renders the model-based future grid (bilinear, feathered edges).
const FutureLayer = window.L
  ? L.Layer.extend({
      initialize() {
        this._frame = null;
        this._mode = 'both';
      },
      setFrame(frame, mode) {
        this._frame = frame;
        this._mode = mode;
        this._draw();
        return this;
      },
      onAdd(map) {
        this._map = map;
        this._canvas = L.DomUtil.create('canvas', 'future-canvas');
        this._canvas.style.pointerEvents = 'none';
        this._canvas.style.position = 'absolute';
        map.getPanes().overlayPane.appendChild(this._canvas);
        map.on('moveend zoomend resize', this._draw, this);
        this._draw();
      },
      onRemove(map) {
        map.off('moveend zoomend resize', this._draw, this);
        this._canvas?.remove();
      },
      _draw() {
        const map = this._map;
        if (!map || !this._canvas) return;
        const size = map.getSize();
        L.DomUtil.setPosition(this._canvas, map.containerPointToLayerPoint([0, 0]));
        this._canvas.width = size.x;
        this._canvas.height = size.y;
        const ctx = this._canvas.getContext('2d');
        ctx.clearRect(0, 0, size.x, size.y);

        const f = this._frame;
        const pts = f?.points || [];
        const N = f?.gridSize || Math.round(Math.sqrt(pts.length));
        if (!f || N < 2 || pts.length < N * N) return;

        const minLat = pts[0].lat;
        const maxLat = pts[N * N - 1].lat;
        const minLon = pts[0].lon;
        const maxLon = pts[N * N - 1].lon;
        const pTL = map.latLngToContainerPoint([maxLat, minLon]);
        const pBR = map.latLngToContainerPoint([minLat, maxLon]);
        const x0 = Math.max(0, Math.floor(pTL.x));
        const y0 = Math.max(0, Math.floor(pTL.y));
        const x1 = Math.min(size.x, Math.ceil(pBR.x));
        const y1 = Math.min(size.y, Math.ceil(pBR.y));
        if (x1 <= x0 || y1 <= y0) return;

        const step = 4;
        const w = Math.ceil((x1 - x0) / step);
        const h = Math.ceil((y1 - y0) / step);
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d');
        const img = octx.createImageData(w, h);
        const d = img.data;

        // Mercator: longitude depends only on x and latitude only on y -> precompute per axis.
        const span = N - 1;
        const us = new Float32Array(w);
        const vs = new Float32Array(h);
        for (let px = 0; px < w; px++) {
          const ll = map.containerPointToLatLng([x0 + px * step, y0]);
          us[px] = ((ll.lng - minLon) / (maxLon - minLon)) * span;
        }
        for (let py = 0; py < h; py++) {
          const ll = map.containerPointToLatLng([x0, y0 + py * step]);
          vs[py] = ((ll.lat - minLat) / (maxLat - minLat)) * span;
        }

        const showClouds = this._mode !== 'radar';
        const showRain = this._mode !== 'satellite';
        const field = (k) => pts.map((p) => num(p[k]));
        const cloudF = field('cloud_pct');
        const rainF = field('precip_mm');

        for (let py = 0; py < h; py++) {
          const v = vs[py];
          if (v < 0 || v > span) continue;
          const r0 = Math.min(span - 1, Math.floor(v));
          const fv = v - r0;
          const edgeV = Math.min(v, span - v, 0.7) / 0.7;
          for (let px = 0; px < w; px++) {
            const u = us[px];
            if (u < 0 || u > span) continue;
            const c0 = Math.min(span - 1, Math.floor(u));
            const fu = u - c0;
            const feather = edgeV * (Math.min(u, span - u, 0.7) / 0.7);

            const i00 = r0 * N + c0;
            const i10 = i00 + 1;
            const i01 = i00 + N;
            const i11 = i01 + 1;
            const bl = (F) =>
              F[i00] * (1 - fu) * (1 - fv) + F[i10] * fu * (1 - fv) + F[i01] * (1 - fu) * fv + F[i11] * fu * fv;

            let r = 0, g = 0, b = 0, a = 0;
            if (showClouds) {
              const cloud = bl(cloudF);
              if (cloud > 15) {
                a = Math.min(135, ((cloud - 15) / 85) * 135) * feather;
                r = 215; g = 228; b = 245;
              }
            }
            if (showRain) {
              const rate = bl(rainF) * 4;
              if (rate > 0.12) {
                const ra = Math.min(210, 70 + rate * 12) * feather;
                if (ra > a) {
                  const hex = rainColor(rate);
                  r = parseInt(hex.slice(1, 3), 16);
                  g = parseInt(hex.slice(3, 5), 16);
                  b = parseInt(hex.slice(5, 7), 16);
                  a = ra;
                }
              }
            }
            if (a > 2) {
              const idx = (py * w + px) * 4;
              d[idx] = r;
              d[idx + 1] = g;
              d[idx + 2] = b;
              d[idx + 3] = a;
            }
          }
        }

        octx.putImageData(img, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(off, x0, y0, w * step, h * step);
      },
    })
  : null;

function initMap() {
  if (!window.L) {
    $('radar-map').innerHTML = '<div class="map-error">Não foi possível carregar o mapa (Leaflet bloqueado ou sem internet).</div>';
    return;
  }
  state.map = L.map('radar-map', { center: [state.lat, state.lon], zoom: 7, maxZoom: 19, zoomControl: true });
  applyBasemap(prefs.mapStyle);

  const pulseIcon = L.divIcon({ className: '', html: '<div class="pulse-pin"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
  state.marker = L.marker([state.lat, state.lon], { draggable: true, icon: pulseIcon, keyboard: false }).addTo(state.map);
  state.marker.bindTooltip('Arraste para escolher outro ponto', { direction: 'top' });
  state.marker.on('dragend', () => {
    const p = state.marker.getLatLng();
    selectLocation(`Ponto (${p.lat.toFixed(3)}°, ${p.lng.toFixed(3)}°)`, p.lat, p.lng, { reverse: true });
  });

  state.map.on('click', (e) => {
    if (!state.pinMode) return;
    setPinMode(false);
    selectLocation(`Ponto (${e.latlng.lat.toFixed(3)}°, ${e.latlng.lng.toFixed(3)}°)`, e.latlng.lat, e.latlng.lng, {
      reverse: true,
    });
  });

  state.futureLayer = new FutureLayer().addTo(state.map);
}

function setPinMode(enabled) {
  state.pinMode = enabled;
  $('pin-mode-btn').classList.toggle('active', enabled);
  $('radar-map').classList.toggle('pin-active', enabled);
  $('map-hint').textContent = enabled
    ? 'Clique em qualquer lugar do mapa para definir sua posição exata! (Esc cancela)'
    : 'Arraste o pino azul ou clique em "📌 Marcar no Mapa" para escolher sua posição exata';
}

function satelliteLayerName(lon) {
  if (lon > 90 || lon < -170) return 'Himawari_AHI_Band13_Clean_Infrared';
  if (lon < -115) return 'GOES-West_ABI_Band13_Clean_Infrared';
  return 'GOES-East_ABI_Band13_Clean_Infrared';
}

function gibsSatUrl(unix) {
  const t = Math.min(unix, Date.now() / 1000 - SAT_LATENCY_S);
  const slot = Math.floor(t / 600) * 600; // imagery every 10 min
  const iso = new Date(slot * 1000).toISOString().slice(0, 19) + 'Z';
  const layer = satelliteLayerName(state.lon);
  return {
    key: `sat:${layer}:${slot}`,
    url: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${iso}/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png`,
    nativeZoom: 6,
  };
}

function buildTimelineFrames(rv, futureRadar) {
  const frames = [];
  if (rv?.radar) {
    state.rvHost = rv.host || state.rvHost;
    const satFrames = rv.satellite?.infrared || [];
    const past = rv.radar.past || [];
    const nowcast = rv.radar.nowcast || [];

    const satFor = (time) => {
      let best = null;
      for (const s of satFrames) if (!best || Math.abs(s.time - time) < Math.abs(best.time - time)) best = s;
      if (best && Math.abs(best.time - time) < 1800) {
        return { key: `sat:rv:${best.path}`, url: `${state.rvHost}${best.path}/256/{z}/{x}/{y}/0/0_0.png`, nativeZoom: 7 };
      }
      return gibsSatUrl(time);
    };
    const radarFor = (path) => ({ key: `radar:${path}`, url: `${state.rvHost}${path}/256/{z}/{x}/{y}/2/1_1.png` });

    past.forEach((f, i) => {
      frames.push({ time: f.time, kind: i === past.length - 1 ? 'now' : 'past', radar: radarFor(f.path), sat: satFor(f.time) });
    });
    nowcast.forEach((f) => {
      frames.push({ time: f.time, kind: 'nowcast', radar: radarFor(f.path), sat: satFor(f.time) });
    });
  }

  const lastRadarTime = frames.length ? frames[frames.length - 1].time : 0;
  for (const ff of futureRadar?.frames || []) {
    if (ff.timestamp <= lastRadarTime) continue;
    frames.push({
      time: ff.timestamp,
      kind: 'future',
      futureLabel: ff.label,
      points: ff.points,
      gridSize: futureRadar.grid_size,
    });
  }
  return frames;
}

function tileLayerFor(spec, opts) {
  let layer = state.tileLayers.get(spec.key);
  if (!layer) {
    layer = L.tileLayer(spec.url, {
      maxNativeZoom: spec.nativeZoom || 7,
      maxZoom: 19,
      ...opts,
      opacity: 0,
    });
    layer.on('loading', () => {
      state.pendingTiles++;
      $('map-loading').classList.remove('hidden');
    });
    layer.on('load', () => {
      state.pendingTiles = Math.max(0, state.pendingTiles - 1);
      if (!state.pendingTiles) $('map-loading').classList.add('hidden');
    });
    state.tileLayers.set(spec.key, layer);
    layer.addTo(state.map);
  }
  return layer;
}

const SAT_OPTS = { targetOpacity: 0.55, zIndex: 5, className: 'sat-layer' };
const RADAR_OPTS = { targetOpacity: 0.8, zIndex: 10 };

function pruneTileLayers() {
  const keep = new Set();
  for (const f of state.frames) {
    if (f.radar) keep.add(f.radar.key);
    if (f.sat) keep.add(f.sat.key);
  }
  for (const [key, layer] of state.tileLayers) {
    if (!keep.has(key)) {
      state.map.removeLayer(layer);
      state.tileLayers.delete(key);
    }
  }
  state.pendingTiles = 0;
  $('map-loading').classList.add('hidden');
}

function preloadAllFrames() {
  if (!state.map) return;
  const mode = prefs.layerMode;
  for (const f of state.frames) {
    if (f.sat && mode !== 'radar') tileLayerFor(f.sat, SAT_OPTS);
    if (f.radar && mode !== 'satellite') tileLayerFor(f.radar, RADAR_OPTS);
  }
}

const KIND_LABEL = { past: 'PASSADO', now: 'AGORA', nowcast: 'RADAR +' };

function renderMapFrame(idx) {
  const f = state.frames[idx];
  if (!f) return;
  state.frameIdx = idx;

  if (state.map) {
    const mode = prefs.layerMode;
    const active = new Set();
    if (f.kind !== 'future') {
      if (f.sat && mode !== 'radar') active.add(tileLayerFor(f.sat, SAT_OPTS));
      if (f.radar && mode !== 'satellite') active.add(tileLayerFor(f.radar, RADAR_OPTS));
    }
    // Toggle opacity instead of re-creating layers: no flicker, tiles stay cached.
    for (const layer of state.tileLayers.values()) {
      layer.setOpacity(active.has(layer) ? layer.options.targetOpacity : 0);
    }
    state.futureLayer?.setFrame(f.kind === 'future' ? f : null, mode);
  }

  $('frame-slider').value = idx;
  $('frame-time').textContent = fmtTime(f.time);
  const badge = $('frame-badge');
  badge.className = `frame-tag ${f.kind === 'nowcast' ? 'future' : f.kind}`;
  badge.textContent = f.kind === 'future' ? `PREVISÃO ${f.futureLabel.toUpperCase()}` : KIND_LABEL[f.kind];
}

function stopPlay() {
  clearTimeout(state.timer);
  state.playing = false;
  $('play-btn').textContent = '▶ Animar';
}

function togglePlay() {
  if (state.playing) return stopPlay();
  if (!state.frames.length) return;
  state.playing = true;
  $('play-btn').textContent = '⏸ Pausar';
  preloadAllFrames();
  const tick = () => {
    const cur = state.frames[state.frameIdx];
    const atEnd = state.frameIdx === state.frames.length - 1;
    const delay = atEnd ? 1800 : cur?.kind === 'now' ? 1400 : 650;
    state.timer = setTimeout(() => {
      if (!state.playing) return;
      renderMapFrame((state.frameIdx + 1) % state.frames.length);
      tick();
    }, delay);
  };
  tick();
}

function stepFrame(delta) {
  if (!state.frames.length) return;
  if (state.playing) stopPlay();
  const n = state.frames.length;
  renderMapFrame((state.frameIdx + delta + n) % n);
}

// ---------- Data ----------

async function fetchJSON(url, timeoutMs = 30000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  let body = null;
  try {
    body = await res.json();
  } catch (_) {}
  if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
  return body;
}

async function loadWeather({ silent = false } = {}) {
  const seq = ++state.loadSeq;
  const refreshBtn = $('refresh-btn');
  refreshBtn.disabled = true;
  refreshBtn.textContent = '⏳ Atualizando...';
  document.body.classList.add('is-loading');
  try {
    const [data, future] = await Promise.all([
      Api.weather(state.lat, state.lon, state.city),
      Api.futureRadar(state.lat, state.lon).catch(() => null),
    ]);
    if (seq !== state.loadSeq) return; // a newer request superseded this one
    state.futureRadar = future;
    state.lastData = data;
    state.lastLoadAt = Date.now();
    renderAll(data);
    if (!silent && data.stale_sources?.length) {
      toast(`Fonte instável, usando cache recente: ${data.stale_sources.join(', ')}`, 'warn');
    }
    if (!data.open_meteo && data.errors?.length) toast(`Previsão indisponível: ${data.errors[0]}`, 'error', 6000);
  } catch (err) {
    if (seq !== state.loadSeq) return;
    const offline = !navigator.onLine;
    toast(offline ? 'Sem conexão com a internet.' : `Falha ao atualizar: ${err.message}`, 'error', 6000);
    if (!state.lastData) {
      setBanner('unavailable', 'OFFLINE', 'Não foi possível carregar a previsão', Api.mode === 'server' ? 'Verifique se os servidores Go e Rust estão rodando e tente novamente.' : 'Verifique sua conexão com a internet e tente novamente.');
    }
  } finally {
    if (seq === state.loadSeq) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '↻ Atualizar';
      document.body.classList.remove('is-loading');
    }
  }
}

// ---------- Render ----------

const BADGES = { raining: 'CHOVENDO', approaching: 'CHUVA À VISTA', possible: 'POSSÍVEL CHUVA', clear: 'SEM CHUVA', unavailable: 'OFFLINE' };

function setBanner(status, badge, headline, detail) {
  $('eta-banner').className = `eta-banner ${status}`;
  $('eta-badge').textContent = badge;
  $('eta-headline').textContent = headline;
  $('eta-detail').textContent = detail;
}

function updateTitle() {
  const t = state.lastData?.open_meteo?.current?.temperature_2m;
  document.title = Number.isFinite(t) ? `${Math.round(t)}° ${state.city} — ClimaTempoReal` : 'ClimaTempoReal';
}

function hourIndex(om) {
  const prefix = om.current.time.slice(0, 13);
  const i = om.hourly.time.findIndex((t) => t.startsWith(prefix));
  return i < 0 ? 0 : i;
}

function renderAll(data) {
  const eta = data.rain_eta;
  setBanner(eta.status, BADGES[eta.status] || 'AO VIVO', eta.headline, eta.detail);
  $('last-updated').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  renderSources(data);

  const om = data.open_meteo;
  if (!om) return;

  const c = om.current;
  const ins = data.insights || {};
  const startHr = hourIndex(om);

  $('city-title').textContent = state.city;
  $('city-coords').textContent = `${data.latitude.toFixed(3)}°, ${data.longitude.toFixed(3)}° • ${om.timezone_abbreviation} • ${Math.round(om.elevation)} m`;
  $('current-icon').textContent = wmoEmoji(c.weather_code, c.is_day);
  $('current-temp').textContent = Math.round(c.temperature_2m);
  $('current-temp').classList.remove('skel');
  $('feels-like').textContent = `${Math.round(c.apparent_temperature)}°C`;
  $('current-precip').textContent = `${(Math.max(c.precipitation, c.rain) * 4).toFixed(1)} mm/h`;
  $('current-cond').textContent = data.nowcast_slices[0]?.weather_label || '--';
  $('summary-line').textContent = ins.summary || '';
  updateTitle();

  renderMetrics(om, ins, startHr);
  renderSun(om, ins);
  renderTips(data, om, ins, startHr);

  if (state.map) {
    if (state.recenter) {
      state.map.setView([data.latitude, data.longitude], Math.max(state.map.getZoom() || 7, 7));
      state.recenter = false;
    }
    state.marker.setLatLng([data.latitude, data.longitude]);
  }

  const wasPlaying = state.playing;
  if (wasPlaying) stopPlay();
  state.frames = buildTimelineFrames(data.rain_viewer, state.futureRadar);
  if (state.map) pruneTileLayers();
  const slider = $('frame-slider');
  slider.max = Math.max(0, state.frames.length - 1);
  const nowIdx = state.frames.findIndex((f) => f.kind === 'now');
  const startIdx = nowIdx >= 0 ? nowIdx : Math.max(0, state.frames.length - 1);
  $('slider-wrap').style.setProperty('--now-pct', state.frames.length > 1 ? `${(startIdx / (state.frames.length - 1)) * 100}%` : '0%');
  renderMapFrame(startIdx);
  if (wasPlaying) togglePlay();

  renderRainChart(data);
  renderNowcast(data);
  renderHourly(om, startHr);
  renderDaily(om);
  maybeNotify(data);
}

function renderMetrics(om, ins, startHr) {
  const c = om.current;
  const uvNow = num(om.hourly.uv_index?.[startHr]);
  const vis = num(om.hourly.visibility?.[startHr], 10000);
  const [uvTxt] = uvInfo(uvNow);

  $('metric-humidity').textContent = `${Math.round(c.relative_humidity_2m)}%`;
  $('metric-comfort').textContent = ins.comfort || '';
  $('metric-wind').textContent = `${Math.round(c.wind_speed_10m)} km/h ${compassDir(c.wind_direction_10m)}`;
  $('metric-beaufort').textContent = ins.beaufort_label ? `${ins.beaufort_label} (Beaufort ${ins.beaufort})` : '';
  $('metric-gust').textContent = `${Math.round(c.wind_gusts_10m)} km/h`;
  $('metric-uv').textContent = uvNow.toFixed(0);
  $('metric-uv-sub').textContent = uvTxt;
  $('metric-vis').textContent = vis >= 20000 ? '20+ km' : `${(vis / 1000).toFixed(1)} km`;
  $('metric-pressure').textContent = `${Math.round(c.pressure_msl)} hPa`;
  const delta = num(ins.pressure_delta_3h);
  $('metric-pressure-trend').textContent = ins.pressure_trend
    ? `${delta > 0 ? '↗' : delta < 0 ? '↘' : '→'} ${ins.pressure_trend}`
    : '';
  $('metric-dew').textContent = Number.isFinite(ins.dew_point_c) ? `${ins.dew_point_c.toFixed(1)}°C` : '--';

  const aqiEl = $('metric-aqi');
  if (Number.isFinite(ins.aqi)) {
    aqiEl.textContent = `${Math.round(ins.aqi)} US AQI`;
    aqiEl.dataset.level = ins.aqi_level;
    const pm = state.lastData?.air_quality?.current?.pm2_5;
    $('metric-aqi-sub').textContent = `${ins.aqi_label}${Number.isFinite(pm) ? ` · PM2.5 ${pm.toFixed(0)}` : ''}`;
  } else {
    aqiEl.textContent = '--';
    delete aqiEl.dataset.level;
    $('metric-aqi-sub').textContent = 'indisponível';
  }

  for (const lvl of ['high', 'mid', 'low']) {
    const v = num(c[`cloud_cover_${lvl}`]);
    $(`cloud-${lvl}-bar`).style.width = `${v}%`;
    $(`cloud-${lvl}-val`).textContent = `${Math.round(v)}%`;
  }
}

function renderSun(om, ins) {
  const rise = om.daily.sunrise?.[0];
  const set = om.daily.sunset?.[0];
  if (rise) $('sunrise-time').textContent = rise.slice(11, 16);
  if (set) $('sunset-time').textContent = set.slice(11, 16);
  if (rise && set) {
    // All three strings share the location's local clock, so compare them directly.
    const toMin = (s) => parseInt(s.slice(11, 13), 10) * 60 + parseInt(s.slice(14, 16), 10);
    const pct = Math.min(1, Math.max(0, (toMin(om.current.time) - toMin(rise)) / Math.max(1, toMin(set) - toMin(rise))));
    $('sun-dot').style.left = `${pct * 100}%`;
    $('sun-dot').classList.toggle('night', !om.current.is_day);
  }
  const parts = [];
  if (Number.isFinite(ins.daylight_hours_today)) parts.push(`${ins.daylight_hours_today.toFixed(1)} h de luz`);
  if (Number.isFinite(ins.sunshine_hours_today)) parts.push(`${ins.sunshine_hours_today.toFixed(1)} h de sol previstas`);
  $('sun-hours').textContent = parts.join(' · ');
}

function renderTips(data, om, ins, startHr) {
  const c = om.current;
  const eta = data.rain_eta;
  const maxRain = num(eta.max_rain_12h_mm);
  const uvMax = num(om.daily.uv_index_max?.[0]);
  const tips = [];

  tips.push(
    eta.is_raining_now || maxRain >= 0.5
      ? { cls: 'bad', title: '☂️ Guarda-chuva', text: 'Leve com você' }
      : maxRain > 0.05 || eta.status === 'possible'
        ? { cls: 'warn', title: '☂️ Guarda-chuva', text: 'Bom levar' }
        : { cls: 'good', title: '☂️ Guarda-chuva', text: 'Não precisa' }
  );
  tips.push(
    eta.is_raining_now || maxRain >= 0.2
      ? { cls: 'bad', title: '👕 Secar roupa', text: 'Vai chover' }
      : c.relative_humidity_2m > 80
        ? { cls: 'warn', title: '👕 Secar roupa', text: 'Seca devagar' }
        : { cls: 'good', title: '👕 Secar roupa', text: 'Ótimo agora' }
  );
  tips.push(
    uvMax >= 8
      ? { cls: 'bad', title: '🧴 Protetor solar', text: `UV ${uvMax.toFixed(0)} hoje — FPS 50` }
      : uvMax >= 3
        ? { cls: 'warn', title: '🧴 Protetor solar', text: `UV ${uvMax.toFixed(0)} — use FPS` }
        : { cls: 'good', title: '🧴 Protetor solar', text: 'UV baixo hoje' }
  );
  if ((ins.aqi_level || 0) >= 3) {
    tips.push({ cls: 'bad', title: '🫁 Ar livre', text: `Ar ${ins.aqi_label.toLowerCase()}` });
  } else if (c.wind_gusts_10m >= 50) {
    tips.push({ cls: 'bad', title: '🌬️ Rajadas', text: `Até ${Math.round(c.wind_gusts_10m)} km/h` });
  } else if (eta.is_raining_now) {
    tips.push({ cls: 'bad', title: '🏃 Ar livre', text: 'Chuva no local' });
  } else if (c.apparent_temperature >= 32) {
    tips.push({ cls: 'warn', title: '🥤 Hidratação', text: 'Calor forte, beba água' });
  } else {
    tips.push({ cls: 'good', title: '🏃 Ar livre', text: 'Clima agradável' });
  }

  $('tips-grid').innerHTML = tips
    .map((t) => `<div class="tip-card ${t.cls}"><span>${t.title}</span><strong>${esc(t.text)}</strong></div>`)
    .join('');
}

function svgEl(viewW, viewH, inner) {
  return `<svg viewBox="0 0 ${viewW} ${viewH}" preserveAspectRatio="none" role="img">${inner}</svg>`;
}

function renderRainChart(data) {
  const pts = data.rain_timeline || [];
  const el = $('rain-chart');
  const peakEl = $('rain-peak');
  if (!pts.length) {
    el.innerHTML = '';
    peakEl.textContent = '';
    return;
  }
  // Size the viewBox to the real box so text and bars are never stretched.
  const W = Math.max(320, el.clientWidth || 640), H = el.clientHeight || 130, padB = 20, padT = 8;
  const rates = pts.map((p) => num(p.precipitation_mm) * 4);
  const peak = Math.max(...rates);
  const scaleMax = Math.max(8, peak);
  // sqrt scale so drizzle is still visible next to a downpour
  const y = (r) => H - padB - Math.sqrt(r / scaleMax) * (H - padB - padT);
  const bw = W / pts.length;

  let inner = '';
  for (const [label, r] of [['fraca', 0.5], ['moderada', 2.5], ['forte', 7.6]]) {
    if (r > scaleMax) continue;
    const yy = y(r).toFixed(1);
    inner += `<line x1="0" x2="${W}" y1="${yy}" y2="${yy}" class="grid-line"/><text x="${W - 4}" y="${yy - 3}" class="axis-label" text-anchor="end">${label}</text>`;
  }
  pts.forEach((p, i) => {
    const r = rates[i];
    const x = i * bw + 3;
    const top = r > 0.1 ? y(r) : H - padB - 2;
    const fill = r > 0.1 ? rainColor(r) : 'rgba(148,163,184,0.18)';
    inner += `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${(bw - 6).toFixed(1)}" height="${(H - padB - top).toFixed(1)}" rx="3" fill="${fill}"><title>${esc(p.time)} — ${r.toFixed(1)} mm/h (${esc(p.intensity)})</title></rect>`;
    if (i % 4 === 0) {
      inner += `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${H - 5}" class="axis-label" text-anchor="middle">${i === 0 ? 'Agora' : esc(p.time)}</text>`;
    }
  });
  if (peak <= 0.1) {
    inner += `<text x="${W / 2}" y="${(H - padB) / 2 + 4}" class="chart-empty" text-anchor="middle">Sem chuva nas próximas 4 horas</text>`;
  }
  el.innerHTML = svgEl(W, H, inner);

  const eta = data.rain_eta;
  peakEl.innerHTML =
    peak > 0.1 && eta.peak_in_minutes != null
      ? `Pico: <strong style="color:${rainColor(eta.peak_mm * 4)}">${(eta.peak_mm * 4).toFixed(1)} mm/h</strong> ${eta.peak_in_minutes === 0 ? 'agora' : `em ~${eta.peak_in_minutes} min`}`
      : '';
}

function renderNowcast(data) {
  $('nowcast-grid').innerHTML = data.nowcast_slices
    .map((s) => {
      const rate = s.precipitation_mm * 4;
      const wet = s.precipitation_mm > 0.05 || s.rain_probability_pct >= 50;
      return `
      <div class="nowcast-item ${wet ? 'wet' : ''}">
        <div class="nowcast-label">${esc(s.label)}</div>
        <div class="nowcast-icon" title="${esc(s.weather_label)}">${wmoEmoji(s.weather_code, s.is_day)}</div>
        <div class="nowcast-mm">${rate.toFixed(1)} mm/h</div>
        <div class="nowcast-sub">${esc(s.intensity)}</div>
        <div class="nowcast-sub">☔ ${Math.round(s.rain_probability_pct)}% • ☁️ ${Math.round(s.cloud_cover_pct)}%</div>
        <div class="nowcast-sub">💨 ${Math.round(s.wind_kmh)} km/h</div>
      </div>`;
    })
    .join('');
}

function renderHourly(om, startHr) {
  const h = om.hourly;
  const end = Math.min(startHr + 24, h.time.length);
  const idxs = [];
  for (let i = startHr; i < end; i++) idxs.push(i);

  // Chart: temperature line over precipitation-probability bars
  if (idxs.length > 1) {
    const box = $('hourly-chart');
    const W = Math.max(320, box.clientWidth || 720), H = box.clientHeight || 150, padT = 22, padB = 22;
    const temps = idxs.map((i) => num(h.temperature_2m[i]));
    const tMin = Math.min(...temps), tMax = Math.max(...temps);
    const tSpan = Math.max(2, tMax - tMin);
    const step = W / idxs.length;
    const xAt = (k) => k * step + step / 2;
    const yT = (t) => padT + (1 - (t - tMin) / tSpan) * (H - padT - padB - 34);
    let inner = '<defs><linearGradient id="tgrad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#f59e0b" stop-opacity=".35"/><stop offset="1" stop-color="#f59e0b" stop-opacity="0"/></linearGradient></defs>';
    idxs.forEach((i, k) => {
      const prob = num(h.precipitation_probability[i]);
      const bh = (prob / 100) * 30;
      inner += `<rect x="${(k * step + 2).toFixed(1)}" y="${(H - padB - bh).toFixed(1)}" width="${(step - 4).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="#38bdf8" opacity="${(0.25 + prob / 160).toFixed(2)}"/>`;
    });
    const line = temps.map((t, k) => `${xAt(k).toFixed(1)},${yT(t).toFixed(1)}`).join(' ');
    inner += `<polygon points="${xAt(0).toFixed(1)},${H - padB} ${line} ${xAt(temps.length - 1).toFixed(1)},${H - padB}" fill="url(#tgrad)"/>`;
    inner += `<polyline points="${line}" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    idxs.forEach((i, k) => {
      const x = xAt(k);
      if (k % 3 === 0) {
        inner += `<circle cx="${x.toFixed(1)}" cy="${yT(temps[k]).toFixed(1)}" r="3" fill="#f59e0b"/>`;
        inner += `<text x="${x.toFixed(1)}" y="${(yT(temps[k]) - 8).toFixed(1)}" class="chart-val" text-anchor="middle">${Math.round(temps[k])}°</text>`;
        inner += `<text x="${x.toFixed(1)}" y="${H - 6}" class="axis-label" text-anchor="middle">${h.time[i].slice(11, 16)}</text>`;
      }
      inner += `<rect x="${(k * step).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${H}" fill="transparent"><title>${h.time[i].slice(11, 16)} — ${temps[k].toFixed(1)}°C, chuva ${Math.round(num(h.precipitation_probability[i]))}%</title></rect>`;
    });
    box.innerHTML = svgEl(W, H, inner);
  }

  $('hourly-list').innerHTML = idxs
    .map(
      (i) => `
      <div class="hour-card">
        <span class="mono muted">${h.time[i].slice(11, 16)}</span>
        <span class="hour-icon">${wmoEmoji(h.weather_code[i], h.is_day?.[i] ?? 1)}</span>
        <strong>${Math.round(h.temperature_2m[i])}°C</strong>
        <span class="small">☔ ${Math.round(num(h.precipitation_probability[i]))}%</span>
        <span class="small muted">${num(h.precipitation[i]).toFixed(1)} mm</span>
        <span class="small muted">💨 ${Math.round(num(h.wind_speed_10m[i]))}</span>
      </div>`
    )
    .join('');
}

function renderDaily(om) {
  const d = om.daily;
  const weekMin = Math.min(...d.temperature_2m_min);
  const weekMax = Math.max(...d.temperature_2m_max);
  const span = Math.max(1, weekMax - weekMin);

  $('daily-list').innerHTML = d.time
    .map((dateStr, i) => {
      const date = new Date(dateStr + 'T12:00:00');
      const weekday = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : date.toLocaleDateString('pt-BR', { weekday: 'long' });
      const capDay = weekday.charAt(0).toUpperCase() + weekday.slice(1).replace('-feira', '');
      const dateFmt = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
      const tMin = d.temperature_2m_min[i];
      const tMax = d.temperature_2m_max[i];
      const leftPct = ((tMin - weekMin) / span) * 100;
      const widthPct = Math.max(8, ((tMax - tMin) / span) * 100);
      const prob = Math.round(num(d.precipitation_probability_max[i]));
      return `
      <div class="daily-row">
        <div class="daily-day"><strong>${capDay}</strong><small>${dateFmt}</small></div>
        <span class="daily-icon">${wmoEmoji(d.weather_code[i], 1)}</span>
        <div class="small daily-rain ${prob >= 60 ? 'wet' : ''}">☔ ${prob}% • ${num(d.precipitation_sum[i]).toFixed(1)} mm<br><span class="muted">💨 ${Math.round(num(d.wind_speed_10m_max[i]))} km/h · UV ${Math.round(num(d.uv_index_max[i]))}</span></div>
        <div class="temp-range-wrap mono">
          <span class="muted">${Math.round(tMin)}°</span>
          <div class="temp-bar-track"><div class="temp-bar-fill" style="left:${leftPct.toFixed(0)}%;width:${Math.min(100 - leftPct, widthPct).toFixed(0)}%"></div></div>
          <strong>${Math.round(tMax)}°</strong>
        </div>
      </div>`;
    })
    .join('');
}

function renderSources(data) {
  const stale = new Set(data.stale_sources || []);
  const failed = (name) => (data.errors || []).some((e) => e.startsWith(name));
  const chip = (label, key, ok) => {
    const cls = !ok || failed(key) ? 'bad' : stale.has(key) ? 'warn' : 'good';
    return `<span class="src-chip ${cls}">${label}</span>`;
  };
  const ct = data.climatempo || {};
  const ctChip =
    ct.status === 'ok'
      ? `<a class="src-chip good" href="${esc(ct.url)}" target="_blank" rel="noopener" title="${esc(ct.summary)}">Climatempo ↗</a>`
      : ct.status === 'not_mapped'
        ? ''
        : `<span class="src-chip warn" title="${esc(ct.summary)}">Climatempo</span>`;
  $('sources').innerHTML =
    chip('Open-Meteo', 'open-meteo', !!data.open_meteo) +
    chip('RainViewer', 'rainviewer', !!data.rain_viewer) +
    chip('Qualidade do ar', 'air-quality', !!data.air_quality) +
    `<span class="src-chip ${state.futureRadar ? 'good' : 'warn'}">Radar futuro</span>` +
    ctChip +
    `<span class="src-chip mode" title="${Api.mode === 'server' ? 'Go aggregator + Rust nowcast' : 'Cálculo feito no seu navegador'}">Motor: ${Api.mode === 'server' ? 'servidor local' : 'navegador'}</span>`;
}

// ---------- Notifications ----------

function updateNotifyBtn() {
  const btn = $('notify-btn');
  btn.classList.toggle('active', prefs.notify);
  btn.textContent = prefs.notify ? '🔔 Aviso ligado' : '🔕 Avisar chuva';
}

async function toggleNotify() {
  if (!('Notification' in window)) return toast('Seu navegador não suporta notificações.', 'warn');
  if (!prefs.notify) {
    const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (perm !== 'granted') return toast('Permissão de notificação negada.', 'warn');
    prefs.notify = true;
    toast('Você será avisado quando a chuva estiver a até 30 min.', 'good');
  } else {
    prefs.notify = false;
  }
  savePrefs();
  updateNotifyBtn();
  if (prefs.notify && state.lastData) maybeNotify(state.lastData);
}

function maybeNotify(data) {
  if (!prefs.notify || Notification.permission !== 'granted') return;
  const eta = data.rain_eta;
  if (eta.status !== 'approaching' || eta.arrives_in_minutes == null || eta.arrives_in_minutes > 30) return;
  const key = `${state.lat.toFixed(2)},${state.lon.toFixed(2)}:${Math.floor(Date.now() / 3600000)}`;
  if (sessionStorage.getItem('clima_notified') === key) return;
  sessionStorage.setItem('clima_notified', key);
  new Notification(`☔ ${state.city}`, { body: eta.headline, tag: 'clima-rain' });
}

// ---------- Search ----------

const searchInput = $('city-search');
const dropdown = $('search-results');
let searchTimeout = null;
let searchAbort = null;
let searchItems = [];
let searchActive = -1;

function closeDropdown() {
  dropdown.classList.add('hidden');
  searchInput.setAttribute('aria-expanded', 'false');
  searchActive = -1;
}

function renderSearch(items) {
  searchItems = items;
  searchActive = -1;
  dropdown.innerHTML = items.length
    ? items
        .map(
          (c, i) => `
      <div class="search-item" role="option" data-i="${i}">
        <span><strong>${esc(c.name)}</strong>${c.admin1 ? ', ' + esc(c.admin1) : ''}</span>
        <span class="muted">${esc(c.country || '')}</span>
      </div>`
        )
        .join('')
    : '<div class="search-empty muted">Nenhum local encontrado</div>';
  dropdown.classList.remove('hidden');
  searchInput.setAttribute('aria-expanded', 'true');
}

function pickSearch(i) {
  const c = searchItems[i];
  if (!c) return;
  closeDropdown();
  searchInput.value = '';
  searchInput.blur();
  selectLocation(c.name, c.latitude, c.longitude);
}

searchInput.addEventListener('input', () => {
  clearTimeout(searchTimeout);
  const q = searchInput.value.trim();
  if (q.length < 2) return closeDropdown();
  searchTimeout = setTimeout(async () => {
    searchAbort?.abort();
    searchAbort = new AbortController();
    try {
      const items = await Api.search(q, searchAbort.signal);
      if (searchInput.value.trim() !== q) return;
      renderSearch(Array.isArray(items) ? items : []);
    } catch (err) {
      if (err.name !== 'AbortError') toast('Busca indisponível no momento.', 'warn');
    }
  }, 250);
});

searchInput.addEventListener('keydown', (e) => {
  if (dropdown.classList.contains('hidden') || !searchItems.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = searchItems.length;
    searchActive = (searchActive + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    dropdown.querySelectorAll('.search-item').forEach((el, i) => el.classList.toggle('active', i === searchActive));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    pickSearch(searchActive >= 0 ? searchActive : 0);
  }
});

dropdown.addEventListener('click', (e) => {
  const item = e.target.closest('.search-item');
  if (item) pickSearch(parseInt(item.dataset.i, 10));
});

// ---------- Events ----------

document.querySelectorAll('.pill').forEach((btn) => {
  btn.addEventListener('click', () => selectLocation(btn.dataset.city, parseFloat(btn.dataset.lat), parseFloat(btn.dataset.lon)));
});

document.querySelectorAll('.layer-btn[data-layer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    prefs.layerMode = btn.dataset.layer;
    savePrefs();
    setActive('.layer-btn[data-layer]', (b) => b.dataset.layer === prefs.layerMode);
    renderMapFrame(state.frameIdx);
  });
});

document.querySelectorAll('.map-style-btn').forEach((btn) => {
  btn.addEventListener('click', () => applyBasemap(btn.dataset.style));
});

$('pin-mode-btn').addEventListener('click', () => setPinMode(!state.pinMode));

$('street-zoom-btn').addEventListener('click', () => {
  if (!state.map) return;
  state.map.setView([state.lat, state.lon], state.map.getZoom() >= 13 ? 7 : 15);
});

$('save-location-btn').addEventListener('click', () => {
  const custom = prompt('Nome para salvar este local:', state.city);
  if (!custom || !custom.trim()) return;
  const name = custom.trim().slice(0, 60);
  const list = getSavedLocations().filter((x) => Math.abs(x.lat - state.lat) > 0.01 || Math.abs(x.lon - state.lon) > 0.01);
  list.unshift({ city: name, lat: state.lat, lon: state.lon });
  state.city = name;
  persistLocation();
  setSavedLocations(list.slice(0, 12));
  $('city-title').textContent = name;
  updateTitle();
  toast(`"${name}" salvo nos favoritos.`, 'good');
});

$('saved-locations').addEventListener('click', (e) => {
  const delBtn = e.target.closest('.del-pin');
  if (delBtn) {
    const list = getSavedLocations();
    list.splice(parseInt(delBtn.dataset.del, 10), 1);
    setSavedLocations(list);
    return;
  }
  const pill = e.target.closest('.saved-pill');
  const item = pill && getSavedLocations()[parseInt(pill.dataset.idx, 10)];
  if (item) selectLocation(item.city, item.lat, item.lon);
});
$('saved-locations').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('saved-pill')) e.target.click();
});

$('frame-slider').addEventListener('input', (e) => {
  if (state.playing) stopPlay();
  renderMapFrame(parseInt(e.target.value, 10));
});

$('play-btn').addEventListener('click', togglePlay);
$('refresh-btn').addEventListener('click', () => loadWeather());
$('notify-btn').addEventListener('click', toggleNotify);

$('share-btn').addEventListener('click', async () => {
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ title: `Tempo em ${state.city}`, url: location.href });
    } else {
      await navigator.clipboard.writeText(location.href);
      toast('Link copiado!', 'good', 2500);
    }
  } catch (_) {}
});

$('geo-btn').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('Geolocalização não suportada.', 'warn');
  const btn = $('geo-btn');
  btn.textContent = '⏳';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.textContent = '📍';
      selectLocation('Minha localização', pos.coords.latitude, pos.coords.longitude, { reverse: true });
    },
    (err) => {
      btn.textContent = '📍';
      toast(err.code === 1 ? 'Permissão de localização negada.' : 'Não foi possível obter sua localização.', 'warn');
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-wrap')) closeDropdown();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeDropdown();
    if (state.pinMode) setPinMode(false);
    return;
  }
  const typing = e.target.closest('input, textarea, select, [contenteditable]');
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ' && !e.target.closest('button')) {
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'ArrowRight') stepFrame(1);
  else if (e.key === 'ArrowLeft') stepFrame(-1);
  else if (e.key === 'r' || e.key === 'R') loadWeather();
  else if (e.key === '/') {
    e.preventDefault();
    searchInput.focus();
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - state.lastLoadAt > 2 * 60 * 1000) loadWeather({ silent: true });
  if (document.hidden && state.playing) stopPlay();
});
window.addEventListener('online', () => {
  toast('Conexão restabelecida.', 'good', 2500);
  loadWeather({ silent: true });
});
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const data = state.lastData;
    if (!data?.open_meteo) return;
    renderRainChart(data);
    renderHourly(data.open_meteo, hourIndex(data.open_meteo));
  }, 150);
});
window.addEventListener('offline', () => toast('Você está offline — exibindo os últimos dados.', 'warn'));

window.addEventListener('DOMContentLoaded', () => {
  loadInitialLocation();
  persistLocation();
  $('city-title').textContent = state.city;
  syncQuickPills();
  setActive('.layer-btn[data-layer]', (b) => b.dataset.layer === prefs.layerMode);
  updateNotifyBtn();
  renderSavedBar();
  initMap();
  if (!state.map) setActive('.map-style-btn', (b) => b.dataset.style === prefs.mapStyle);
  loadWeather();
  setInterval(() => {
    if (!document.hidden) loadWeather({ silent: true });
  }, REFRESH_MS);
});
