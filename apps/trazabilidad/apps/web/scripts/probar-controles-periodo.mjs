#!/usr/bin/env node
// VYNIA-GESTION-PEDIDOS-21: histórico de Controles por periodo + impresión.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { fechasDelPeriodo, hoyMadrid, restarDias, periodosDisponibles, periodoDeClave, leerTodas, PAGINA, ROTULO_NO_OFICIAL } from '../src/pages/controles/periodo.ts';

const leer = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('hoyMadrid: a las 23:30 UTC de verano ya es el día siguiente en Madrid', () => {
  assert.equal(hoyMadrid(new Date('2026-07-14T23:30:00Z')), '2026-07-15');
  assert.equal(hoyMadrid(new Date('2026-01-14T23:30:00Z')), '2026-01-15');
  assert.equal(hoyMadrid(new Date('2026-10-23T12:00:00Z')), '2026-10-23');
});

test('restarDias: cruza mes, año y bisiesto sin depender de la hora local', () => {
  assert.equal(restarDias('2026-10-23', 90), '2026-07-25');
  assert.equal(restarDias('2026-01-10', 20), '2025-12-21');
  assert.equal(restarDias('2024-03-01', 1), '2024-02-29');
});

test('periodosDisponibles: 90 días, 12 meses, año en curso hasta hoy y año anterior entero', () => {
  const p = periodosDisponibles('2026-10-23');
  assert.deepEqual(p.map((x) => x.clave), ['90d', '12m', 'anio-2026', 'anio-2025']);
  assert.deepEqual([p[0].desde, p[0].hasta], ['2026-07-25', '2026-10-23']);
  assert.deepEqual([p[1].desde, p[1].hasta], ['2025-10-23', '2026-10-23']);
  assert.deepEqual([p[2].desde, p[2].hasta], ['2026-01-01', '2026-10-23']);
  assert.deepEqual([p[3].desde, p[3].hasta], ['2025-01-01', '2025-12-31']);
});

test('12 meses desde 29-feb cae en 28-feb del año anterior', () => {
  assert.equal(periodosDisponibles('2028-02-29')[1].desde, '2027-02-28');
});

test('periodoDeClave: una clave desconocida vuelve a los 90 días', () => {
  assert.equal(periodoDeClave('loquesea', '2026-10-23').clave, '90d');
  assert.equal(periodoDeClave('anio-2025', '2026-10-23').desde, '2025-01-01');
});

const filasId = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(6, '0') }));
const servir = (todas, tope) => async (cursor) => todas.filter((f) => !cursor || f.id > cursor).slice(0, tope);

test('leerTodas: pagina por cursor hasta agotar (más de 1000 filas no se quedan en 1000)', async () => {
  const todas = filasId(PAGINA * 2 + 345);
  const cursores = [];
  const pedir = servir(todas, PAGINA);
  const r = await leerTodas(async (c) => { cursores.push(c); return pedir(c); });
  assert.equal(r.length, todas.length);
  assert.deepEqual(cursores, [null, todas[PAGINA - 1].id, todas[PAGINA * 2 - 1].id, todas[todas.length - 1].id]);
});

test('leerTodas: si el servidor corta por debajo de PAGINA (max_rows), no se queda a medias', async () => {
  const todas = filasId(1234);
  const r = await leerTodas(servir(todas, 500));
  assert.equal(r.length, 1234);
});

test('leerTodas: un registro nuevo mientras se pagina no repite ni se salta filas', async () => {
  const todas = filasId(2500);
  const pedir = servir(todas, PAGINA);
  let llamadas = 0;
  const r = await leerTodas(async (c) => {
    if (llamadas++ === 1) todas.unshift({ id: '000000-nuevo-antes' }); // inserción "antes" del cursor
    return pedir(c);
  });
  const ids = r.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 2500);
});

test('leerTodas: si una página falla, el error se propaga (no se devuelve un año a medias)', async () => {
  await assert.rejects(leerTodas(async (c) => { if (c) throw new Error('corte'); return filasId(PAGINA); }), /corte/);
});

test('fechasDelPeriodo: todos los días, también los sin registros; cruza año y bisiesto', () => {
  assert.deepEqual(fechasDelPeriodo('2025-12-30', '2026-01-02'), ['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02']);
  assert.equal(fechasDelPeriodo('2028-02-27', '2028-03-01').length, 4);
  assert.equal(fechasDelPeriodo('2025-01-01', '2025-12-31').length, 365);
  assert.equal(fechasDelPeriodo('2026-01-01', '2026-01-01').length, 1);
});

test('cambio de año: 12 meses y año en curso desde el 2-ene cubren el 31-dic anterior solo en 12m', () => {
  const p = periodosDisponibles('2027-01-02');
  assert.deepEqual([p[1].desde, p[1].hasta], ['2026-01-02', '2027-01-02']);
  assert.deepEqual([p[2].desde, p[2].hasta], ['2027-01-01', '2027-01-02']);
  assert.deepEqual([p[3].desde, p[3].hasta], ['2026-01-01', '2026-12-31']);
  assert.equal(fechasDelPeriodo(p[2].desde, p[2].hasta).length, 2);
});

test('el informe pinta todos los días del periodo (huecos como «—»)', () => {
  const src = leer('../src/pages/Controles.tsx');
  assert.match(src, /fechasDelPeriodo\(periodo\.desde, periodo\.hasta\)/);
});

test('cableado: Controles pagina, filtra por periodo y no usa la hora local ni el tope de 90', () => {
  const src = leer('../src/pages/Controles.tsx');
  assert.match(src, /leerTodas/);
  assert.match(src, /\.lte\('fecha', periodo\.hasta\)/);
  assert.match(src, /\.gt\('id', despuesDe\)/);
  assert.match(src, /\.limit\(PAGINA\)/);
  assert.doesNotMatch(src, /setDate\(/);
  assert.doesNotMatch(src, /toISOString\(\)/);
  assert.match(src, /window\.print\(\)/);
  assert.match(src, /className="solo-imprimir"/);
});

test('el impreso lleva el rótulo «no válida como registro oficial» en su cabecera', () => {
  assert.equal(ROTULO_NO_OFICIAL, 'Vista de consulta generada del registro en vivo. No válida como registro oficial.');
  const src = leer('../src/pages/Controles.tsx');
  const informe = src.slice(src.indexOf('function InformeControles'));
  assert.match(informe, /\{ROTULO_NO_OFICIAL\}/);
  // va antes de la tabla: forma parte de la cabecera, no del pie
  assert.ok(informe.indexOf('ROTULO_NO_OFICIAL') < informe.indexOf('<table'));
});
