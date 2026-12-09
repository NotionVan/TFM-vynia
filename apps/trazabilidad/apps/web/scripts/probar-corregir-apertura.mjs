#!/usr/bin/env node
// Prueba «Corregir apertura» (corregir_fechas_lote): la lógica pura de
// src/pages/lotes/tipos.ts y el cableado en las pantallas.
//
// Por qué existe: Elena, 18-oct-2026 (Sentry VYNIA-GESTION-PEDIDOS-1Y/-1Z/-20):
// «no me permite abrir un lote con fecha de mayo porque tengo abierto uno con
// fecha de septiembre […] necesito poder modificar la fecha de apertura».
// abrir_lote asume que el envase que se abre es el más nuevo; Javi decidió
// (19-oct) exponer la RPC corregir_fechas_lote en vez de cambiar abrir_lote.
//
// Las reglas de la RPC contra las que se comprueba están leídas de la
// definición VIVA (migración 20261017180000, aplicada en producción como
// 20261018085856): motivo obligatorio; apertura null + agotamiento =
// fechas_incoherentes; agotamiento < apertura = fechas_incoherentes; estado
// resultante cerrado/abierto/agotado; abierto con otro abierto =
// otro_lote_abierto.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  agotamientoSugerido,
  valorarFechas,
  avisoFechasCorregidas,
} from '../src/pages/lotes/tipos.ts';

const leer = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// El cuerpo de una función de primer nivel: desde su firma hasta el primer
// «}» en columna 0.
function cuerpoDeFuncion(src, firma) {
  const desde = src.indexOf(firma);
  assert.ok(desde >= 0, `no se encuentra ${firma}`);
  const hasta = src.indexOf('\n}\n', desde);
  assert.ok(hasta > desde, `no se cierra ${firma}`);
  return src.slice(desde, hasta);
}

// El caso de Elena: lote de mayo sin abrir; el abierto es el de septiembre.
const CTX_ELENA = {
  fecha_apertura: null,
  fecha_agotamiento: null,
  otroAbierto: { n_lote: 'M26095A', fecha_apertura: '2026-09-01' },
};
// El de la miel (-1R): sin abrir, el abierto desde el 1-oct.
const CTX_MIEL = {
  fecha_apertura: null,
  fecha_agotamiento: null,
  otroAbierto: { n_lote: 'M26095A', fecha_apertura: '2026-10-01' },
};

test('pre-relleno: apertura anterior al abierto → se agotó al abrir el otro', () => {
  assert.equal(agotamientoSugerido(CTX_ELENA, '2026-05-10'), '2026-09-01');
  assert.equal(agotamientoSugerido(CTX_MIEL, '2026-09-09'), '2026-10-01');
  // El mismo día también vale (agotamiento >= apertura).
  assert.equal(agotamientoSugerido(CTX_MIEL, '2026-10-01'), '2026-10-01');
});

test('pre-relleno: nada que proponer si no procede', () => {
  // Posterior al abierto: este sería el más nuevo, no se inventa una fecha.
  assert.equal(agotamientoSugerido(CTX_MIEL, '2026-10-05'), '');
  // Sin apertura escrita todavía.
  assert.equal(agotamientoSugerido(CTX_MIEL, ''), '');
  // Sin otro envase abierto.
  assert.equal(agotamientoSugerido({ otroAbierto: null }, '2026-05-10'), '');
});

test('el resultado propuesto en el caso de Elena es «agotado» y se puede guardar', () => {
  const v = valorarFechas(CTX_ELENA, '2026-05-10', agotamientoSugerido(CTX_ELENA, '2026-05-10'));
  assert.equal(v.estado, 'agotado');
  assert.equal(v.bloqueo, null);
});

test('valorarFechas replica lo que rechazaría la RPC', () => {
  // Agotamiento sin apertura.
  assert.match(valorarFechas(CTX_ELENA, '', '2026-09-01').bloqueo, /también cuándo se abrió/);
  // Agotamiento antes de la apertura.
  assert.match(valorarFechas(CTX_ELENA, '2026-09-10', '2026-09-01').bloqueo, /antes de haberse abierto/);
  // Quedaría abierto con otro abierto → otro_lote_abierto: lo dice y nombra el lote.
  const doble = valorarFechas(CTX_ELENA, '2026-10-05', '');
  assert.equal(doble.estado, 'abierto');
  assert.ok(doble.bloqueo.includes('M26095A'));
  // Sin cambios.
  const mismo = { fecha_apertura: '2026-05-10', fecha_agotamiento: '2026-09-01', otroAbierto: null };
  assert.match(valorarFechas(mismo, '2026-05-10', '2026-09-01').bloqueo, /mismas/);
});

test('volver a «sin abrir» y reabrir un agotado son correcciones válidas', () => {
  const abierto = { fecha_apertura: '2026-09-01', fecha_agotamiento: null, otroAbierto: null };
  const v = valorarFechas(abierto, '', '');
  assert.equal(v.estado, 'cerrado');
  assert.equal(v.bloqueo, null);
  const agotado = { fecha_apertura: '2026-05-01', fecha_agotamiento: '2026-09-01', otroAbierto: null };
  const r = valorarFechas(agotado, '2026-05-01', '');
  assert.equal(r.estado, 'abierto');
  assert.equal(r.bloqueo, null);
});

test('el aviso: fechas DD-MM-YYYY y estado en palabras', () => {
  const a = avisoFechasCorregidas('M26077B', '2026-05-10', '2026-09-01');
  assert.ok(a.includes('10-05-2026') && a.includes('01-09-2026'));
  assert.ok(!a.includes('2026-05-10'));
  assert.ok(a.includes('(agotado)'));
  assert.ok(avisoFechasCorregidas('X', '2026-05-10', '').includes('(abierto)'));
  assert.ok(avisoFechasCorregidas('X', '', '').includes('(sin abrir)'));
});

test('cableado: el botón está en la lista y en la ficha de búsqueda, y la hoja pasa por la RPC', () => {
  const lista = leer('../src/pages/lotes/ListaLotes.tsx');
  const lotes = leer('../src/pages/Lotes.tsx');
  const rpcs = leer('../src/lib/rpcs.ts');
  assert.match(lista, /onCorregirApertura\(l\)/);
  assert.match(lista, />\s*Corregir apertura\s*<\/Button>/, 'el botón existe');
  assert.match(lotes, /onCorregirApertura=\{\(l\) => void iniciarCorregirApertura\(l\)\}/);
  assert.match(lotes, /<HojaCorregirApertura/);
  assert.match(rpcs, /'corregir_fechas_lote'/);
  // Dentro de corregirFechasLote, no en cualquier parte del fichero: otras
  // RPCs ya mandan p_canal: 'web' y taparían que esta lo perdiera.
  const wrapper = cuerpoDeFuncion(rpcs, 'export async function corregirFechasLote');
  assert.match(wrapper, /p_canal: 'web'/, 'corregirFechasLote declara el canal web');
  // Desde la 038 la RPC encola el aviso a Javi; sin este disparo no sale.
  assert.match(wrapper, /dispararAvisoCorreccion\(\)/, 'corregirFechasLote dispara el aviso a Javi');
  const desde = lotes.indexOf('async function guardarAperturaCorregida');
  const cuerpo = lotes.slice(desde, lotes.indexOf('async function confirmarCorreccion'));
  assert.match(cuerpo, /corregirFechasLote\(/);
  assert.match(cuerpo, /setError\(mensajeApertura\(e\)\)/, 'el error crudo de la RPC no se enseña');
  assert.match(cuerpo, /trasEscritura\(\);/, 'la caché se vacía también en el catch');
  assert.match(cuerpo, /avisoFechasCorregidas\(/);
});

test('la hoja pide motivo, propone el agotamiento y bloquea lo que la RPC rechaza', () => {
  const hoja = leer('../src/pages/lotes/HojaCorregirApertura.tsx');
  assert.match(hoja, /agotamientoSugerido\(/);
  assert.match(hoja, /valorarFechas\(/);
  assert.match(hoja, /motivo\.trim\(\)\.length >= 3/);
  assert.match(hoja, /Se abrió el/);
  assert.match(hoja, /Se agotó el/);
  const ayuda = leer('../src/pages/Ayuda.tsx');
  assert.match(ayuda, /Corregir apertura/);
});

test('el contexto de la hoja ignora los lotes ya corregidos', () => {
  // Sin .is('corregido_por', null) el «otro envase abierto» podría ser una
  // versión antigua de un lote corregido: se propondría un agotamiento
  // contra un lote que ya no cuenta.
  const cuerpo = cuerpoDeFuncion(leer('../src/pages/Lotes.tsx'), 'async function cargarContextoFechas');
  const otros = cuerpo.slice(cuerpo.indexOf('los otros lotes abiertos'));
  assert.match(otros, /\.eq\('estado', 'abierto'\)/);
  assert.match(otros, /\.is\('corregido_por', null\)/, 'los otros abiertos excluyen los corregidos');
});

test('la hoja no deja elegir fechas futuras (la RPC las rechaza)', () => {
  const hoja = leer('../src/pages/lotes/HojaCorregirApertura.tsx');
  const inputs = hoja.match(/<FechaInput\b[^>]*>/g) ?? [];
  assert.equal(inputs.length, 2, 'hay dos fechas: apertura y agotamiento');
  for (const i of inputs) assert.match(i, /max=\{hoy\}/, `falta max={hoy} en ${i}`);
});
