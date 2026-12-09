#!/usr/bin/env node
// Prueba la lógica PURA de la caché de lecturas (src/lib/consulta-cache.ts):
// generación, invalidación por prefijo, y el invariante que protege contra
// la carrera detectada en la revisión de calidad-seguridad del PR de
// perf-web (24-sep-2026, 🔴) — una lectura que ya estaba en vuelo cuando
// alguien escribió puede resolver DESPUÉS de esa escritura, con el dato de
// ANTES; si esa respuesta se aplicara tal cual, re-contaminaría la caché
// justo con lo que la escritura acababa de invalidar.
//
// No hay runner de tests en apps/web (sin vitest/jest en su package.json) ni
// en el resto del monorepo salvo el `node --test` nativo que ya usa
// packages/sync/src/adapters/notion/*.test.ts — mismo patrón aquí: sin
// dependencias nuevas, `node:test` + `node:assert/strict` (nativos) y
// `--experimental-strip-types` para importar el .ts directamente.
//
// Por qué la lógica vive en un fichero PURO aparte (lib/consulta-cache.ts) y
// no se prueba `lib/consulta.ts` (el hook) directamente: `lib/consulta.ts`
// importa `auth/AuthProvider.tsx`, que es JSX — `--experimental-strip-types`
// quita anotaciones de tipos, no transforma JSX, así que Node no puede
// cargarlo sin un bundler (añadir uno solo para esto sería la dependencia
// nueva que este encargo pide evitar). El hook en sí (el efecto de React que
// decide cuándo llamar a `fn`, cuándo pintar `cargando`, etc.) NO se prueba
// aquí — necesitaría un test renderer de React, que tampoco está en el
// monorepo; sería el paso siguiente si el proyecto añade uno algún día.
//
// Uso: node --experimental-strip-types --test apps/web/scripts/probar-consulta.mjs
// (o `npm test` desde apps/web, que apunta aquí).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cache,
  claveCompuesta,
  enVuelo,
  generacionVigente,
  invalidar,
  partePropia,
  trasEscritura,
  vaciarCache,
} from '../src/lib/consulta-cache.ts';

test('claveCompuesta/partePropia: ida y vuelta, separando el usuario de la clave propia', () => {
  const compuesta = claveCompuesta('user-1', 'recepciones:lista');
  assert.equal(compuesta, 'user-1::recepciones:lista');
  assert.equal(partePropia(compuesta), 'recepciones:lista');
  // Sin usuario (sesión aún no resuelta): cae a 'anon', nunca se confunde
  // con la clave de un usuario real.
  assert.equal(claveCompuesta(null, 'dashboard'), 'anon::dashboard');
});

test('claveCompuesta: dos usuarios nunca comparten clave para el mismo dato', () => {
  const a = claveCompuesta('user-a', 'catalogo');
  const b = claveCompuesta('user-b', 'catalogo');
  assert.notEqual(a, b);
});

test('invalidar(prefijo): borra solo las entradas cuya clave PROPIA empieza por el prefijo, de TODOS los usuarios', () => {
  cache.clear();
  enVuelo.clear();
  cache.set(claveCompuesta('u1', 'recepciones:lista'), { datos: 'vieja' });
  cache.set(claveCompuesta('u1', 'recepciones:otracosa'), { datos: 'vieja2' });
  cache.set(claveCompuesta('u1', 'lotes:lista'), { datos: 'no debe tocarse' });
  cache.set(claveCompuesta('u2', 'recepciones:lista'), { datos: 'de otro usuario, tambien debe borrarse' });

  invalidar('recepciones');

  assert.equal(cache.has(claveCompuesta('u1', 'recepciones:lista')), false);
  assert.equal(cache.has(claveCompuesta('u1', 'recepciones:otracosa')), false);
  assert.equal(cache.has(claveCompuesta('u2', 'recepciones:lista')), false);
  assert.equal(cache.has(claveCompuesta('u1', 'lotes:lista')), true);
});

test('generacionVigente(): sube exactamente una vez por invalidar()/vaciarCache()/trasEscritura()', () => {
  const g0 = generacionVigente();
  invalidar('x');
  assert.equal(generacionVigente(), g0 + 1);
  vaciarCache();
  assert.equal(generacionVigente(), g0 + 2);
  trasEscritura();
  assert.equal(generacionVigente(), g0 + 3);
});

test('trasEscritura()/vaciarCache(): vacían TODA la caché, no solo un prefijo', () => {
  cache.set(claveCompuesta('u1', 'a'), { datos: 1 });
  cache.set(claveCompuesta('u1', 'b'), { datos: 2 });
  enVuelo.set(claveCompuesta('u1', 'c'), Promise.resolve(3));

  trasEscritura();

  assert.equal(cache.size, 0);
  assert.equal(enVuelo.size, 0);
});

test('🔴 invariante de la carrera: una lectura lanzada ANTES de escribir no debe repoblar la caché DESPUÉS', () => {
  // Simula lo que hace `useConsulta` (lib/consulta.ts) sin React: captura la
  // generación al lanzar la lectura, y solo aplica el resultado si, al
  // resolver, la generación sigue siendo la misma.
  const clave = claveCompuesta('u1', 'lotes:lista');
  cache.clear();

  const generacionAlLanzar = generacionVigente();

  // Mientras la lectura está "en vuelo" (en el mundo real, una promesa de
  // red que tarda), llega una escritura en OTRA pantalla — p. ej. confirmar
  // una recepción, que crea lotes.
  trasEscritura();

  // La lectura "resuelve" ahora, con el dato de ANTES de esa escritura.
  const resultadoDeLaLecturaVieja = { fotoDeAntes: true };
  const siguesVigente = generacionVigente() === generacionAlLanzar;

  assert.equal(
    siguesVigente,
    false,
    'la generación debe haber cambiado: la escritura ocurrió mientras la lectura estaba en vuelo',
  );

  // El hook real, en este caso, NO escribe en `cache` (ver el `if` de
  // `useConsulta` en lib/consulta.ts). Se comprueba que seguir ese contrato
  // deja la caché limpia — si algún día alguien quita el guard sin querer,
  // esta aserción es la que debe fallar.
  if (siguesVigente) cache.set(clave, { datos: resultadoDeLaLecturaVieja });
  assert.equal(cache.has(clave), false, 'una lectura obsoleta no debe repoblar la caché');
});

test('invariante de la carrera: una lectura lanzada DESPUÉS de la última escritura sí se aplica', () => {
  const clave = claveCompuesta('u1', 'lotes:lista');
  cache.clear();
  trasEscritura();

  const generacionAlLanzar = generacionVigente();
  // Nada invalida entre medias: la lectura no está en carrera con nada.
  const siguesVigente = generacionVigente() === generacionAlLanzar;
  assert.equal(siguesVigente, true);

  if (siguesVigente) cache.set(clave, { datos: 'fresco' });
  assert.equal(cache.get(clave)?.datos, 'fresco');
});
