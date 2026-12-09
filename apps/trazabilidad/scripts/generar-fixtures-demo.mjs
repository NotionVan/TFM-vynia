#!/usr/bin/env node
// Genera fixtures/demo/ a partir de fixtures/sinteticos/: los mismos albaranes y
// hojas de jornada imprimibles (con su ground truth) pero SIN el nombre ni la
// dirección de Vynia, para fotografiarlos en una demo a un tercero.
//
// Por qué existe: los sintéticos se escribieron cuando el único cliente era Vynia,
// así que 8 albaranes traen «Cliente: OBRADOR VYNIA — C/ de Ejemplo, 1 ·
// Ciudad Demo» (dirección ya inventada) y el nombre del negocio, la hoja 01 lleva el membrete «VYNIA · Obrador 100% sin gluten» y la 03 el título «Vynia — cierre del día». Fotografiar eso en la
// demo de un obrador inventado enseñaría justo lo que la demo debe esconder.
//
// Uso:  node scripts/generar-fixtures-demo.mjs            (escribe fixtures/demo/)
//       node scripts/generar-fixtures-demo.mjs --comprobar (falla si fixtures/demo
//                                                           está desactualizado)
//
// En la copia pública de este repositorio fixtures/sinteticos/ ya viene limpio (idéntico a demo/); el corpus original, de calibración de los
// prompts). El ground truth cambia SOLO en los textos de cabecera que citaban a
// Vynia (`campos_no_reconocidos`); ninguna línea de producto ni de lote se toca.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGEN = join(REPO, 'fixtures', 'sinteticos');
const DESTINO = join(REPO, 'fixtures', 'demo');
const CARPETAS = ['albaranes', 'hojas-jornada']; // Mercadona no entra en la demo
const NOMBRE = 'Obrador Demo';

// Orden importa: de lo más largo a lo más corto.
const REGLAS = [
  [/VYNIA<small>Obrador 100% sin gluten<\/small>/g, 'OBRADOR DEMO<small>Obrador sin gluten</small>'],
  [/VYNIA — Obrador 100% sin gluten/g, 'OBRADOR DEMO — Obrador sin gluten'],
  // Dirección postal completa
  [/C\/ de Ejemplo, 1 · 11000 Ciudad Demo/g, 'C/ de Prueba, 1 · 11000 Ciudad Demo'],
  // «Obrador Vynia» (con o sin ciudad detrás)
  [/OBRADOR VYNIA/g, 'OBRADOR DEMO'],
  [/Obrador Vynia/g, NOMBRE],
  // Sello de recepción «05 JUL 2026 · VYNIA»
  [/· VYNIA/g, '· DEMO'],
  // Código de ruta del reparto en el albarán 05
  [/ALG-02/g, 'DEM-02'],
  // Firma de las hojas de jornada: la de los sintéticos ya es inventada; se cambia por la de la demo
  [/Lucía/g, 'Marta'],
  // Título de la hoja 03
  [/Vynia — cierre del día/g, `${NOMBRE} — cierre del día`],
];

function limpiar(texto) {
  return REGLAS.reduce((t, [re, por]) => t.replace(re, por), texto);
}

const comprobar = process.argv.includes('--comprobar');
let desactualizados = 0;
let ficheros = 0;

for (const carpeta of CARPETAS) {
  const dirOrigen = join(ORIGEN, carpeta);
  const dirDestino = join(DESTINO, carpeta);
  if (!comprobar) mkdirSync(dirDestino, { recursive: true });
  for (const f of readdirSync(dirOrigen).sort()) {
    if (!/\.(html|json)$/.test(f)) continue;
    const salida = limpiar(readFileSync(join(dirOrigen, f), 'utf8'));
    const ruta = join(dirDestino, f);
    ficheros += 1;
    if (comprobar) {
      if (!existsSync(ruta) || readFileSync(ruta, 'utf8') !== salida) {
        console.error(`DESACTUALIZADO: fixtures/demo/${carpeta}/${f}`);
        desactualizados += 1;
      }
    } else {
      writeFileSync(ruta, salida);
    }
  }
}

// Red de seguridad: en lo generado no puede quedar nada de Vynia.
const RESTOS = /vynia|fuerzas armadas|t[a]mara|\bALG-\d/i;
let restos = 0;
for (const carpeta of CARPETAS) {
  const dir = join(DESTINO, carpeta);
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir)) {
    const t = readFileSync(join(dir, f), 'utf8');
    const m = t.match(RESTOS);
    if (m) {
      console.error(`QUEDA «${m[0]}» en fixtures/demo/${carpeta}/${f}`);
      restos += 1;
    }
  }
}

if (comprobar) {
  if (desactualizados || restos) process.exit(1);
  console.log(`fixtures/demo al día (${ficheros} ficheros, sin restos de Vynia)`);
} else {
  console.log(`fixtures/demo generado: ${ficheros} ficheros${restos ? `, ⚠ ${restos} con restos de Vynia` : ', sin restos de Vynia'}`);
  if (restos) process.exit(1);
}
