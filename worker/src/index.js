import { runNotificationEngine, ensureNotifyMaxTempColumn } from "./alerts.js";
import { pushEndpoint, sendPush } from "./push.js";
import { handleGeminiRequest } from "./gemini-http.js";
import { readAlertsAtLocation } from "./smn-alerts.js";
import { cacheGet, cachePut } from "./edge-cache.js";

const HEADER_BYTES_PER_VALUE = 2;
const VARIABLES = ["temperature", "humidity", "precipitation", "windSpeed", "windDirection"];
const BYTES_PER_POINT = VARIABLES.length * HEADER_BYTES_PER_VALUE;
const MISSING = -32768;

function degToRad(v) {
  return (v * Math.PI) / 180;
}

function lccProject(lat, lon, p) {
  // Spherical Lambert Conformal Conic.
  const phi = degToRad(lat);
  const lambda = degToRad(lon);
  const phi0 = degToRad(p.latitudeOfOrigin);
  const lambda0 = degToRad(p.centralMeridian);
  const phi1 = degToRad(p.standardParallel[0]);
  const phi2 = degToRad(p.standardParallel[1]);
  const R = Number(p.earthRadius || 6370000);

  let n;
  if (Math.abs(phi1 - phi2) < 1e-12) {
    n = Math.sin(phi1);
  } else {
    n =
      Math.log(Math.cos(phi1) / Math.cos(phi2)) /
      Math.log(
        Math.tan(Math.PI / 4 + phi2 / 2) /
        Math.tan(Math.PI / 4 + phi1 / 2)
      );
  }

  const F =
    (Math.cos(phi1) * Math.pow(Math.tan(Math.PI / 4 + phi1 / 2), n)) / n;

  function rho(phiValue) {
    return (R * F) / Math.pow(Math.tan(Math.PI / 4 + phiValue / 2), n);
  }

  const rho0 = rho(phi0);
  const r = rho(phi);
  const theta = n * (lambda - lambda0);

  return {
    x: r * Math.sin(theta) + Number(p.falseEasting ?? p.false_easting ?? 0),
    y: rho0 - r * Math.cos(theta) + Number(p.falseNorthing ?? p.false_northing ?? 0),
  };
}

function nearestIndex(value, origin, step, count) {
  const idx = Math.round((value - origin) / step);
  return Number.isInteger(idx) && idx >= 0 && idx < count ? idx : null;
}

// forecast.bin cambió entre la lectura de metadatos y la del punto (nueva corrida publicada).
class BinaryChangedError extends Error {}

function decodeRecord(buffer, byteOffset, scales) {
  const view = new DataView(buffer, byteOffset, BYTES_PER_POINT);
  const value = (i) => {
    const raw = view.getInt16(i * HEADER_BYTES_PER_VALUE, true);
    return raw === MISSING ? null : raw / scales[i];
  };
  return {
    temperature: value(0),
    humidity: value(1),
    precipitation: value(2),
    windSpeed: value(3),
    windDirection: value(4),
  };
}

// Orden por punto (smn/runs/{runId}/forecast-point.bin): la serie de un punto es contigua y se
// lee con una sola petición. La clave es única por corrida y metadata.json se sube después del
// binario, así que no hace falta comparar etags.
async function readPointSeries(env, dataset, firstLeadIndex, leadCount, gridIndex) {
  const { metadata } = dataset;
  const totalLeads = metadata.leads.length;
  const object = await env.SMN_DATA.get(metadata.pointBinary.key, {
    range: {
      offset: (gridIndex * totalLeads + firstLeadIndex) * BYTES_PER_POINT,
      length: leadCount * BYTES_PER_POINT,
    },
  });
  // Corrida borrada por la limpieza o metadatos desactualizados: se reintenta con metadatos frescos.
  if (!object || typeof object.arrayBuffer !== "function") {
    throw new BinaryChangedError("forecast-point.bin no disponible");
  }
  const buffer = await object.arrayBuffer();
  if (buffer.byteLength < leadCount * BYTES_PER_POINT) {
    throw new Error("Incomplete forecast record");
  }
  const scales = VARIABLES.map((name) => Number(metadata.variables[name].scale));
  return Array.from({ length: leadCount }, (_, i) => decodeRecord(buffer, i * BYTES_PER_POINT, scales));
}

async function readPoint(env, dataset, leadIndex, gridIndex) {
  const { metadata } = dataset;
  const gridSize = Number(metadata.gridSize);
  const recordSize = gridSize * BYTES_PER_POINT;
  const offset = leadIndex * recordSize + gridIndex * BYTES_PER_POINT;

  // onlyIf garantiza que el punto se lee del mismo binario que describen los metadatos.
  // Si no coincide, R2 devuelve el objeto sin cuerpo.
  const object = await env.SMN_DATA.get("smn/forecast.bin", {
    range: {
      offset,
      length: BYTES_PER_POINT,
    },
    onlyIf: { etagMatches: dataset.binEtag },
  });

  if (!object) {
    throw new Error("forecast.bin not found");
  }
  if (typeof object.arrayBuffer !== "function") {
    throw new BinaryChangedError("forecast.bin cambió durante la consulta");
  }

  const buffer = await object.arrayBuffer();
  if (buffer.byteLength < BYTES_PER_POINT) {
    throw new Error("Incomplete forecast record");
  }

  const scales = VARIABLES.map((name) => Number(metadata.variables[name].scale));
  return decodeRecord(buffer, 0, scales);
}

// Metadatos del WRF y versión (etag) de forecast.bin, memorizados por bucket durante
// DATASET_MEMO_MS para no leerlos de R2 en cada consulta.
const DATASET_MEMO_MS = 60000;
const datasetMemo = new WeakMap();

async function getDataset(env, refresh = false) {
  const memo = datasetMemo.get(env.SMN_DATA);
  if (!refresh && memo && Date.now() - memo.fetchedAt < DATASET_MEMO_MS) return memo;
  const [metaObject, binHead] = await Promise.all([
    env.SMN_DATA.get("smn/metadata.json"),
    env.SMN_DATA.head("smn/forecast.bin"),
  ]);
  const metadata = metaObject ? await metaObject.json() : null;
  const pointKey = metadata?.pointBinary?.key;
  if (!metadata || (!pointKey && !binHead)) {
    datasetMemo.delete(env.SMN_DATA);
    return null;
  }
  const dataset = pointKey
    ? {
        // Binario por punto, inmutable por corrida: siempre consistente con los metadatos.
        metadata,
        layout: "point",
        version: pointKey,
        consistent: true,
        fetchedAt: Date.now(),
      }
    : {
        metadata,
        layout: "lead",
        binEtag: binHead.etag,
        version: binHead.etag,
        // El preprocesador sube forecast.bin antes que metadata.json. Si el binario es más nuevo
        // que los metadatos, la publicación está en curso: se responde, pero no se cachea.
        consistent: binHead.uploaded.getTime() <= metaObject.uploaded.getTime(),
        fetchedAt: Date.now(),
      };
  datasetMemo.set(env.SMN_DATA, dataset);
  return dataset;
}

// Respuestas de /forecast cacheadas por corrida, versión del binario, punto de grilla y horas.
const FORECAST_CACHE_TTL_SECONDS = 3600;

async function smnForecast(env, lat, lon, requestedHours, retry = true) {
  const hours = Math.max(0, Math.min(72, Math.floor(requestedHours)));
  const dataset = await getDataset(env, !retry);
  if (!dataset) return { status: 503, body: { error: "SMN data not available yet" } };
  const { metadata } = dataset;

  const projected = lccProject(lat, lon, metadata.projection);
  const xIndex = nearestIndex(projected.x, metadata.x0, metadata.dx, metadata.nx);
  const yIndex = nearestIndex(projected.y, metadata.y0, metadata.dy, metadata.ny);
  if (xIndex === null || yIndex === null) {
    return { status: 404, body: { error: "Location outside SMN forecast grid" } };
  }
  const gridIndex = yIndex * metadata.nx + xIndex;

  const now = Date.now();
  const init = Date.parse(metadata.initTime);
  let targetLead = Math.round((now - init) / 3600000);
  if (!Number.isFinite(targetLead)) targetLead = 0;

  const available = metadata.leads.map(Number);
  const selectedLeads = available
    .filter((lead) => lead >= targetLead)
    .slice(0, hours + 1);

  // If the current run is still catching up, return the closest available lead(s).
  if (selectedLeads.length === 0 && available.length) {
    selectedLeads.push(available[available.length - 1]);
  }

  const cacheKey = "https://clima-consenso-smn.cache/forecast/v1/" + [
    metadata.runId, encodeURIComponent(dataset.version), gridIndex,
    `${selectedLeads[0]}-${selectedLeads.length}`,
  ].join("/");
  const cached = dataset.consistent ? await cacheGet(cacheKey) : null;

  let data;
  let cache;
  if (cached) {
    data = cached.value;
    cache = "HIT-" + cached.layer;
  } else {
    const leadIndexes = selectedLeads.map((lead) => available.indexOf(lead));
    const entry = (lead, point) => ({
      validTime: new Date(init + lead * 3600000).toISOString(),
      lead,
      ...point,
    });
    try {
      if (dataset.layout === "point") {
        // Un solo rango desde el primer al último lead pedido.
        const first = Math.min(...leadIndexes);
        const series = await readPointSeries(env, dataset, first, Math.max(...leadIndexes) - first + 1, gridIndex);
        data = selectedLeads.map((lead, i) => entry(lead, series[leadIndexes[i] - first]));
      } else {
        data = await Promise.all(
          selectedLeads.map(async (lead, i) => entry(lead, await readPoint(env, dataset, leadIndexes[i], gridIndex)))
        );
      }
    } catch (error) {
      // Nueva corrida publicada a mitad de la consulta: se reintenta una vez con metadatos frescos.
      if (error instanceof BinaryChangedError && retry) return smnForecast(env, lat, lon, requestedHours, false);
      throw error;
    }
    cache = dataset.consistent ? "MISS" : "BYPASS";
    if (dataset.consistent) await cachePut(cacheKey, data, FORECAST_CACHE_TTL_SECONDS);
  }

  return {
    status: 200,
    cache,
    body: {
      ok: true,
      model: "SMN-WRF",
      resolutionKm: metadata.resolutionKm,
      cycle: metadata.runId,
      location: { lat, lon, xIndex, yIndex },
      currentLead: targetLead,
      data,
    },
  };
}

// Observación SMN cacheada por celda de ~5 km: 10 min si hay dato, 5 min si no lo hay, para no
// consultar en cadena TIEPRE y W2B en cada apertura. Distancia y antigüedad se recalculan por pedido.
const OBSERVATION_CELL_DEG = 0.05;
const OBSERVATION_TTL_SECONDS = 600;
const OBSERVATION_EMPTY_TTL_SECONDS = 300;

async function cachedObservation(lat, lon) {
  const cell = `${Math.round(lat / OBSERVATION_CELL_DEG)}:${Math.round(lon / OBSERVATION_CELL_DEG)}`;
  const cacheKey = "https://clima-consenso-smn.cache/observation/v1/" + cell;
  const cached = await cacheGet(cacheKey);
  let entry = cached?.value;
  const cache = cached ? "HIT-" + cached.layer : "MISS";
  if (!entry) {
    try {
      entry = { observation: await getNearestSMNObservation(lat, lon) };
      await cachePut(cacheKey, entry, OBSERVATION_TTL_SECONDS);
    } catch (error) {
      entry = { observation: null, reason: error instanceof Error ? error.message : String(error) };
      await cachePut(cacheKey, entry, OBSERVATION_EMPTY_TTL_SECONDS);
    }
  }
  const source = entry.observation;
  if (!source) return { cache, observation: null, reason: entry.reason };
  const observedAt = Date.parse(source.time);
  const station = source.station || {};
  const hasStationPoint = Number.isFinite(station.lat) && Number.isFinite(station.lon);
  return {
    cache,
    observation: {
      ...source,
      station: hasStationPoint ? { ...station, distanceKm: haversineKm(lat, lon, station.lat, station.lon) } : station,
      ageMinutes: Number.isFinite(observedAt) ? Math.max(0, (Date.now() - observedAt) / 60000) : source.ageMinutes,
    },
  };
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const isAllowed = origin === "https://roxkleis.github.io" ||
                    (origin && (origin.startsWith("http://localhost:") || origin.startsWith("http://127.0.0.1:")));
  const allowed = isAllowed ? origin : "https://roxkleis.github.io";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Cache-Control": "no-store",
  };
}




const SMN_TIEPRE_API = "https://ssl.smn.gob.ar/dpd/zipopendata.php?dato=tiepre";
const SMN_OBS_API = "https://w2b.smn.gov.ar/oapi";
const SMN_OBS_COLLECTIONS = [
  "urn:wmo:md:ar-smn:slt0ci",
  "urn:wmo:md:ar-smn:autosmn",
];
const SMN_STATIONS_COLLECTION = "stations";
const TIEPRE_CACHE_KEY = "https://clima-internal/tiepre/current.zip";
const TIEPRE_MAX_AGE_MINUTES = 180;

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const p1 = lat1 * Math.PI / 180;
  const p2 = lat2 * Math.PI / 180;
  const dp = (lat2 - lat1) * Math.PI / 180;
  const dl = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dp / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function smnJson(url) {
  const r = await fetch(url, {
    headers: {
      "Accept": "application/geo+json, application/json",
      "User-Agent": "Clima-by-richardspulgar/1.0",
    },
  });
  if (!r.ok) throw new Error("SMN API HTTP " + r.status);
  return await r.json();
}

function normalizeStationName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function parseTiepreDate(dateText, timeText) {
  const rawDate = String(dateText || "").trim();
  const rawTime = String(timeText || "").trim();
  const parts = rawDate.split(/[-/]/);
  if (parts.length !== 3) return null;

  const day = Number(parts[0]);
  const year = Number(parts[2]);
  const monthRaw = String(parts[1]).trim().toUpperCase();
  const months = {
    ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6,
    JULIO: 7, AGOSTO: 8, SEPTIEMBRE: 9, OCTUBRE: 10, NOVIEMBRE: 11, DICIEMBRE: 12,
    JANUARY: 1, FEBRUARY: 2, MARCH: 3, APRIL: 4, MAY: 5, JUNE: 6,
    JULY: 7, AUGUST: 8, SEPTEMBER: 9, OCTOBER: 10, NOVEMBER: 11, DECEMBER: 12,
    ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8,
    SEP: 9, OCT: 10, NOV: 11, DIC: 12,
  };
  const month = Number.isFinite(Number(monthRaw)) ? Number(monthRaw) : months[monthRaw];
  if (!Number.isFinite(day) || !Number.isFinite(year) || !month) return null;

  const hm = rawTime.split(":");
  const hour = Number(hm[0]);
  const minute = Number(hm[1] || 0);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

  const iso = String(year).padStart(4,"0") + "-" +
    String(month).padStart(2,"0") + "-" +
    String(day).padStart(2,"0") + "T" +
    String(hour).padStart(2,"0") + ":" +
    String(minute).padStart(2,"0") + ":00-03:00";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? { iso, ms } : null;
}

async function inflateZipEntry(buffer) {
  const view = new DataView(buffer);
  let localOffset = 0;
  let compression = view.getUint16(8, true);
  let compressedSize = view.getUint32(18, true);
  let fileNameLength = view.getUint16(26, true);
  let extraLength = view.getUint16(28, true);

  // Algunos ZIP usan data descriptors y dejan los tamaños en cero
  // dentro del encabezado local. En ese caso recuperamos los tamaños
  // desde el central directory.
  if (view.getUint32(0, true) !== 0x04034b50 || !compressedSize) {
    let eocd = -1;
    const min = Math.max(0, buffer.byteLength - 65557);
    for (let i = buffer.byteLength - 22; i >= min; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("TIEPRE: ZIP central directory no encontrado");

    const centralOffset = view.getUint32(eocd + 16, true);
    if (view.getUint32(centralOffset, true) !== 0x02014b50) {
      throw new Error("TIEPRE: entrada central ZIP inválida");
    }

    compression = view.getUint16(centralOffset + 10, true);
    compressedSize = view.getUint32(centralOffset + 20, true);
    localOffset = view.getUint32(centralOffset + 42, true);
    fileNameLength = view.getUint16(centralOffset + 28, true);
    extraLength = view.getUint16(centralOffset + 30, true);
  }

  if (view.getUint32(localOffset, true) !== 0x04034b50) {
    throw new Error("TIEPRE: ZIP local header inválido");
  }

  const localNameLength = view.getUint16(localOffset + 26, true);
  const localExtraLength = view.getUint16(localOffset + 28, true);
  const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
  const dataEnd = dataOffset + compressedSize;
  if (dataEnd > buffer.byteLength) throw new Error("TIEPRE: ZIP truncado");

  const compressed = buffer.slice(dataOffset, dataEnd);
  if (compression === 0) return compressed;
  if (compression !== 8) throw new Error("TIEPRE: método ZIP no soportado (" + compression + ")");

  if (typeof DecompressionStream === "undefined") {
    throw new Error("TIEPRE: DecompressionStream no disponible");
  }

  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return await new Response(stream).arrayBuffer();
}

async function fetchTiepreText() {
  const cache = caches.default;
  const cached = await cache.match(TIEPRE_CACHE_KEY);
  if (cached) return await cached.text();

  const response = await fetch(SMN_TIEPRE_API, {
    headers: {
      "Accept": "application/zip, application/octet-stream, */*",
      "User-Agent": "Mozilla/5.0 (compatible; Clima-by-richardspulgar/1.0)",
    },
    cf: { cacheTtl: 600, cacheEverything: true },
  });

  if (!response.ok) throw new Error("SMN TIEPRE HTTP " + response.status);

  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 4) throw new Error("SMN TIEPRE: respuesta vacía");

  const uncompressed = await inflateZipEntry(bytes);
  const text = new TextDecoder("windows-1252").decode(uncompressed);

  const cacheResponse = new Response(text, {
    headers: {
      "Content-Type": "text/plain; charset=windows-1252",
      "Cache-Control": "public, max-age=600",
    },
  });
  await cache.put(TIEPRE_CACHE_KEY, cacheResponse.clone());
  return text;
}

async function getW2BStationCatalog() {
  const stations = await smnJson(
    SMN_OBS_API + "/collections/" + SMN_STATIONS_COLLECTION + "/items?f=geojson&limit=200"
  );

  return (stations.features || []).map((feature) => {
    const p = feature?.properties || {};
    const c = feature?.geometry?.coordinates;
    if (!Array.isArray(c) || c.length < 2) return null;

    const lat = Number(c[1]);
    const lon = Number(c[0]);
    const name = String(p.name || "").trim();
    const id = String(p.wigos_station_identifier || p.id || feature.id || "").trim();
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    return { id, name, lat, lon, normalized: normalizeStationName(name) };
  }).filter(Boolean);
}

function findStationMetadata(stationName, catalog) {
  const target = normalizeStationName(stationName);
  if (!target) return null;

  let exact = catalog.find(s => s.normalized === target);
  if (exact) return exact;

  exact = catalog.find(s => s.normalized.includes(target) || target.includes(s.normalized));
  if (exact) return exact;

  const targetTokens = new Set(target.split(" ").filter(x => x.length > 2));
  let best = null;
  let bestScore = 0;
  for (const station of catalog) {
    const tokens = station.normalized.split(" ");
    const overlap = tokens.filter(t => targetTokens.has(t)).length;
    const score = overlap / Math.max(1, Math.max(tokens.length, targetTokens.size));
    if (score > bestScore) {
      bestScore = score;
      best = station;
    }
  }
  return bestScore >= 0.5 ? best : null;
}

function parseTiepreRows(text) {
  const rows = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes(";")) continue;

    const parts = line.replace(/\r/g, "").split(";").map(x => x.trim());
    while (parts.length && parts[parts.length - 1] === "") parts.pop();
    if (parts.length < 10) continue;

    const stationName = parts[0];
    const date = parseTiepreDate(parts[1], parts[2]);
    const temperature = Number(String(parts[5]).replace(",", "."));
    const feelsLike = Number(String(parts[6]).replace(",", "."));
    const humidity = Number(String(parts[7]).replace(",", "."));
    const pressure = Number(String(parts[9]).replace(",", "."));
    if (!stationName || !date || !Number.isFinite(temperature)) continue;

    const windRaw = String(parts[8] || "").trim();
    let windDirection = null;
    let windSpeedKmh = null;
    if (/^calma$/i.test(windRaw)) {
      windDirection = "Calma";
      windSpeedKmh = 0;
    } else {
      const windMatch = windRaw.match(/^(.*?)(?:\s+)(\d+(?:[.,]\d+)?)\s*$/);
      if (windMatch) {
        windDirection = windMatch[1].trim() || null;
        windSpeedKmh = Number(windMatch[2].replace(",", "."));
      } else {
        windDirection = windRaw || null;
      }
    }

    rows.push({
      stationName,
      normalized: normalizeStationName(stationName),
      time: date.iso,
      timestamp: date.ms,
      temp: temperature,
      feelsLike: Number.isFinite(feelsLike) ? feelsLike : null,
      humidity: Number.isFinite(humidity) ? humidity : null,
      pressure: Number.isFinite(pressure) ? pressure : null,
      visibility: parts[4] || null,
      windDirection,
      windSpeed: Number.isFinite(windSpeedKmh) ? windSpeedKmh / 3.6 : null,
      presentWeather: parts[3] || null,
    });
  }
  return rows;
}

async function getTiepreObservation(lat, lon) {
  const [text, catalog] = await Promise.all([
    fetchTiepreText(),
    getW2BStationCatalog(),
  ]);

  const rows = parseTiepreRows(text);
  if (!rows.length) throw new Error("SMN TIEPRE: no se pudieron interpretar registros");

  const now = Date.now();
  const recentRows = rows.filter(row => {
    const age = (now - row.timestamp) / 60000;
    return Number.isFinite(age) && age >= -10 && age <= TIEPRE_MAX_AGE_MINUTES;
  });
  if (!recentRows.length) throw new Error("SMN TIEPRE: no hay registros recientes");

  const candidates = [];
  for (const row of recentRows) {
    const station = findStationMetadata(row.stationName, catalog);
    if (!station) continue;
    candidates.push({
      ...row,
      station,
      distanceKm: haversineKm(lat, lon, station.lat, station.lon),
    });
  }

  if (!candidates.length) {
    throw new Error("SMN TIEPRE: no se pudo asociar ninguna estación a coordenadas");
  }

  candidates.sort((a, b) =>
    a.distanceKm - b.distanceKm || b.timestamp - a.timestamp
  );

  const chosen = candidates[0];
  const ageMinutes = Math.max(0, (now - chosen.timestamp) / 60000);

  return {
    station: {
      id: chosen.station.id || chosen.station.name,
      name: chosen.station.name,
      lat: chosen.station.lat,
      lon: chosen.station.lon,
      distanceKm: chosen.distanceKm,
    },
    temp: chosen.temp,
    humidity: chosen.humidity,
    windSpeed: chosen.windSpeed,
    windDirection: chosen.windDirection,
    precipitation: null,
    cloudCover: null,
    presentWeather: chosen.presentWeather,
    pressure: chosen.pressure,
    feelsLike: chosen.feelsLike,
    visibility: chosen.visibility,
    time: chosen.time,
    ageMinutes,
    collection: "SMN-TIEPRE",
  };
}

async function getW2BSMNObservation(lat, lon) {
  const stationCandidates = await getW2BStationCatalog();
  if (!stationCandidates.length) throw new Error("W2B: no hay estaciones SMN con coordenadas");

  // No dependemos del WIGOS ID del catálogo para encontrar la observación.
  // W2B puede publicar el mismo sitio con identificadores distintos entre
  // colecciones SYNOP/AUTO. Buscamos primero observaciones recientes por
  // coordenadas dentro de un radio amplio y elegimos la más cercana.
  const nearestStation = [...stationCandidates].sort(
    (a, b) => haversineKm(lat, lon, a.lat, a.lon) - haversineKm(lat, lon, b.lat, b.lon)
  )[0];

  const delta = 0.12;
  const bbox = [lon - delta, lat - delta, lon + delta, lat + delta].join(",");
  const candidates = [];

  for (const collection of SMN_OBS_COLLECTIONS) {
    try {
      const params = new URLSearchParams({f: "geojson", bbox, limit: "2000"});
      const data = await smnJson(
        SMN_OBS_API + "/collections/" + encodeURIComponent(collection) + "/items?" + params
      );

      for (const feature of data.features || []) {
        const p = feature?.properties || {};
        const reportTime = p.reportTime;
        const temp = Number(p.value);
        const c = feature?.geometry?.coordinates;
        if (p.name !== "air_temperature" || !reportTime || !Number.isFinite(temp) ||
            !Array.isArray(c) || c.length < 2) continue;

        const obsLon = Number(c[0]);
        const obsLat = Number(c[1]);
        if (!Number.isFinite(obsLat) || !Number.isFinite(obsLon)) continue;

        const ageMinutes = (Date.now() - new Date(reportTime).getTime()) / 60000;
        if (!Number.isFinite(ageMinutes) || ageMinutes < -10 || ageMinutes > 180) continue;

        candidates.push({
          collection,
          stationId: String(p.wigos_station_identifier || feature.id || ""),
          stationName: String(p.stationName || p.station_name || p.description || ""),
          temp,
          reportTime,
          ageMinutes,
          lat: obsLat,
          lon: obsLon,
          distanceKm: haversineKm(lat, lon, obsLat, obsLon)
        });
      }
    } catch (error) {
      console.log("smn-observation-query-error", collection, error?.message || String(error));
    }
  }

  if (!candidates.length) {
    throw new Error("W2B: no hay temperatura reciente en el radio de observación");
  }

  candidates.sort((a, b) =>
    a.distanceKm - b.distanceKm ||
    new Date(b.reportTime) - new Date(a.reportTime)
  );
  const chosen = candidates[0];

  const catalogStation = stationCandidates.find(s =>
    s.id === chosen.stationId ||
    haversineKm(chosen.lat, chosen.lon, s.lat, s.lon) < 1
  ) || nearestStation;

  const station = {
    ...(catalogStation || {}),
    name: catalogStation?.name || chosen.stationName || "Estación SMN",
    lat: chosen.lat,
    lon: chosen.lon,
    distanceKm: chosen.distanceKm
  };

  const values = {};
  try {
    const params = new URLSearchParams({f: "geojson", bbox, limit: "2000"});
    const data = await smnJson(
      SMN_OBS_API + "/collections/" + encodeURIComponent(chosen.collection) + "/items?" + params
    );

    for (const feature of data.features || []) {
      const p = feature?.properties || {};
      const featureStationId = String(p.wigos_station_identifier || feature.id || "");
      if (featureStationId !== chosen.stationId || p.reportTime !== chosen.reportTime || !p.name) continue;

      if (p.name === "present_weather" && p.description) {
        values.present_weather = p.description;
      } else if (Number.isFinite(Number(p.value))) {
        values[p.name] = Number(p.value);
      }
    }
  } catch (error) {
    console.log("smn-observation-detail-warning", error?.message || String(error));
  }

  return {
    station,
    temp: chosen.temp,
    humidity: Number.isFinite(values.relative_humidity) ? values.relative_humidity : null,
    windSpeed: Number.isFinite(values.wind_speed) ? values.wind_speed : null,
    windDirection: Number.isFinite(values.wind_direction) ? values.wind_direction : null,
    precipitation: Number.isFinite(values.total_precipitation_or_total_water_equivalent)
      ? values.total_precipitation_or_total_water_equivalent : null,
    cloudCover: Number.isFinite(values.cloud_cover_total) ? values.cloud_cover_total : null,
    presentWeather: typeof values.present_weather === "string" ? values.present_weather : null,
    time: chosen.reportTime,
    ageMinutes: Math.max(0, chosen.ageMinutes),
    collection: chosen.collection
  };
}
async function getNearestSMNObservation(lat, lon) {
  try {
    return await getTiepreObservation(lat, lon);
  } catch (tiepreError) {
    console.log("smn-tiepre-warning", tiepreError?.message || String(tiepreError));
  }

  try {
    return await getW2BSMNObservation(lat, lon);
  } catch (w2bError) {
    console.log("smn-w2b-warning", w2bError?.message || String(w2bError));
  }

  throw new Error("No hay observaciones SMN recientes disponibles");
}

function pushResponse(request, data, status = 200) {
  return Response.json(data, { status, headers: { ...corsHeaders(request), "Cache-Control": "no-store" } });
}

async function pushSettings(request, env, readOnly) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== "https://roxkleis.github.io") {
    return pushResponse(request, { ok: false, error: "Origin not allowed" }, 403);
  }
  let input;
  try {
    input = await request.json();
  } catch {
    return pushResponse(request, { ok: false, error: "Invalid JSON" }, 400);
  }
  const endpoint = String(input?.endpoint ?? "");
  const auth = String(input?.keys?.auth ?? "");
  if (!pushEndpoint(endpoint) || !/^[\w-]{22}$/.test(auth)) {
    return pushResponse(request, { ok: false, error: "Invalid subscription" }, 400);
  }
  if (readOnly) {
    await ensureNotifyMaxTempColumn(env);
    let preferences;
    try {
      preferences = await env.DB.prepare(
        "SELECT alerts_smn, alerts_storm, daily_summary, night_minimum, COALESCE(notify_max_temp, 1) AS notify_max_temp FROM push_subscriptions WHERE endpoint = ? AND auth = ?"
      ).bind(endpoint, auth).first();
    } catch (_) {
      preferences = await env.DB.prepare(
        "SELECT alerts_smn, alerts_storm, daily_summary, night_minimum FROM push_subscriptions WHERE endpoint = ? AND auth = ?"
      ).bind(endpoint, auth).first();
    }
    return pushResponse(request, { ok: true, preferences: preferences ?? null });
  }

  const p256dh = String(input?.keys?.p256dh ?? "");
  const lat = input.lat == null ? null : Number(input.lat);
  const lon = input.lon == null ? null : Number(input.lon);
  const timezone = String(input.timezone || "America/Argentina/Buenos_Aires").slice(0, 64);
  if (!/^[\w-]{87}$/.test(p256dh) || (lat !== null && (!Number.isFinite(lat) || Math.abs(lat) > 90)) ||
      (lon !== null && (!Number.isFinite(lon) || Math.abs(lon) > 180))) {
    return pushResponse(request, { ok: false, error: "Invalid subscription" }, 400);
  }
  const night = typeof input.night_minimum === "boolean" ? Number(input.night_minimum) : null;
  const maxTemp = typeof input.notify_max_temp === "boolean" ? Number(input.notify_max_temp) : 1;
  await ensureNotifyMaxTempColumn(env);
  let result;
  try {
    result = await env.DB.prepare(`INSERT INTO push_subscriptions
      (endpoint,p256dh,auth,lat,lon,alerts_smn,alerts_storm,daily_summary,night_minimum,notify_max_temp,timezone,last_seen_at)
      VALUES (?,?,?,?,?,?,?,?,COALESCE(?,1),COALESCE(?,1),?,CURRENT_TIMESTAMP)
      ON CONFLICT(endpoint) DO UPDATE SET
        p256dh=excluded.p256dh,auth=excluded.auth,
        lat=COALESCE(excluded.lat,push_subscriptions.lat),lon=COALESCE(excluded.lon,push_subscriptions.lon),
        alerts_smn=excluded.alerts_smn,alerts_storm=excluded.alerts_storm,daily_summary=excluded.daily_summary,
        night_minimum=COALESCE(?,push_subscriptions.night_minimum),
        notify_max_temp=COALESCE(?,push_subscriptions.notify_max_temp),
        timezone=excluded.timezone,last_seen_at=CURRENT_TIMESTAMP
      WHERE push_subscriptions.auth=excluded.auth`)
      .bind(endpoint, p256dh, auth, lat, lon, Number(input.alerts_smn !== false), Number(input.alerts_storm !== false),
        Number(input.daily_summary !== false), night, maxTemp, timezone, night, maxTemp).run();
  } catch (_) {
    result = await env.DB.prepare(`INSERT INTO push_subscriptions
      (endpoint,p256dh,auth,lat,lon,alerts_smn,alerts_storm,daily_summary,night_minimum,timezone,last_seen_at)
      VALUES (?,?,?,?,?,?,?,?,COALESCE(?,1),?,CURRENT_TIMESTAMP)
      ON CONFLICT(endpoint) DO UPDATE SET
        p256dh=excluded.p256dh,auth=excluded.auth,
        lat=COALESCE(excluded.lat,push_subscriptions.lat),lon=COALESCE(excluded.lon,push_subscriptions.lon),
        alerts_smn=excluded.alerts_smn,alerts_storm=excluded.alerts_storm,daily_summary=excluded.daily_summary,
        night_minimum=COALESCE(?,push_subscriptions.night_minimum),timezone=excluded.timezone,last_seen_at=CURRENT_TIMESTAMP
      WHERE push_subscriptions.auth=excluded.auth`)
      .bind(endpoint, p256dh, auth, lat, lon, Number(input.alerts_smn !== false), Number(input.alerts_storm !== false),
        Number(input.daily_summary !== false), night, timezone, night).run();
  }
  return result.meta.changes
    ? pushResponse(request, { ok: true })
    : pushResponse(request, { ok: false, error: "Invalid subscription credentials" }, 403);
}

async function pushUnsubscribe(request,env){
  const origin=request.headers.get("Origin");
  if(origin && origin!=="https://roxkleis.github.io"){
    return new Response(JSON.stringify({ok:false,error:"Origin not allowed"}),{status:403,headers:{"Content-Type":"application/json",...corsHeaders(request)}});
  }
  let b;try{b=await request.json();}catch{return new Response(JSON.stringify({ok:false,error:"Invalid JSON"}),{status:400,headers:{"Content-Type":"application/json",...corsHeaders(request)}});}
  const endpoint=String(b?.endpoint||"");
  if(!endpoint)return new Response(JSON.stringify({ok:false,error:"Missing endpoint"}),{status:400,headers:{"Content-Type":"application/json",...corsHeaders(request)}});
  await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(endpoint).run();
  return new Response(JSON.stringify({ok:true}),{headers:{"Content-Type":"application/json",...corsHeaders(request)}});
}

async function pushTest(request, env) {
  if (request.headers.get("Origin") !== "https://roxkleis.github.io") {
    return pushResponse(request, { ok: false, error: "Origen no autorizado." }, 403);
  }
  const input = await request.json().catch(() => null);
  const endpoint = input?.endpoint;
  const auth = input?.keys?.auth;
  if (typeof endpoint !== "string" || !pushEndpoint(endpoint) || typeof auth !== "string" || !/^[\w-]{22}$/.test(auth)) {
    return pushResponse(request, { ok: false, error: "Registro de notificaciones inválido." }, 400);
  }
  const subscription = await env.DB.prepare("SELECT p256dh FROM push_subscriptions WHERE endpoint = ? AND auth = ?")
    .bind(endpoint, auth).first();
  if (!subscription) {
    return pushResponse(request, { ok: false, error: "Actualizá el registro de este dispositivo antes de probar." }, 404);
  }
  const attempt = await env.DB.prepare(`INSERT INTO notification_deliveries(event_key, endpoint)
    VALUES ('test', ?) ON CONFLICT(event_key, endpoint) DO UPDATE SET sent_at=CURRENT_TIMESTAMP
    WHERE sent_at <= datetime('now', '-1 minute')`).bind(endpoint).run();
  if (!attempt.meta.changes) {
    return pushResponse(request, { ok: false, error: "Esperá un minuto antes de volver a probar." }, 429);
  }
  const result = await sendPush({ endpoint, keys: { auth, p256dh: subscription.p256dh } }, {
    title: "Clima · Prueba de notificación",
    body: "Los avisos de Clima pueden llegar aunque la app esté cerrada.",
    tag: "clima-prueba", url: "./", ttl: 60
  }, env);
  if (result.gone) {
    return pushResponse(request, { ok: false, error: "El registro venció. Volvé a activar los avisos." }, 410);
  }
  if (!result.ok) {
    return pushResponse(request, { ok: false, error: "El servicio de notificaciones rechazó la prueba." }, 502);
  }
  return pushResponse(request, { ok: true });
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    if (request.method !== "GET" && request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers });
    }

    try {
      const url = new URL(request.url);
      if (url.pathname === "/push/config" && request.method === "GET") {
        return new Response(JSON.stringify({ok:true,publicKey:env.VAPID_PUBLIC_KEY}),{headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":"*"}});
      }
      if (url.pathname === "/observation" && request.method === "GET") {
        const lat = Number(url.searchParams.get("lat"));
        const lon = Number(url.searchParams.get("lon"));
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid lat/lon" }), {
            status: 400,
            headers: { ...headers, "Content-Type": "application/json" },
          });
        }
        // Sin observación reciente responde 200 con observation:null (antes era un error 500):
        // es un estado esperado, no una falla del servicio.
        const { cache, observation, reason } = await cachedObservation(lat, lon);
        return new Response(JSON.stringify({ ok: true, source: "SMN", observation, ...(observation ? {} : { reason }) }), {
          headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "X-Clima-Cache": cache },
        });
      }
      if (url.pathname === "/gemini/overview" || url.pathname === "/gemini/chat") {
        if (request.method !== "POST") {
          return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
            status: 405, headers: { ...headers, Allow: "POST, OPTIONS" },
          });
        }
        return await handleGeminiRequest(request, env, headers, url.pathname);
      }
      if (url.pathname === "/alerts/smn" && request.method === "GET") {
        const rawLat = url.searchParams.get("lat");
        const rawLon = url.searchParams.get("lon");
        const lat = rawLat?.trim() ? Number(rawLat) : NaN;
        const lon = rawLon?.trim() ? Number(rawLon) : NaN;
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
          return Response.json({ error: "INVALID_COORDINATES" }, { status: 400, headers });
        }
        return Response.json(await readAlertsAtLocation(env.DB, lat, lon), { headers });
      }
      if (url.pathname === "/push/subscribe" && request.method === "POST") return await pushSettings(request, env, false);
      if (url.pathname === "/push/preferences" && request.method === "POST") return await pushSettings(request, env, true);
      if (url.pathname === "/push/test" && request.method === "POST") return await pushTest(request, env);
      if (url.pathname === "/push/unsubscribe" && request.method === "POST") return await pushUnsubscribe(request,env);

      const lat = Number(url.searchParams.get("lat"));
      const lon = Number(url.searchParams.get("lon"));
      const requestedHours = Number(url.searchParams.get("hours") || "6");

      if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
          lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        return new Response(
          JSON.stringify({ error: "Invalid lat/lon" }),
          { status: 400, headers: { ...headers, "Content-Type": "application/json" } }
        );
      }

      const forecast = await smnForecast(env, lat, lon, requestedHours);
      return new Response(JSON.stringify(forecast.body), {
        status: forecast.status,
        headers: {
          ...headers,
          "Content-Type": "application/json; charset=utf-8",
          ...(forecast.cache ? { "X-Clima-Cache": forecast.cache } : {}),
        },
      });
    } catch (error) {
      return new Response(
        JSON.stringify({
          error: "SMN query failed",
          detail: error instanceof Error ? error.message : String(error),
        }),
        {
          status: 500,
          headers: {
            ...headers,
            "Content-Type": "application/json; charset=utf-8",
          },
        }
      );
    }
  },
  async scheduled(controller, env) {
    try {
      const result = await runNotificationEngine(env, controller);
      console.log("notification-engine", controller.cron, JSON.stringify(result));
    } catch (error) {
      console.error("notification-engine-error", controller.cron, error?.message || String(error));
      controller.noRetry();
      throw error;
    }
  },
};
