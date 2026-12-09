// Lógica PURA de la caché de lecturas (sin React, sin JSX, sin DOM). Vive en
// su propio fichero para poder probarla con un script de Node sin arrastrar
// la cadena de imports de `lib/consulta.ts` (que importa `auth/AuthProvider`,
// un .tsx) — ver `scripts/probar-consulta.mjs` y su comentario de cabecera.
// `lib/consulta.ts` importa de aquí y reexporta: nadie que importe de
// `lib/consulta` nota el cambio.

export type Entrada = { datos: unknown };

export const cache = new Map<string, Entrada>();
export const enVuelo = new Map<string, Promise<unknown>>();

// Separador entre el id de usuario y la clave propia de quien llama. No debe
// aparecer dentro de un id de usuario de Supabase (UUID) ni previsiblemente
// dentro de las claves que usan las páginas (texto plano tipo 'dashboard',
// 'catalogo', 'recepciones:lista').
export const SEPARADOR = '::';

export function claveCompuesta(userId: string | null, clave: string): string {
  return `${userId ?? 'anon'}${SEPARADOR}${clave}`;
}

// Devuelve, para una clave de caché ya compuesta con el usuario, la parte
// «propia» (la que pasó quien llamó a useConsulta) — es contra la que se
// comparan los prefijos de invalidar().
export function partePropia(claveCache: string): string {
  const i = claveCache.indexOf(SEPARADOR);
  return i === -1 ? claveCache : claveCache.slice(i + SEPARADOR.length);
}

// Generación GLOBAL: sube en cada invalidar()/vaciarCache()/trasEscritura().
// Guardrail contra la carrera detectada en la revisión de calidad-seguridad
// del PR (🔴, 24-sep-2026): una lectura que ya estaba en vuelo cuando alguien
// escribió puede resolver DESPUÉS de esa escritura, con el dato de ANTES —
// si esa respuesta se escribiera en `cache` tal cual, re-contaminaría la
// caché justo con lo que la escritura acababa de invalidar. `useConsulta`
// (lib/consulta.ts) captura `generacionVigente()` al lanzar cada lectura; si
// al resolver ya no coincide, no toca `cache` ni su propio estado — se pide
// otra vez. Deliberadamente GLOBAL, no por clave: una escritura en una
// pantalla puede dejar obsoleta la caché de otra sin mantener un mapa de qué
// clave depende de qué escritura (una recepción confirmada crea lotes:
// afecta a 'recepciones:lista', pero también a 'lotes:lista' y a
// 'dashboard').
let generacion = 0;

function siguienteGeneracion(): void {
  generacion += 1;
}

/** Generación vigente. Exportada para que `useConsulta` la lea desde fuera
 * de este módulo y para poder probarla con `scripts/probar-consulta.mjs`. */
export function generacionVigente(): number {
  return generacion;
}

/**
 * Borra toda entrada cuya clave propia empiece por `prefijo`, para TODOS los
 * usuarios. Se llama tras una escritura que puede dejar viva una lista
 * cacheada que ya no coincide con lo que hay en la base de datos — típico
 * tras confirmar/descartar/anular/corregir algo desde una lista.
 *
 * No dispara un refetch por sí sola: quien escribe decide si además necesita
 * `recargar()` para refrescar YA la pantalla que tiene delante, o si le basta
 * con que la próxima vez que se pida esa clave (otra pestaña, otro montaje)
 * no sirva el dato viejo.
 */
export function invalidar(prefijo: string): void {
  siguienteGeneracion();
  for (const clave of Array.from(cache.keys())) {
    if (partePropia(clave).startsWith(prefijo)) cache.delete(clave);
  }
  for (const clave of Array.from(enVuelo.keys())) {
    if (partePropia(clave).startsWith(prefijo)) enVuelo.delete(clave);
  }
}

/** Vacía la caché entera. Se llama en SIGNED_OUT (ver auth/AuthProvider). */
export function vaciarCache(): void {
  siguienteGeneracion();
  cache.clear();
  enVuelo.clear();
}

/**
 * Se llama tras CUALQUIER escritura que tenga éxito (crear, confirmar,
 * descartar, anular, corregir, validar…), sea cual sea la pantalla o la
 * clave que la originó. Vacía TODA la caché del usuario — no solo la de
 * quien escribió — y sube la generación para que ninguna lectura ya en
 * vuelo pueda repoblarla con el dato de antes de escribir.
 *
 * Es deliberadamente ancha (equivalente a `vaciarCache()`, con otro nombre
 * para que su sitio de llamada se lea como lo que es — "acabo de escribir",
 * no "cierro sesión"): las escrituras son raras, así que el coste de que la
 * siguiente visita a CUALQUIER lista vuelva a pedir en fresco es bajo, y
 * evita mantener un mapa de qué escritura afecta a qué clave (una recepción
 * confirmada crea lotes y mueve contadores del Dashboard, por ejemplo).
 */
export function trasEscritura(): void {
  siguienteGeneracion();
  cache.clear();
  enVuelo.clear();
}
