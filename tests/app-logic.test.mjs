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
      if (prop === 'children') return [];
      if (!cache.has(prop)) cache.set(prop, stubElement());
      return cache.get(prop);
    },
    set(_, prop, value) { cache.set(prop, value); return true; },
    apply() { return stubElement(); },
  });
}

function loadApp({ fetch } = {}) {
  const context = {
    console, URL, URLSearchParams, AbortSignal, AbortController, Intl,
    setTimeout, clearTimeout, Response, atob,
    fetch: fetch ?? (() => Promise.reject(new Error('sin red en pruebas'))),
    document: {
      getElementById: () => stubElement(),
      createElement: () => stubElement(),
      baseURI: 'https://example.test/clima-app/',
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    navigator: { onLine: false, userAgent: 'node-test', platform: 'node' },
    window: { addEventListener() {}, dispatchEvent() {} },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  };
  vm.createContext(context);
  vm.runInContext(APP_SOURCE, context, { filename: 'app.js' });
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
