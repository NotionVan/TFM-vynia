#!/usr/bin/env node
// Prueba la parte PURA de VYNIA-GESTION-PEDIDOS-153894762 y el cableado de
// las dos causas, que no tienen lógica pura propia.
//
// Reporte de Elena: «en lotes hay ingredientes que aún no están abiertos y
// no aparecen en el listado, solo aparecen al buscarlos y ahí no me deja
// darle apertura».
//
// (A) El listado pedía `.limit(100)` ordenado por `creado_en` desc. Medido el
//     15-oct-2026 contra producción: 245 lotes vivos, 145 fuera del corte y
//     117 de esos SIN ABRIR. No era un borde: era la mayoría de lo que ella
//     viene a abrir.
// (B) La ficha de un lote encontrado por búsqueda no ofrecía ninguna acción.
//     El `NodoLote` que devuelve la búsqueda no trae `estado`, así que para
//     saber si se puede abrir se deriva de las dos fechas — correspondencia
//     medida sobre las 247 filas vivas, ver estadoDeLasFechas.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { estadoDeLasFechas } from '../src/pages/lotes/tipos.ts';

const leer = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('estadoDeLasFechas: los tres casos reales de producción', () => {
  // 202/202 de los cerrados tienen las dos fechas a null.
  assert.equal(estadoDeLasFechas(null, null), 'cerrado');
  // 34/34 de los abiertos tienen apertura y no agotamiento.
  assert.equal(estadoDeLasFechas('2026-10-01', null), 'abierto');
  // 11/11 de los agotados tienen agotamiento.
  assert.equal(estadoDeLasFechas('2026-09-09', '2026-10-01'), 'agotado');
});

test('estadoDeLasFechas: agotado manda sobre abierto', () => {
  // Un lote agotado SIEMPRE tuvo apertura. Si se mirara la apertura primero,
  // saldría «abierto» y la ficha ofrecería abrir un envase ya gastado.
  assert.equal(estadoDeLasFechas('2026-01-01', '2026-02-01'), 'agotado');
  assert.notEqual(estadoDeLasFechas('2026-01-01', '2026-02-01'), 'abierto');
});

test('estadoDeLasFechas: solo «cerrado» habilita el botón de abrir', () => {
  const abribles = [
    [null, null],
    ['2026-10-01', null],
    [null, '2026-10-01'],
    ['2026-09-09', '2026-10-01'],
  ].filter(([a, g]) => estadoDeLasFechas(a, g) === 'cerrado');
  assert.equal(abribles.length, 1, 'solo el que no tiene ninguna fecha');
});

test('(A) el listado ya no se corta en 100 en silencio', () => {
  const src = leer('../src/pages/Lotes.tsx');
  assert.match(src, /const LIMITE_LOTES = \d{3,}/, 'el tope es una constante con nombre');
  assert.ok(!/\.limit\(100\)/.test(src), 'ya no pide 100 a pelo');
  assert.match(src, /\.limit\(LIMITE_LOTES\)/);
  const limite = Number(/const LIMITE_LOTES = (\d+)/.exec(src)[1]);
  assert.ok(limite >= 300, `el tope (${limite}) tiene que cubrir los 245 lotes vivos con margen`);
  // Lo que de verdad falló fue el SILENCIO: la lista se recortaba y la
  // pantalla no lo decía de forma accionable.
  assert.match(src, /lotes\.length >= LIMITE_LOTES/, 'avisa cuando la lista llega al tope');
  assert.ok(!/Se listan los 100 lotes más recientes/.test(src), 'fuera el texto viejo, que ya era falso');
});

test('(A) si el tope vuelve a quedarse corto, sobreviven los que faltan por abrir', () => {
  const src = leer('../src/pages/Lotes.tsx');
  const i = src.indexOf(".order('estado'");
  const j = src.indexOf(".order('creado_en'");
  assert.ok(i !== -1, 'ordena por estado');
  assert.ok(i < j, 'el estado ordena ANTES que la fecha de alta');
  // Ojo al medir: se compara SOLO la llamada de `estado`. La primera versión
  // de este test miraba 120 caracteres desde ahí y se colaba dentro del
  // `.order('creado_en', { ascending: false })` de la línea siguiente, así
  // que daba verde aunque el estado fuera ascendente — mutación M6, que
  // sobrevivió.
  const lineaEstado = /\.order\('estado',\s*\{[^}]*\}\)/.exec(src)[0];
  assert.match(lineaEstado, /ascending:\s*false/, "descendente: 'cerrado' antes que 'agotado'");
  assert.ok(!/ascending:\s*true/.test(lineaEstado));
});

test('(B) desde un resultado de búsqueda se puede abrir', () => {
  const src = leer('../src/pages/Lotes.tsx');
  assert.match(src, /function Resultado\(\{\s*r,\s*onAbrir,/, 'la ficha acepta la acción');
  assert.match(src, /estadoDeLasFechas\(d\.fecha_apertura, d\.fecha_agotamiento\) === 'cerrado'/);
  assert.match(src, /Marcar apertura/);
  assert.match(src, /<Resultado\s+key=\{i\}\s+r=\{r\}\s+noAbribles=\{noAbribles\}\s+anulados=\{anulados\}\s+(?:onCorregirApertura=\{[^\n]*\}\s+)?onAbrir=/, 'y está cableada');
  assert.match(src, /setAbriendoBuscado/);
});

test('(B) la apertura sigue teniendo UN solo camino de escritura', () => {
  const src = leer('../src/pages/Lotes.tsx');
  // Si la ficha llamara a abrirLote por su cuenta, se duplicaría el manejo de
  // errores y el refresco. Solo confirmarApertura puede llamarla.
  const llamadas = src.match(/await abrirLote\(/g) ?? [];
  assert.equal(llamadas.length, 1, 'abrirLote se llama en un único sitio');
  assert.match(src, /async function confirmarApertura\(l: LoteAbrible\)/);
});

test('(B) tras abrir desde la búsqueda, el resultado se vuelve a pedir', () => {
  const src = leer('../src/pages/Lotes.tsx');
  // Sin esto la ficha se quedaría diciendo «abierto —» después de abrirlo.
  assert.match(src, /relanzarBusqueda\(\)/);
  assert.match(src, /if \(consulta\.trim\(\) !== ''\) await relanzarBusqueda\(\)/);
});

test('la hoja de apertura es la MISMA en la lista y en la búsqueda', () => {
  const lista = leer('../src/pages/lotes/ListaLotes.tsx');
  const pagina = leer('../src/pages/Lotes.tsx');
  assert.match(lista, /<HojaApertura/, 'la lista usa la compartida');
  assert.match(pagina, /<HojaApertura/, 'y la búsqueda también');
  // Lo que esto protege es que no haya DOS formularios de apertura que luego
  // diverjan, no que ListaLotes no pueda montar ninguna hoja: desde el PR #106
  // monta la de «Corregir caducidad», que es otra cosa. Se buscan las dos
  // marcas del formulario que se saco de aqui.
  assert.ok(
    !/titulo="Marcar apertura"/.test(lista),
    'ListaLotes ha vuelto a montar su propia hoja de apertura',
  );
  assert.ok(
    !/label="Fecha de apertura"/.test(lista),
    'el formulario de apertura ha vuelto a ListaLotes con otro titulo',
  );
});

test('idsLotesNoAbribles: corregidos y anulados fuera, vigentes dentro', async () => {
  const { idsLotesNoAbribles } = await import('../src/pages/lotes/tipos.ts');
  const ids = idsLotesNoAbribles([
    { id: 'vigente', corregido_por: null, recepcion_lineas: { anulada_en: null } },
    { id: 'corregido', corregido_por: 'otro', recepcion_lineas: { anulada_en: null } },
    { id: 'anulado', corregido_por: null, recepcion_lineas: { anulada_en: '2026-10-01T10:00:00Z' } },
    { id: 'sin-linea', corregido_por: null, recepcion_lineas: null },
  ]);
  assert.deepEqual([...ids].sort(), ['anulado', 'corregido']);
  assert.equal(idsLotesNoAbribles([]).size, 0);
});

test('la búsqueda no ofrece «Marcar apertura» sobre lotes corregidos o anulados', () => {
  const src = leer('../src/pages/Lotes.tsx');
  // El filtro tiene que estar en la condición de CADA botón de la ficha: un
  // regex sobre todo el fichero acertaba con que solo uno de los dos lo
  // llevara. Cada trozo va desde la apertura del bloque hasta el texto de su
  // botón, así que lo que se comprueba es la condición que lo gobierna.
  const FILTRO = '!noAbribles?.has(d.lote_id)';
  for (const [abre, boton] of [
    ['{onAbrir &&', 'Marcar apertura'],
    ['{onCorregirApertura && ', 'Corregir apertura'],
  ]) {
    const desde = src.indexOf(abre);
    assert.ok(desde >= 0, `no se encuentra el bloque ${abre}`);
    const hasta = src.indexOf(boton, desde);
    assert.ok(hasta > desde, `no se encuentra «${boton}» tras ${abre}`);
    assert.ok(src.slice(desde, hasta).includes(FILTRO), `«${boton}» ya no está filtrado por noAbribles`);
  }
  assert.match(src, /noAbribles=\{noAbribles\}/);
  assert.match(src, /setNoAbribles\(/);
});

test('el comentario del orden de la lista ya no dice 100', () => {
  const src = leer('../src/pages/Lotes.tsx');
  assert.ok(!/sigue trayendo los 100 más recientes/.test(src));
});
