#!/usr/bin/env node
// Prueba la lógica PURA de las tres peticiones de Elena del 15-oct-2026
// sobre la pantalla de Lotes y la de Entradas:
//
//   · caducidadAntesDeEntrada / avisoCaducidadAntesDeEntrada (src/lib/fecha.ts)
//     VYNIA-GESTION-PEDIDOS-1J — «necesito que salga un aviso cuando al hacer
//     alguna entrada de ingredientes de proveedores, ponga una fecha de
//     caducidad anterior a la fecha de entrada».
//
//   · sinAcentos / ingredientesQueCasan (src/pages/lotes/tipos.ts)
//     Sentry 153893638 — «en lotes, necesito que se pueda buscar además de
//     por número de lote por nombre de ingrediente».
//
// Los datos no son inventados: los cinco casos de caducidad y los nombres de
// ingrediente están COPIADOS de producción (Supabase xxxxxxxxxxxxxxxxxxxx,
// medido el 16-oct-2026). Es lo que hace que estas pruebas digan algo: la
// regla se comprueba contra las erratas que Elena ya tiene guardadas.
//
// Mismo patrón que probar-motivo-ilegible.mjs: sin dependencias nuevas,
// `node:test` nativo y `--experimental-strip-types` para importar los .ts
// directamente (los dos módulos son puros).

import test from 'node:test';
import assert from 'node:assert/strict';

import { avisoCaducidadAntesDeEntrada, caducidadAntesDeEntrada } from '../src/lib/fecha.ts';
import {
  ingredientesQueCasan,
  recorteLotes,
  sinAcentos,
  TOPE_LOTES_POR_INGREDIENTE,
} from '../src/pages/lotes/tipos.ts';

// Los 4 lotes que el 16-oct-2026 caducaban antes de entrar Y se ven en la
// pantalla de Lotes, tal cual están en la BD. El primero es una errata de año
// evidente; el del almidón lo delata su propio nº de lote («07/2027»), que es
// exactamente el caso que describe Elena.
//
// La consulta cruda daba 5. El quinto —miel «220726», caducidad 2026-03-10,
// entrada 2026-09-08— tiene la línea ANULADA desde el 15-oct, y tanto Lotes
// como esta pantalla filtran `anulada_en is null`: nunca se vería. Se midió
// sin el filtro que usa el consumidor y salió uno de más; queda escrito aquí
// para que la próxima medición no repita el atajo.
const REALES = [
  { ing: 'Azúcar blanco', lote: 'L23816', caducidad: '2026-01-01', entrada: '2026-09-29' },
  { ing: 'Almidón de maiz', lote: '07/2027', caducidad: '2026-07-22', entrada: '2026-08-10' },
  { ing: 'Copos de avena', lote: 'L260531', caducidad: '2026-05-31', entrada: '2026-06-17' },
  { ing: 'Limón', lote: 'C01003 024126', caducidad: '2026-08-29', entrada: '2026-08-31' },
];

test('los 4 casos reales de producción se avisan, incluido el que solo falla por 2 días', () => {
  for (const c of REALES) {
    assert.equal(caducidadAntesDeEntrada(c.caducidad, c.entrada), true, `${c.ing} ${c.lote}`);
    assert.match(avisoCaducidadAntesDeEntrada(c.caducidad, c.entrada) ?? '', /Comprueba el mes y el año/);
  }
});

test('el aviso nombra la fecha de entrada en DD-MM-YYYY, como el resto de la app', () => {
  // Que diga CONTRA QUÉ choca es la mitad del aviso: sin la fecha de entrada
  // delante, «caduca antes de entrar» no dice qué hay que comprobar.
  assert.equal(
    avisoCaducidadAntesDeEntrada('2026-07-22', '2026-08-10'),
    'Caduca antes de entrar en el obrador (entró el 10-08-2026). Comprueba el mes y el año.',
  );
});

test('lo normal NO avisa: caducidad posterior, el mismo día, o el año ya corregido', () => {
  assert.equal(caducidadAntesDeEntrada('2027-07-22', '2026-08-10'), false); // el almidón, ya arreglado
  assert.equal(caducidadAntesDeEntrada('2026-08-10', '2026-08-10'), false); // mismo día: no es anterior
  assert.equal(caducidadAntesDeEntrada('2026-12-31', '2026-01-01'), false);
  assert.equal(avisoCaducidadAntesDeEntrada('2027-07-22', '2026-08-10'), null);
});

test('sin fecha de entrada no se inventa un aviso', () => {
  // 128 de las 385 líneas de producción no tienen fecha de recepción. Avisar
  // ahí sería ruido sobre un dato que no existe, y el ruido se aprende a
  // ignorar justo antes de que llegue el aviso que importa.
  for (const entrada of [null, undefined, '']) {
    assert.equal(caducidadAntesDeEntrada('2026-01-01', entrada), false);
    assert.equal(avisoCaducidadAntesDeEntrada('2026-01-01', entrada), null);
  }
  for (const cad of [null, undefined, '']) {
    assert.equal(caducidadAntesDeEntrada(cad, '2026-09-29'), false);
  }
});

test('una fecha con otro formato no dispara el aviso', () => {
  // Guard defensivo, no un caso que ocurra hoy: FechaInput solo llama a
  // onChange desde el blur (con ISO ya parseado o null) y desde el
  // calendario, así que un '2026-0' no sale de su estado interno. Pero la
  // función es pública y las dos pantallas le pasan fechas que vienen de la
  // BD; comparar cadenas con otro formato daría avisos al azar.
  assert.equal(caducidadAntesDeEntrada('2026-0', '2026-09-29'), false);
  assert.equal(caducidadAntesDeEntrada('26-01-01', '2026-09-29'), false);
  assert.equal(caducidadAntesDeEntrada('2026-01-01', '29-09-2026'), false);
});

// --- Buscar por nombre de ingrediente --------------------------------------

// Nombres REALES del catálogo (los 14 primeros con acentos, 16-oct-2026).
// Ojo al par «Almidón de maiz» / «Almidón de maíz»: existe de verdad, con y
// sin tilde en la i. Es el motivo de que la búsqueda no pueda ser literal.
const CATALOGO = [
  'Ácido cítrico',
  'Almidón de maiz',
  'Almidón de maíz',
  'Almidón de patata',
  'Almidón de tapioca',
  'Anís del mono',
  'Azúcar blanco',
  'Azúcar de coco',
  'Azúcar glass',
  'Azúcar invertido',
  'Azúcar moreno',
  'Decoración mamá',
  'Decoración San Valentín',
  'Fécula de patata',
].map((nombre, i) => ({ id: `i${i}`, nombre }));

const nombres = (texto) => ingredientesQueCasan(CATALOGO, texto).map((i) => i.nombre);

test('sinAcentos deja lo que de verdad se teclea', () => {
  assert.equal(sinAcentos('Azúcar'), 'azucar');
  assert.equal(sinAcentos('Limón'), 'limon');
  assert.equal(sinAcentos('  Ácido CÍTRICO '), 'acido citrico');
  assert.equal(sinAcentos('mañana'), 'manana');
});

test('se busca sin acentos: «azucar» encuentra los cinco Azúcar', () => {
  assert.deepEqual(nombres('azucar'), [
    'Azúcar blanco',
    'Azúcar de coco',
    'Azúcar glass',
    'Azúcar invertido',
    'Azúcar moreno',
  ]);
});

test('y con acentos también, que es como lo escribiría quien los pone', () => {
  assert.deepEqual(nombres('azúcar moreno'), ['Azúcar moreno']);
});

test('el duplicado real del catálogo sale entero con una sola búsqueda', () => {
  // «Almidón de maiz» y «Almidón de maíz» son dos fichas distintas en
  // producción. Buscar literal daría una; sin acentos salen las dos, que es
  // lo que Elena necesita para encontrar su envase.
  assert.deepEqual(nombres('almidon de maiz'), ['Almidón de maiz', 'Almidón de maíz']);
});

test('todas las palabras, en cualquier orden', () => {
  assert.deepEqual(nombres('patata almidon'), ['Almidón de patata']);
  assert.deepEqual(nombres('almidon patata'), ['Almidón de patata']);
});

test('exigir TODAS las palabras evita que una preposición devuelva medio catálogo', () => {
  // Con «cualquiera» en vez de «todas», «azucar de coco» arrastraría los
  // cinco Azúcar, los cuatro Almidón «de» algo y la Fécula de patata.
  assert.deepEqual(nombres('azucar de coco'), ['Azúcar de coco']);
});

test('buscar nada no devuelve todo', () => {
  assert.deepEqual(nombres(''), []);
  assert.deepEqual(nombres('   '), []);
});

test('lo que no está, no está', () => {
  assert.deepEqual(nombres('harina de centeno'), []);
});

test('el recorte de la lista corta donde dice y avisa solo cuando sobra', () => {
  // El test viejo era `typeof === 'number' && > 0`: con el tope puesto a 1 la
  // suite seguía en verde y la lista de Elena se habría truncado a un lote
  // en silencio. Ahora se prueba el comportamiento, con el tope real.
  const n = TOPE_LOTES_POR_INGREDIENTE;
  const lotes = (cuantos) => Array.from({ length: cuantos }, (_, i) => ({ id: `l${i}` }));

  const justos = recorteLotes(lotes(n));
  assert.equal(justos.visibles.length, n);
  assert.equal(justos.hayMas, false, 'exactamente el tope no es «hay más»');

  const uno_mas = recorteLotes(lotes(n + 1));
  assert.equal(uno_mas.visibles.length, n);
  assert.equal(uno_mas.hayMas, true);

  const pocos = recorteLotes(lotes(3));
  assert.equal(pocos.visibles.length, 3);
  assert.equal(pocos.hayMas, false);

  assert.deepEqual(recorteLotes([]), { visibles: [], hayMas: false });
  // Y conserva el orden que trae la consulta (el que antes caduca primero).
  assert.deepEqual(recorteLotes(lotes(3)).visibles.map((l) => l.id), ['l0', 'l1', 'l2']);
});

test('el tope es el de la pantalla, no uno cualquiera', () => {
  // Si alguien lo baja «para probar» y se lo deja puesto, esto lo caza.
  assert.equal(TOPE_LOTES_POR_INGREDIENTE, 100);
});
