// Pruebas de lógica meteorológica de app.js con datos sintéticos.
// Ejecutar desde la raíz del repositorio: node --test tests/
// No usa dependencias externas: carga app.js real en un contexto vm con un DOM mínimo simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const APP_SOURCE = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

// Elemento DOM genérico: acepta cualquier propiedad o llamada sin fallar.
function stubElement() {
  const cache = new Map();
  const target = function () {};
  return new Proxy(target, {
    get(_, prop) {
      if (prop === Symbol.iterator) return function* () {};
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'then') return undefined;
      if (prop === 'children') { // capas de fondo que espera setAtmosphere
        if (!cache.has(prop)) cache.set(prop, [stubElement(), stubElement()]);
        return cache.get(prop);
      }
      if (!cache.has(prop)) cache.set(prop, stubElement());
      return cache.get(prop);
    },
    set(_, prop, value) { cache.set(prop, value); return true; },
    apply() { return stubElement(); },
  });
}

// Carga app.js en un contexto vm. Al cargarse, app.js ejecuta loadWeather(): por defecto sin
// conexión (navigator.onLine=false) para que no haga nada; las pruebas de flujo pasan geolocation y fetch.
function loadApp({ fetch, online = false, geolocation, caches } = {}) {
  const elements = new Map();
  const events = [];
  const context = {
    console, URL, URLSearchParams, AbortSignal, AbortController, Intl,
    setTimeout, clearTimeout, Response, atob,
    fetch: fetch ?? (() => Promise.reject(new Error('sin red en pruebas'))),
    document: {
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, stubElement());
        return elements.get(id);
      },
      createElement: () => stubElement(),
      baseURI: 'https://example.test/clima-app/',
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    navigator: { onLine: online, userAgent: 'node-test', platform: 'node', ...(geolocation ? { geolocation } : {}) },
    window: { addEventListener() {}, dispatchEvent: event => events.push(event.detail?.state) },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    ...(caches ? { caches } : {}),
  };
  vm.createContext(context);
  vm.runInContext(APP_SOURCE, context, { filename: 'app.js' });
  context.elements = elements;
  context.events = events;
  context.text = id => String(elements.get(id)?.textContent ?? '');
  return context;
}

const app = loadApp();
const TZ = 'America/Argentina/Buenos_Aires';
const OFFSET = -10800;
const NOW = Date.parse('2026-12-26T12:00:00Z'); // 09:00 en Buenos Aires

// Modelo Open-Meteo sintético: 48 h desde las 00:00 locales del 26/12.
function openMeteo(key, { temp = 20, precip = 0, code = 0, overrides = {}, daily = {} } = {}) {
  const time = Array.from({ length: 48 }, (_, h) => {
    const date = new Date(Date.UTC(2026, 11, 26, h));
    return date.toISOString().slice(0, 16);
  });
  const fill = value => time.map(() => value);
  return {
    key,
    data: {
      timezone: TZ, utc_offset_seconds: OFFSET,
      hourly: {
        time,
        temperature_2m: time.map((_, i) => overrides[i]?.temp ?? temp),
        precipitation: time.map((_, i) => (overrides[i] && 'precip' in overrides[i] ? overrides[i].precip : precip)),
        weather_code: time.map((_, i) => (overrides[i] && 'code' in overrides[i] ? overrides[i].code : code)),
        relative_humidity_2m: fill(60), apparent_temperature: fill(temp),
        wind_speed_10m: fill(10), wind_gusts_10m: fill(20),
      },
      daily: {
        time: ['2026-12-26', '2026-12-27'],
        temperature_2m_max: daily.max ?? [28, 29],
        temperature_2m_min: daily.min ?? [18, 19],
        precipitation_sum: daily.precip ?? [0, 0],
        weather_code: daily.code ?? [0, 0],
      },
    },
  };
}

// Instante UTC de la hora local h del 26/12 (Buenos Aires, UTC−3).
const localHour = h => Date.UTC(2026, 11, 26, h) - OFFSET * 1000;

test('consensusFor: sin datos de precipitación devuelve null, no cero', () => {
  const c = app.consensusFor([{ key: 'a', temp: 20 }, { key: 'b', temp: 21 }]);
  assert.equal(c.precipitation, null);
});

test('consensusFor: la precipitación usa todos los modelos, no solo el grupo térmico', () => {
  const c = app.consensusFor([
    { key: 'a', temp: 20, precipitation: 0 }, { key: 'b', temp: 20, precipitation: 0 },
    { key: 'c', temp: 26, precipitation: 4 }, { key: 'd', temp: 26, precipitation: 4 },
  ]);
  assert.equal(c.precipitation, 2);
});

test('consensusFor: sin códigos de tiempo devuelve null, no "despejado"', () => {
  const c = app.consensusFor([{ key: 'a', temp: 20 }, { key: 'b', temp: 21 }]);
  assert.equal(c.code, null);
});

test('consensusWeatherCode: mediana por severidad', () => {
  const codes = list => app.consensusWeatherCode(list.map(code => ({ code })));
  assert.equal(codes([0, 61, 63]), 61, 'dos de tres con lluvia no debe mostrar despejado');
  assert.equal(codes([3, 61, 61]), 61);
  assert.equal(codes([0, 0, 61, 61]), 0, 'empate 2/2: sin mayoría no se muestra el fenómeno más severo');
  assert.equal(codes([2, 3, 61, 63]), 3);
  assert.equal(codes([0, 0, 0, 95]), 0, 'un solo modelo con tormenta no define el ícono');
  assert.equal(codes([61, 95, 95]), 95);
  assert.equal(codes([]), null);
  assert.equal(codes([null, undefined]), null);
});

test('weatherInfo: código ausente se rotula como no disponible', () => {
  const noon = new Date(localHour(12));
  assert.equal(app.weatherInfoAtTime(null, noon, -34.6, -58.4)[1], 'Condición no disponible');
  assert.equal(app.weatherInfoAtTime(61, noon, -34.6, -58.4)[1], 'Lluvia ligera');
});

test('hourlyForecast: la lluvia de la hora no desaparece por el agrupamiento térmico', () => {
  const at9 = { 9: { precip: 5 } };
  const items = [
    openMeteo('ecmwf', { temp: 20 }), openMeteo('gfs', { temp: 20 }),
    openMeteo('icon', { temp: 25, overrides: at9 }),
    openMeteo('smn-like', { temp: 25, overrides: at9 }),
  ];
  const hour = app.hourlyForecast(items, NOW).find(h => h.time === localHour(9));
  assert.ok(hour, 'existe la hora 09:00');
  assert.equal(hour.precip, 2.5, 'mediana de [0, 0, 5, 5]');
});

test('hourlyForecast: el ícono horario no depende del modelo con temperatura intermedia', () => {
  const items = [
    openMeteo('ecmwf', { temp: 20, code: 61 }),
    openMeteo('gfs', { temp: 21, code: 3 }),
    openMeteo('icon', { temp: 22, code: 61 }),
  ];
  const hour = app.hourlyForecast(items, NOW)[0];
  assert.equal(hour.code, 61);
});

test('dailyForecast: el ícono diario no es siempre el del segundo modelo', () => {
  const items = [
    openMeteo('ecmwf', { daily: { code: [61, 0] } }),
    openMeteo('gfs', { daily: { code: [3, 0] } }),
    openMeteo('icon', { daily: { code: [61, 0] } }),
  ];
  const [today] = app.dailyForecast(items);
  assert.equal(today.desc, 'Lluvia ligera');
});

test('dailyForecast: sin acumulados diarios la lluvia queda ausente, no en cero', () => {
  const items = ['ecmwf', 'gfs', 'icon'].map(key => openMeteo(key, { daily: { precip: [null, null] } }));
  const [today] = app.dailyForecast(items);
  assert.equal(today.forecastPrecip, null);
  assert.equal(today.precip, null);
});

test('dailyForecast: con acumulados válidos conserva la mediana', () => {
  const items = [
    openMeteo('ecmwf', { daily: { precip: [10, 0] } }),
    openMeteo('gfs', { daily: { precip: [2, 0] } }),
    openMeteo('icon', { daily: { precip: [6, 0] } }),
  ];
  const [today] = app.dailyForecast(items);
  assert.equal(today.precip, 6);
});

// Regresión: el aviso de próxima lluvia no debe cambiar con estas correcciones.
test('rainOutlookDetails (regresión): tres modelos con lluvia a las 15 h', () => {
  const rainAt15 = { 15: { precip: 3, code: 63 } };
  const items = ['ecmwf', 'gfs', 'icon'].map(key => openMeteo(key, { overrides: rainAt15 }));
  const result = app.rainOutlookDetails(items, NOW);
  assert.match(result.text, /^Lluvia probable en aproximadamente 6 horas \(\d\d:30 h\)$/);
  assert.equal(result.mm, 3);
  assert.equal(result.agreeingModels, 3);
});

test('rainOutlookDetails (regresión): todo seco y un solo modelo con lluvia', () => {
  const dry = ['ecmwf', 'gfs', 'icon'].map(key => openMeteo(key));
  assert.equal(app.rainOutlookDetails(dry, NOW).text, 'No hay lluvias previstas en las próximas 24 horas');
  const one = [openMeteo('ecmwf', { overrides: { 15: { precip: 3, code: 63 } } }), openMeteo('gfs'), openMeteo('icon')];
  assert.equal(app.rainOutlookDetails(one, NOW).text, 'Posible lluvia en las próximas 24 horas, sin consenso sobre el horario');
});

test('fetchNearestSMNObservation: descarta observaciones de más de 90 minutos', async () => {
  const at = minutesAgo => ({
    ok: true,
    observation: {
      temp: 25, time: new Date(Date.now() - minutesAgo * 60000).toISOString(),
      ageMinutes: minutesAgo, station: { name: 'Prueba', distanceKm: 8 },
    },
  });
  const withResponse = body => loadApp({
    fetch: async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }),
  });
  assert.equal((await withResponse(at(30)).fetchNearestSMNObservation(-34.6, -58.4))?.temp, 25);
  assert.equal(await withResponse(at(120)).fetchNearestSMNObservation(-34.6, -58.4), null);
  const far = at(30); far.observation.station.distanceKm = 70;
  assert.equal(await withResponse(far).fetchNearestSMNObservation(-34.6, -58.4), null);
});

// ── Flujo de carga (velocidad) ──────────────────────────────────────────────
// Usan temporizadores reales: los tiempos son cortos pero las pruebas tardan unos segundos.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Pronóstico Open-Meteo alrededor del momento real de la prueba (72 h desde la medianoche local).
function liveOpenMeteo(key) {
  const localMidnight = Math.floor((Date.now() + OFFSET * 1000) / 86400000) * 86400000;
  const time = Array.from({ length: 72 }, (_, h) => new Date(localMidnight + h * 3600000).toISOString().slice(0, 16));
  const series = value => time.map(() => value);
  return {
    timezone: TZ, utc_offset_seconds: OFFSET,
    hourly: {
      time, temperature_2m: series(22), relative_humidity_2m: series(60), apparent_temperature: series(22),
      precipitation: series(0), weather_code: series(1), wind_speed_10m: series(10), wind_gusts_10m: series(20),
    },
    daily: {
      time: [0, 1, 2].map(d => new Date(localMidnight + d * 86400000).toISOString().slice(0, 10)),
      temperature_2m_max: [28, 28, 28], temperature_2m_min: [18, 18, 18],
      precipitation_sum: [0, 0, 0], weather_code: [1, 1, 1],
    },
  };
}
function liveSmn() {
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  return {
    ok: true, cycle: 'test',
    data: Array.from({ length: 30 }, (_, lead) => ({
      validTime: new Date(hour + lead * 3600000).toISOString(), lead,
      temperature: 22, humidity: 60, precipitation: 0, windSpeed: 3,
    })),
  };
}
const jsonResponse = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

// Red simulada: Open-Meteo responde en 20 ms; SMN, observación y geocodificación con demoras configurables.
function network({ smnMs = 30, observationMs = 30, locationMs = 30 } = {}) {
  return async url => {
    const href = String(url);
    if (href.includes('open-meteo.com')) { await sleep(20); return jsonResponse(liveOpenMeteo()); }
    if (href.includes('/forecast')) { await sleep(smnMs); return jsonResponse(liveSmn()); }
    if (href.includes('/observation')) { await sleep(observationMs); return new Response('{}', { status: 500 }); }
    if (href.includes('bigdatacloud')) {
      await sleep(locationMs);
      return jsonResponse({ locality: 'Ciudad de prueba', principalSubdivision: 'Córdoba', principalSubdivisionCode: 'AR-X' });
    }
    throw new Error('URL no simulada: ' + href);
  };
}
function gps({ delayMs = 0, calls = [] } = {}) {
  return {
    getCurrentPosition(resolve, _reject, options) {
      calls.push(options);
      setTimeout(() => resolve({ coords: { latitude: -31.42, longitude: -64.18, accuracy: 50 } }), delayMs);
    },
  };
}
function memoryCaches(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    open: async () => ({
      match: async key => store.get(String(key))?.clone(),
      put: async (key, response) => { store.set(String(key), response.clone()); },
    }),
  };
}

test('carga: muestra Open-Meteo sin esperar a SMN lento y publica "ready" una sola vez', async () => {
  const app = loadApp({ online: true, geolocation: gps(), fetch: network({ smnMs: 3500 }), caches: memoryCaches() });
  await sleep(2900); // vencida la espera de gracia (2,5 s), SMN sigue pendiente
  assert.equal(app.text('status'), '3 MODELOS OK');
  assert.match(app.text('message'), /Esperando SMN WRF/);
  assert.ok(!app.events.includes('ready'), 'sin "ready" mientras falta SMN (cada "ready" genera un parte de Gemini)');
  await sleep(1000);
  assert.equal(app.text('status'), '4 MODELOS OK');
  assert.equal(app.events.filter(state => state === 'ready').length, 1);
});

test('carga: si todas las fuentes responden rápido no espera la gracia', async () => {
  const app = loadApp({ online: true, geolocation: gps(), fetch: network(), caches: memoryCaches() });
  await sleep(400);
  assert.equal(app.text('status'), '4 MODELOS OK');
  assert.deepEqual(app.events.filter(state => state !== 'loading'), ['ready']);
});

test('carga: muestra el pronóstico guardado mientras obtiene ubicación y modelos', async () => {
  const saved = {
    models: [{ key: 'ecmwf', data: liveOpenMeteo() }, { key: 'gfs', data: liveOpenMeteo() }],
    position: { coords: { latitude: -31.42, longitude: -64.18, accuracy: 50 } },
    location: 'Ciudad guardada', observation: null, loadedAt: Date.now() - 3600000, manual: false,
  };
  const caches = memoryCaches({ 'https://example.test/clima-app/__saved-weather': jsonResponse(saved) });
  const app = loadApp({ online: true, geolocation: gps({ delayMs: 600 }), fetch: network(), caches });
  await sleep(150); // el GPS todavía no respondió
  assert.equal(app.text('status'), 'GUARDADO');
  assert.match(app.text('message'), /último pronóstico guardado mientras se actualiza/);
  assert.ok(!app.events.includes('saved'), 'la vista previa no publica "saved"');
  await sleep(900);
  assert.equal(app.text('status'), '4 MODELOS OK');
  assert.deepEqual(app.events.filter(state => state !== 'loading'), ['ready']);
});

test('GPS: acepta una posición reciente (hasta 10 minutos) en el primer intento', async () => {
  const calls = [];
  loadApp({ online: true, geolocation: gps({ calls }), fetch: network(), caches: memoryCaches() });
  await sleep(50);
  assert.equal(calls[0]?.maximumAge, 600000);
  assert.equal(calls[0]?.enableHighAccuracy, false);
});
