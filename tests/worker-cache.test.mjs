// Pruebas de caché del Worker (/forecast y /observation) con R2 y red simulados.
// Ejecutar desde la raíz del repositorio: node --test tests/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Cache API que no guarda nada (posible comportamiento en *.workers.dev): debe alcanzar la memoria.
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
// Red externa caída: TIEPRE y W2B fallan.
let externalFetches = 0;
globalThis.fetch = async () => { externalFetches++; return new Response('no disponible', { status: 503 }); };

const { default: worker } = await import('../worker/src/index.js');
const { clearMemoryCache, cacheGet, cachePut } = await import('../worker/src/edge-cache.js');

beforeEach(() => clearMemoryCache());

const NX = 2500, NY = 2500, GRID = NX * NY, POINT_BYTES = 10;

// Bucket R2 simulado. La temperatura de cada lead vale leadIndex (°C) + offset del binario.
function bucket({ etag = 'e1', binUploaded = 1000, metaUploaded = 2000, tempOffset = 0 } = {}) {
  const state = { etag, tempOffset, binReads: 0, failedReads: 0, heads: 0, onHead: null };
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  const metadata = {
    runId: '2026122512', initTime: new Date(hour - 6 * 3600000).toISOString(), resolutionKm: 4,
    leads: Array.from({ length: 73 }, (_, i) => i), nx: NX, ny: NY, gridSize: GRID,
    x0: -5e6, y0: -5e6, dx: 4000, dy: 4000,
    projection: { latitudeOfOrigin: -35, centralMeridian: -65, standardParallel: [-35, -35], earthRadius: 6370000 },
    variables: Object.fromEntries(['temperature', 'humidity', 'precipitation', 'windSpeed', 'windDirection'].map(v => [v, { scale: 10 }])),
  };
  state.bucket = {
    async head() {
      state.heads++;
      const result = { etag: state.etag, uploaded: new Date(binUploaded) };
      state.onHead?.();
      return result;
    },
    async get(key, options) {
      if (key === 'smn/metadata.json') return { uploaded: new Date(metaUploaded), json: async () => metadata };
      state.binReads++;
      if (options?.onlyIf?.etagMatches !== state.etag) { state.failedReads++; return { etag: state.etag }; }
      const leadIndex = Math.floor(options.range.offset / (GRID * POINT_BYTES));
      const buffer = new ArrayBuffer(POINT_BYTES);
      new DataView(buffer).setInt16(0, (leadIndex + state.tempOffset) * 10, true);
      return { etag: state.etag, body: {}, arrayBuffer: async () => buffer };
    },
  };
  return state;
}

const request = (path, lat = -34.6037, lon = -58.3816) =>
  new Request(`https://worker.test${path}?lat=${lat}&lon=${lon}&hours=72`, { headers: { Origin: 'https://roxkleis.github.io' } });

test('/forecast: la segunda consulta del mismo punto no lee R2 (memoria del isolate)', async () => {
  const r2 = bucket();
  const env = { SMN_DATA: r2.bucket };
  const first = await worker.fetch(request('/forecast'), env);
  const firstBody = await first.json();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Clima-Cache'), 'MISS');
  const readsAfterFirst = r2.binReads;
  assert.ok(readsAfterFirst >= 60, `primera consulta: una lectura por lead (${readsAfterFirst})`);

  const second = await worker.fetch(request('/forecast', -34.6040, -58.3820), env); // mismo punto de grilla
  const secondBody = await second.json();
  assert.equal(second.headers.get('X-Clima-Cache'), 'HIT-memory');
  assert.equal(r2.binReads, readsAfterFirst, 'sin lecturas nuevas a forecast.bin');
  assert.deepEqual(secondBody.data, firstBody.data);
  assert.equal(secondBody.location.lat, -34.604, 'la ubicación devuelta es la del pedido, no la cacheada');
  assert.equal(r2.heads, 1, 'metadatos memorizados entre consultas');
});

test('/forecast: no cachea mientras forecast.bin es más nuevo que metadata.json', async () => {
  const r2 = bucket({ binUploaded: 3000, metaUploaded: 2000 });
  const env = { SMN_DATA: r2.bucket };
  const first = await worker.fetch(request('/forecast'), env);
  assert.equal(first.headers.get('X-Clima-Cache'), 'BYPASS');
  const reads = r2.binReads;
  const second = await worker.fetch(request('/forecast'), env);
  assert.equal(second.headers.get('X-Clima-Cache'), 'BYPASS');
  assert.equal(r2.binReads, reads * 2, 'vuelve a leer: no guarda una posible mezcla de corridas');
});

test('/forecast: si forecast.bin cambia durante la consulta, reintenta con la versión nueva', async () => {
  const r2 = bucket({ etag: 'viejo' });
  // Justo después de leer los metadatos se publica un binario nuevo.
  r2.onHead = () => { r2.etag = 'nuevo'; r2.tempOffset = 100; r2.onHead = null; };
  const response = await worker.fetch(request('/forecast'), { SMN_DATA: r2.bucket });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(r2.failedReads > 0, 'detectó el cambio por etag');
  assert.equal(r2.heads, 2, 'releyó metadatos una vez');
  assert.ok(body.data.every(point => point.temperature >= 100), 'todos los puntos vienen del binario nuevo');
});

test('/forecast: sin metadatos responde 503 como antes', async () => {
  const env = { SMN_DATA: { head: async () => null, get: async () => null } };
  const response = await worker.fetch(request('/forecast'), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'SMN data not available yet' });
});

test('/observation: sin datos responde 200 con observation null y lo cachea por zona', async () => {
  const env = { SMN_DATA: bucket().bucket };
  const before = externalFetches;
  const first = await worker.fetch(request('/observation'), env);
  const body = await first.json();
  assert.equal(first.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.observation, null);
  assert.match(body.reason, /No hay observaciones SMN recientes/);
  assert.equal(first.headers.get('X-Clima-Cache'), 'MISS');
  const fetchesFirst = externalFetches - before;
  assert.ok(fetchesFirst >= 1, 'consultó al SMN');

  const second = await worker.fetch(request('/observation', -34.6050, -58.3830), env); // misma celda de ~5 km
  assert.equal(second.headers.get('X-Clima-Cache'), 'HIT-memory');
  assert.equal(externalFetches - before, fetchesFirst, 'no volvió a consultar al SMN');
});

test('edge-cache: una entrada vencida no se devuelve', async () => {
  await cachePut('https://clima-consenso-smn.cache/test/vencida', { a: 1 }, -1);
  assert.equal(await cacheGet('https://clima-consenso-smn.cache/test/vencida'), null);
  await cachePut('https://clima-consenso-smn.cache/test/vigente', { a: 2 }, 60);
  assert.deepEqual((await cacheGet('https://clima-consenso-smn.cache/test/vigente'))?.value, { a: 2 });
});
