#!/usr/bin/env node
// Valida apps/web/deploy/vercel.example.json contra el esquema oficial de Vercel.
//
// Por qué existe: el 9-ago una clave "comment" dentro de una regla de
// `headers` dejó el fichero inválido y pasó los 4 jobs de CI sin que nadie lo
// notara (bitácora, «CI no valida vercel.json»). El esquema oficial declara
// additionalProperties:false en casi todo, así que una clave de más se detecta
// en un segundo — si alguien lo comprueba.
//
// Ojo con el esquema de Vercel: declara `$schema: draft-04` pero usa
// construcciones de draft-06/07 (`exclusiveMinimum` numérico,
// `additionalProperties` como objeto, `items` con `oneOf`…). Si se le hace
// caso al `$schema`, Ajv rechaza el esquema ANTES de mirar nuestro fichero
// (comprobado el 8-sep). Por eso se le quita la clave `$schema` y se compila
// con el Ajv estándar (draft-07, superconjunto de lo que usa) sin validar el
// meta-esquema. Lo que se valida es nuestro vercel.json, no la prolijidad de
// Vercel.
//
// Sin red (el esquema se descarga) NO se falla en silencio: se emite una
// anotación de warning visible en el job y se hace al menos la comprobación
// estructural que habría cazado el incidente. Un aviso que se ve vale; un
// «skip» que no se ve es justo lo que la auditoría del 7-sep vino a quitar.
//
// Uso: node scripts/validar-vercel-json.mjs   (exit ≠ 0 si no valida)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
// El ejemplo de referencia y el vercel.json real que usa el proyecto de la demo pública
// (Vercel solo lee `vercel.json` en la raíz del proyecto, así que el ejemplo no basta).
const FICHEROS = ['apps/web/deploy/vercel.example.json', 'apps/web/vercel.json'];
const ESQUEMA = 'https://openapi.vercel.sh/vercel.json';

let esquema = null;
try {
  const r = await fetch(ESQUEMA, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  esquema = await r.json();
} catch (e) {
  console.log(
    `::warning file=${FICHEROS[0]}::no se pudo descargar el esquema de Vercel (${e.message}); ` +
      'solo se hace la comprobación estructural de las reglas de headers',
  );
}

let fallos = 0;
for (const FICHERO of FICHEROS) {
  const config = JSON.parse(readFileSync(join(raiz, FICHERO), 'utf8'));
  const errores = [];
  if (esquema) {
    delete esquema.$schema; // ver cabecera: el draft declarado no es el que usa
    const ajv = new Ajv({ allErrors: true, strict: false, validateSchema: false });
    const validar = ajv.compile(esquema);
    if (!validar(config)) {
      for (const e of validar.errors ?? []) errores.push(`${e.instancePath || '/'} ${e.message}`);
    }
  } else {
    // Lo que rompió el 9-ago: una clave desconocida en una regla de `headers`.
    const PERMITIDAS = ['source', 'headers', 'has', 'missing'];
    for (const [i, regla] of (config.headers ?? []).entries()) {
      for (const k of Object.keys(regla)) {
        if (!PERMITIDAS.includes(k)) {
          errores.push(`/headers/${i}: clave no permitida «${k}» (solo ${PERMITIDAS.join(' / ')})`);
        }
      }
    }
  }

  if (errores.length > 0) {
    fallos += 1;
    console.error(`✗ ${FICHERO} NO valida:`);
    for (const e of errores) console.error(`  · ${e}`);
  } else console.log(
    `✓ ${FICHERO} valida${esquema ? ' contra el esquema oficial de Vercel' : ' (comprobación estructural, sin esquema)'}`,
  );
}
if (fallos > 0) process.exit(1);
