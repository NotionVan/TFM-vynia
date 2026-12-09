#!/usr/bin/env node
/**
 * validar-fixtures.mjs — Valida los ground truth del corpus sintético
 * contra los JSON Schemas de extracción (draft 2020-12).
 *
 * Uso:
 *   node validar-fixtures.mjs [directorio-de-fixtures]
 *
 * Sin argumento, recorre <repo>/fixtures/sinteticos/ buscando pares
 * documento.html + documento.gt.json. Cada .gt.json se valida contra el
 * schema que declara su campo `tipo_documento` (o `schema_version` como
 * respaldo, para JSON sin tipo de documento como fusion-mercadona).
 *
 * Sale con código 1 si algún .gt.json no parsea, no declara un tipo
 * conocido o no valida contra su schema.
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const SCHEMAS_DIR = path.join(REPO, 'packages', 'types', 'extraccion');
const FIXTURES_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(REPO, 'fixtures', 'sinteticos');

const BASE_ID = 'https://schemas.trazabilidad.local/extraccion/';

// tipo_documento (declarado por el flujo) → $id del schema
const SCHEMA_POR_TIPO = {
  albaran: `${BASE_ID}albaran.v0.json`,
  ticket_mercadona: `${BASE_ID}ticket-mercadona.v0.json`,
  etiqueta_mercadona: `${BASE_ID}etiqueta-mercadona.v0.json`,
  hoja_jornada: `${BASE_ID}hoja-jornada.v0.json`,
};

// Respaldo por schema_version (para JSON sin tipo_documento: fusion)
const SCHEMA_POR_VERSION = {
  'albaran.v0': `${BASE_ID}albaran.v0.json`,
  'ticket-mercadona.v0': `${BASE_ID}ticket-mercadona.v0.json`,
  'etiqueta-mercadona.v0': `${BASE_ID}etiqueta-mercadona.v0.json`,
  'hoja-jornada.v0': `${BASE_ID}hoja-jornada.v0.json`,
  'fusion-mercadona.v0': `${BASE_ID}fusion-mercadona.v0.json`,
};

// ---------------------------------------------------------------------------
// 1. Cargar schemas
// ---------------------------------------------------------------------------
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);

if (!existsSync(SCHEMAS_DIR)) {
  console.error(`ERROR: no existe el directorio de schemas: ${SCHEMAS_DIR}`);
  process.exit(1);
}

const schemaFiles = readdirSync(SCHEMAS_DIR).filter((f) => f.endsWith('.schema.json'));
if (schemaFiles.length === 0) {
  console.error(`ERROR: no hay *.schema.json en ${SCHEMAS_DIR}`);
  process.exit(1);
}

for (const f of schemaFiles) {
  const schema = JSON.parse(readFileSync(path.join(SCHEMAS_DIR, f), 'utf8'));
  ajv.addSchema(schema); // se registra por su $id
}
console.log(`Schemas cargados (${schemaFiles.length}): ${schemaFiles.join(', ')}\n`);

// ---------------------------------------------------------------------------
// 2. Recorrer fixtures buscando pares documento.html + documento.gt.json
// ---------------------------------------------------------------------------
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (entry.endsWith('.gt.json')) out.push(full);
  }
  return out;
}

if (!existsSync(FIXTURES_DIR)) {
  console.warn(`AVISO: no existe el directorio de fixtures: ${FIXTURES_DIR}`);
  console.warn('Nada que validar (el corpus sintético aún no está generado).');
  process.exit(0);
}

const gtFiles = walk(FIXTURES_DIR).sort();
if (gtFiles.length === 0) {
  console.warn(`AVISO: no se encontró ningún .gt.json bajo ${FIXTURES_DIR}`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// 3. Validar cada .gt.json contra el schema de su tipo de documento
// ---------------------------------------------------------------------------
let ok = 0;
let fallos = 0;
let avisos = 0;

for (const gtPath of gtFiles) {
  const rel = path.relative(FIXTURES_DIR, gtPath);
  const htmlPath = gtPath.replace(/\.gt\.json$/, '.html');

  if (!existsSync(htmlPath)) {
    console.warn(`  AVISO  ${rel}: sin ${path.basename(htmlPath)} emparejado`);
    avisos += 1;
  }

  let doc;
  try {
    doc = JSON.parse(readFileSync(gtPath, 'utf8'));
  } catch (e) {
    console.error(`  FALLO  ${rel}: JSON inválido — ${e.message}`);
    fallos += 1;
    continue;
  }

  const schemaId =
    SCHEMA_POR_TIPO[doc?.tipo_documento] ?? SCHEMA_POR_VERSION[doc?.schema_version];

  if (!schemaId) {
    console.error(
      `  FALLO  ${rel}: tipo de documento desconocido ` +
        `(tipo_documento=${JSON.stringify(doc?.tipo_documento)}, ` +
        `schema_version=${JSON.stringify(doc?.schema_version)})`
    );
    fallos += 1;
    continue;
  }

  const validate = ajv.getSchema(schemaId);
  if (!validate) {
    console.error(`  FALLO  ${rel}: schema no cargado: ${schemaId}`);
    fallos += 1;
    continue;
  }

  if (validate(doc)) {
    console.log(`  OK     ${rel}  [${doc.schema_version}]`);
    ok += 1;
  } else {
    console.error(`  FALLO  ${rel}  [${doc.schema_version}]`);
    for (const err of validate.errors ?? []) {
      console.error(`         - ${err.instancePath || '(raíz)'} ${err.message}`);
    }
    fallos += 1;
  }
}

// ---------------------------------------------------------------------------
// 4. Informe final
// ---------------------------------------------------------------------------
console.log(
  `\nResumen: ${ok} OK · ${fallos} fallo(s) · ${avisos} aviso(s) · ${gtFiles.length} archivo(s)`
);
process.exit(fallos > 0 ? 1 : 0);
