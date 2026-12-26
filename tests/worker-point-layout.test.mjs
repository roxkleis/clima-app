// Pruebas del binario SMN WRF ordenado por punto (smn/runs/{runId}/forecast-point.bin) en el Worker.
// Ejecutar desde la raíz del repositorio: node --test tests/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async () => new Response('no disponible', { status: 503 });

const { default: worker } = await import('../worker/src/index.js');
const { clearMemoryCache } = await import('../worker/src/edge-cache.js');

beforeEach(() => clearMemoryCache());

const NX = 2500, NY = 2500, GRID = NX * NY, VARS = 5, POINT_BYTES = VARS * 2, LEADS = 73, MISSING = -32768;

// Valor determinístico de cada (lead, punto, variable), con algunos faltantes.
function value(lead, point, variable, runShift) {
  if (lead === 10 && variable === 2) return MISSING;
  return ((lead * 7 + (point % 997) + variable * 13 + runShift) % 600) - 100;
}

// Bucket R2 simulado que sirve los dos ordenamientos a partir de la misma función de valores.
function bucket({ withPointBinary = true, runId = '2026122512', runShift = 0 } = {}) {
  const hour = Math.floor(Date.now() / 3600000) * 3600000;
  const state = { leadReads: 0, pointReads: 0, deleted: new Set(), metadataReads: 0 };
  state.metadata = {
    runId, initTime: new Date(hour - 6 * 3600000).toISOString(), resolutionKm: 4,
    leads: Array.from({ length: LEADS }, (_, i) => i), nx: NX, ny: NY, gridSize: GRID,
    x0: -5e6, y0: -5e6, dx: 4000, dy: 4000,
    projection: { latitudeOfOrigin: -35, centralMeridian: -65, standardParallel: [-35, -35], earthRadius: 6370000 },
    variables: Object.fromEntries(['temperature', 'humidity', 'precipitation', 'windSpeed', 'windDirection'].map(v => [v, { scale: 10 }])),
    ...(withPointBinary ? { pointBinary: { key: `smn/runs/${runId}/forecast-point.bin`, bytes: GRID * LEADS * POINT_BYTES } } : {}),
  };
  state.runShift = runShift;
  const fill = (offset, length, locate) => {
    const buffer = new ArrayBuffer(length);
    const view = new DataView(buffer);
    for (let b = 0; b < length; b += 2) {
      const { lead, point, variable } = locate(offset + b);
      view.setInt16(b, value(lead, point, variable, state.runShift), true);
    }
    return { body: {}, arrayBuffer: async () => buffer };
  };
  state.bucket = {
    async head() { return { etag: 'lead-etag', uploaded: new Date(1000) }; },
    async get(key, options) {
      if (key === 'smn/metadata.json') {
        state.metadataReads++;
        const snapshot = structuredClone(state.metadata);
        return { uploaded: new Date(2000), json: async () => snapshot };
      }
      const { offset, length } = options.range;
      if (key === 'smn/forecast.bin') {
        state.leadReads++;
        return fill(offset, length, (byte) => ({
          lead: Math.floor(byte / (GRID * POINT_BYTES)),
          point: Math.floor((byte % (GRID * POINT_BYTES)) / POINT_BYTES),
          variable: (byte % POINT_BYTES) / 2,
        }));
      }
      if (key.startsWith('smn/runs/') && !state.deleted.has(key)) {
        state.pointReads++;
        return fill(offset, length, (byte) => ({
          point: Math.floor(byte / (LEADS * POINT_BYTES)),
          lead: Math.floor((byte % (LEADS * POINT_BYTES)) / POINT_BYTES),
          variable: (byte % POINT_BYTES) / 2,
        }));
      }
      return null;
    },
  };
  return state;
}

const request = (lat = -34.6037, lon = -58.3816, hours = 72) =>
  new Request(`https://worker.test/forecast?lat=${lat}&lon=${lon}&hours=${hours}`, { headers: { Origin: 'https://roxkleis.github.io' } });

test('/forecast por punto: misma respuesta que el binario por lead, con una sola lectura', async () => {
  const lead = bucket({ withPointBinary: false });
  const point = bucket({ withPointBinary: true });
  const fromLead = await worker.fetch(request(), { SMN_DATA: lead.bucket });
  clearMemoryCache();
  const fromPoint = await worker.fetch(request(), { SMN_DATA: point.bucket });
  assert.equal(fromLead.status, 200);
  assert.equal(fromPoint.status, 200);
  const leadText = await fromLead.text();
  const pointText = await fromPoint.text();
  assert.equal(pointText, leadText, 'cuerpo idéntico byte a byte');
  const body = JSON.parse(pointText);
  // El lead actual es 6 o 7 según el minuto en que corre la prueba (se redondea la hora).
  assert.equal(body.data[0].lead, body.currentLead);
  assert.equal(body.data.length, LEADS - body.currentLead, 'desde el lead actual hasta el 72');
  assert.ok(body.data.some(d => d.precipitation === null), 'conserva los faltantes como null');
  assert.equal(lead.leadReads, body.data.length, 'una lectura por lead en el binario anterior');
  assert.equal(point.pointReads, 1, 'una sola lectura en el binario por punto');
  assert.equal(point.leadReads, 0, 'no toca forecast.bin');
  assert.equal(fromPoint.headers.get('X-Clima-Cache'), 'MISS');
});

test('/forecast por punto: distintos puntos y cantidades de horas', async () => {
  // Buenos Aires 6 h, Ushuaia 72 h y Jujuy 0 h: offsets y longitudes de rango distintos.
  for (const [lat, lon, hours] of [[-34.6037, -58.3816, 6], [-54.8, -68.3, 72], [-22.0, -65.0, 0]]) {
    const lead = bucket({ withPointBinary: false });
    const point = bucket({ withPointBinary: true });
    const a = await (await worker.fetch(request(lat, lon, hours), { SMN_DATA: lead.bucket })).text();
    clearMemoryCache();
    const b = await (await worker.fetch(request(lat, lon, hours), { SMN_DATA: point.bucket })).text();
    clearMemoryCache();
    assert.equal(b, a, `mismo resultado en ${lat},${lon} (${hours} h)`);
    assert.equal(point.pointReads, 1);
  }
});

test('/forecast por punto: si la corrida referenciada ya no existe, relee metadatos y usa la nueva', async () => {
  const r2 = bucket({ runId: '2026122506', runShift: 0 });
  const env = { SMN_DATA: r2.bucket };
  // Memoriza metadatos de la corrida 06.
  await worker.fetch(request(-31.42, -64.19), env);
  clearMemoryCache();
  // Se publica la corrida 12 y la limpieza borra la 06 antes de que venza la memoria de metadatos.
  r2.deleted.add('smn/runs/2026122506/forecast-point.bin');
  r2.metadata.runId = '2026122512';
  r2.metadata.pointBinary.key = 'smn/runs/2026122512/forecast-point.bin';
  r2.runShift = 50;
  const metadataReadsBefore = r2.metadataReads;
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.cycle, '2026122512');
  assert.equal(r2.metadataReads, metadataReadsBefore + 1, 'releyó metadatos una vez');
});

test('/forecast por punto: se cachea y la segunda consulta no lee R2', async () => {
  const r2 = bucket();
  const env = { SMN_DATA: r2.bucket };
  const first = await worker.fetch(request(), env);
  const second = await worker.fetch(request(), env);
  assert.equal(first.headers.get('X-Clima-Cache'), 'MISS');
  assert.equal(second.headers.get('X-Clima-Cache'), 'HIT-memory');
  assert.equal(r2.pointReads, 1);
  assert.equal(await second.text(), await first.text());
});
