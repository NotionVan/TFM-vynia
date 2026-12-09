#!/usr/bin/env node
// VYNIA-GESTION-PEDIDOS-1Q: al buscar un lote hay que ver el día que se abrió.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { textoApertura, idsLotesAnulados } from '../src/pages/lotes/tipos.ts';

const leer = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('textoApertura: los tres estados reales', () => {
  assert.equal(textoApertura(null, null), 'sin abrir');
  assert.equal(textoApertura('2026-10-05', null), 'abierto el 05-10-2026');
  assert.equal(textoApertura('2026-10-05', '2026-10-12'), 'abierto el 05-10-2026 · agotado el 12-10-2026');
});

test('textoApertura: sin segundo argumento (nodos que no traen agotamiento) y undefined', () => {
  assert.equal(textoApertura('2026-01-02'), 'abierto el 02-01-2026');
  assert.equal(textoApertura('2026-01-02', undefined), 'abierto el 02-01-2026');
  assert.equal(textoApertura(null, undefined), 'sin abrir');
});

test('textoApertura: agotado sin apertura (dato raro) no inventa un día', () => {
  assert.equal(textoApertura(null, '2026-10-12'), 'sin fecha de apertura · agotado el 12-10-2026');
});

test('textoApertura: acepta timestamp ISO y descarta basura', () => {
  assert.equal(textoApertura('2026-10-05T08:00:00+00:00', null), 'abierto el 05-10-2026');
  assert.equal(textoApertura('mañana', null), 'abierto el —');
});

test('cableado: las cuatro pantallas del lote usan la misma redacción', () => {
  assert.match(leer('../src/pages/Lotes.tsx'), /textoApertura\(d\.fecha_apertura, d\.fecha_agotamiento, anulados\?\.has\(d\.lote_id\)\)/);
  assert.match(leer('../src/pages/Lotes.tsx'), /textoApertura\(l\.fecha_apertura, l\.fecha_agotamiento\)/);
  assert.match(leer('../src/components/ArbolTrazabilidad.tsx'), /textoApertura\(nodo\.fecha_apertura/);
  assert.match(leer('../src/pages/lotes/ListaLotes.tsx'), /Agotado · \$\{textoApertura\(l\.fecha_apertura\)\}/);
  assert.doesNotMatch(leer('../src/pages/Lotes.tsx'), /abierto \{fecha\(/);
});

test('textoApertura: un lote anulado se rotula ANULADO, nunca «sin abrir»', () => {
  assert.equal(textoApertura(null, null, true), 'ANULADO (quitado del albarán)');
  assert.equal(textoApertura('2026-10-05', null, true), 'ANULADO (quitado del albarán) · abierto el 05-10-2026');
  assert.doesNotMatch(textoApertura(null, null, true), /sin abrir/);
});

test('idsLotesAnulados: solo los de línea anulada (un corregido no es un anulado)', () => {
  const ids = idsLotesAnulados([
    { id: 'a', corregido_por: null, recepcion_lineas: { anulada_en: '2026-10-15T10:00:00Z' } },
    { id: 'b', corregido_por: 'x', recepcion_lineas: { anulada_en: null } },
    { id: 'c', corregido_por: null, recepcion_lineas: null },
  ]);
  assert.deepEqual([...ids], ['a']);
});

test('la fila de un lote agotado reutiliza textoApertura (una sola redacción)', () => {
  assert.doesNotMatch(leer('../src/pages/lotes/ListaLotes.tsx'), /abierto el \$\{fechaDMY/);
});
