// Caché de dos niveles para resultados JSON del Worker.
//
// 1. Memoria del isolate: inmediata, pero se pierde cuando Cloudflare recicla el isolate.
// 2. Cache API (caches.default): compartida por el data center. La documentación de Cloudflare
//    no aclara si funciona en *.workers.dev; si no funciona, sus operaciones fallan o no
//    guardan nada y queda solo la memoria. La cabecera X-Clima-Cache indica qué nivel respondió.
//
// Las claves son URL sintéticas: no corresponden a recursos públicos.

const MEMORY_MAX_ENTRIES = 300;
const memory = new Map();

function remember(key, value, expires) {
  memory.delete(key);
  memory.set(key, { value, expires });
  while (memory.size > MEMORY_MAX_ENTRIES) memory.delete(memory.keys().next().value);
}

// Devuelve { value, layer: "memory" | "edge" } o null si no hay una entrada vigente.
export async function cacheGet(key) {
  const hit = memory.get(key);
  if (hit) {
    if (hit.expires > Date.now()) return { value: hit.value, layer: "memory" };
    memory.delete(key);
  }
  try {
    const response = await globalThis.caches?.default?.match(key);
    if (response) {
      const expires = Number(response.headers.get("X-Clima-Expires"));
      if (Number.isFinite(expires) && expires > Date.now()) {
        const value = await response.json();
        remember(key, value, expires);
        return { value, layer: "edge" };
      }
    }
  } catch (_) {
    // Cache API no disponible: se sigue sin ella.
  }
  return null;
}

export async function cachePut(key, value, ttlSeconds) {
  const expires = Date.now() + ttlSeconds * 1000;
  remember(key, value, expires);
  try {
    await globalThis.caches?.default?.put(key, new Response(JSON.stringify(value), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${ttlSeconds}`,
        "X-Clima-Expires": String(expires),
      },
    }));
  } catch (_) {
    // Cache API no disponible: queda la copia en memoria.
  }
}

// Solo para pruebas.
export function clearMemoryCache() {
  memory.clear();
}
