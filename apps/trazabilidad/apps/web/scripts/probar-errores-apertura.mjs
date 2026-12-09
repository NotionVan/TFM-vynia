#!/usr/bin/env node
// Prueba la lógica PURA del aviso de apertura de un envase
// (src/pages/lotes/errores.ts): mensajeApertura y CONSEJO_APERTURA.
//
// Por qué existe: VYNIA-GESTION-PEDIDOS-153891647. Elena reportó «hay
// ingredientes que no me deja abrirlos... la miel M26085A con apertura el 9
// de septiembre no me deja realizarla». La causa está medida contra
// producción, no inferida: el lote es «M 26085 A 1259»
// (ffffffff-ffff-4fff-8fff-000000000012, estado `cerrado`) y de Miel ya hay
// otro abierto, «M26095A», desde el 2026-10-01. `abrir_lote` agota el abierto
// anterior en la misma transacción y se niega si ese se abrió DESPUÉS de la
// fecha pedida — 2026-10-01 > 2026-09-09, así que salta `fecha_incoherente`.
//
// MENSAJE_REAL es el que construye la RPC viva (pg_get_functiondef de
// public.abrir_lote, leído el 15-oct-2026) con esos datos reales.
//
// Mismo patrón que probar-motivo-ilegible.mjs: sin dependencias nuevas,
// `node:test` nativo y `--experimental-strip-types`.

import test from 'node:test';
import assert from 'node:assert/strict';

import { mensajeApertura, CONSEJO_APERTURA } from '../src/pages/lotes/errores.ts';

const MENSAJE_REAL =
  'fecha_incoherente: el lote M26095A que quedaría agotado se abrió el 2026-10-01, ' +
  'posterior a la fecha de apertura pedida (2026-09-09)';

test('el caso de Elena: ni enum, ni fechas ISO, y dice qué hacer', () => {
  const m = mensajeApertura(new Error(MENSAJE_REAL));
  assert.ok(!m.includes('fecha_incoherente'), 'no asoma el nombre del enum');
  assert.ok(!m.includes('2026-10-01') && !m.includes('2026-09-09'), 'no quedan fechas ISO');
  assert.ok(m.includes('01-10-2026'), 'la fecha del otro lote, en DD-MM-YYYY');
  assert.ok(m.includes('09-09-2026'), 'la fecha que pidió ella, en DD-MM-YYYY');
  assert.ok(m.includes('M26095A'), 'nombra el lote que la bloquea');
  assert.ok(m.includes('díselo a Javi'), 'dice qué puede hacer');
  assert.ok(!m.includes('quedaría agotado'), 'sin la jerga del modelo de relevo');
});

test('los consejos solo prometen un botón que existe: «Corregir apertura»', async () => {
  // Hasta el 19-oct-2026 corregir_fechas_lote NO estaba en apps/web/src y los
  // consejos decían «todavía no se puede hacer desde la app». Ahora la hoja
  // existe (HojaCorregirApertura) y los consejos mandan allí. Si alguien quita
  // el botón, este test obliga a quitar también la promesa.
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const lista = readFileSync(fileURLToPath(new URL('../src/pages/lotes/ListaLotes.tsx', import.meta.url)), 'utf8');
  assert.match(lista, />\s*Corregir apertura\s*<\/Button>/, 'el botón existe');
  for (const consejo of Object.values(CONSEJO_APERTURA)) {
    assert.ok(!/todavía no se puede hacer desde la app/.test(consejo), 'consejo obsoleto');
    assert.ok(!/pantalla de correcci/i.test(consejo));
  }
  assert.ok(CONSEJO_APERTURA.fecha_incoherente.includes('«Corregir apertura»'));
  assert.ok(CONSEJO_APERTURA.lote_ya_agotado.includes('«Corregir apertura»'));
});

test('códigos de corregir_fechas_lote: sin enum, con consejo y fechas en DMY', () => {
  const motivo = mensajeApertura(new Error('motivo_obligatorio: una corrección de fechas necesita motivo'));
  assert.ok(!motivo.includes('motivo_obligatorio'));
  assert.ok(motivo.includes('Escribe por qué'));

  const inco = mensajeApertura(
    new Error('fechas_incoherentes: agotamiento (2026-05-01) anterior a la apertura (2026-09-01)'),
  );
  assert.ok(!inco.includes('fechas_incoherentes'));
  assert.ok(inco.includes('01-05-2026') && inco.includes('01-09-2026'));
  assert.ok(!inco.includes('2026-05-01'));
  assert.ok(inco.includes('«Se agotó el»'));

  const sin = mensajeApertura(new Error('fechas_incoherentes: no puede haber agotamiento sin apertura'));
  assert.ok(!sin.includes('fechas_incoherentes') && sin.includes('«Se agotó el»'));

  for (const c of ['lote_corregido', 'lote_anulado']) {
    const m = mensajeApertura(new Error(`${c}: este registro fue corregido; opera sobre la versión vigente`));
    assert.ok(!m.includes(`${c}:`), `${c} asoma`);
  }
});

test('los otros códigos de abrir_lote: prosa sin prefijo y fechas en DMY', () => {
  const ya = mensajeApertura(new Error('lote_ya_abierto: el lote M26095A ya está abierto desde el 2026-10-01'));
  assert.ok(!ya.includes('lote_ya_abierto'));
  assert.ok(ya.includes('01-10-2026'));
  assert.ok(ya.startsWith('El lote'), 'la frase va capitalizada');

  const agotado = mensajeApertura(
    new Error('lote_ya_agotado: el lote M26077B se agotó el 2026-09-30; reabrirlo es una corrección (corregir_fechas_lote)'),
  );
  assert.ok(!agotado.includes('lote_ya_agotado'));
  assert.ok(agotado.includes('30-09-2026'));
  assert.ok(agotado.includes('díselo a Javi'));

  const anulado = mensajeApertura(
    new Error('lote_anulado: el lote M26048A viene de un producto que se quitó del albarán; no se puede abrir'),
  );
  assert.ok(!anulado.includes('lote_anulado'));
  assert.ok(anulado.includes('Entradas'));

  const futura = mensajeApertura(new Error('fecha_futura: no se puede abrir un lote con fecha futura (2026-12-01)'));
  assert.ok(!futura.includes('fecha_futura'));
  assert.ok(futura.includes('01-12-2026'));
});

test('un código que no conocemos pierde el prefijo, no el aviso', () => {
  const m = mensajeApertura(new Error('codigo_nuevo: pasó algo que no habíamos previsto'));
  assert.ok(!m.startsWith('codigo_nuevo'));
  assert.equal(m, 'Pasó algo que no habíamos previsto');
});

test('si la frase de fecha_incoherente cambia, no se pierde el aviso', () => {
  // La reescritura depende de una expresión regular contra el texto de la
  // RPC. Si ese texto cambia, se cae al camino genérico: prosa sin prefijo
  // más el consejo, nunca una cadena vacía.
  const m = mensajeApertura(new Error('fecha_incoherente: otra redacción distinta de la de hoy'));
  assert.ok(!m.includes('fecha_incoherente:'));
  assert.ok(m.includes('díselo a Javi'));
  assert.ok(m.length > 20);
});

test('nunca lanza y nunca deja la pantalla muda', () => {
  for (const entrada of [null, undefined, '', '   ', 0, {}, [], new Error('')]) {
    const m = mensajeApertura(entrada);
    assert.equal(typeof m, 'string');
    assert.ok(m.trim().length > 0, `entrada ${JSON.stringify(entrada)} dejó el aviso vacío`);
  }
});

test('un error de red sin código se enseña tal cual', () => {
  const m = mensajeApertura(new Error('No se pudo guardar. Vuelve a intentarlo; si sigue igual, avisa a Javi.'));
  assert.equal(m, 'No se pudo guardar. Vuelve a intentarlo; si sigue igual, avisa a Javi.');
});

test('Lotes.tsx pinta el aviso con mensajeApertura, no con e.message', async () => {
  // Contrato de cableado: sin esto, volver al `setError(e.message)` de antes
  // no pondría nada en rojo y Elena recibiría otra vez el enum.
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const ruta = fileURLToPath(new URL('../src/pages/Lotes.tsx', import.meta.url));
  const src = readFileSync(ruta, 'utf8');
  assert.match(src, /import \{ mensajeApertura \} from '\.\/lotes\/errores';/);
  assert.match(src, /setError\(mensajeApertura\(e\)\)/);
  // Mirando SOLO el cuerpo de confirmarApertura, no el fichero entero: la
  // pantalla tiene mas escrituras (corregir la caducidad) y cada una elige
  // como habla de sus propios errores. La version ancha de esta asercion
  // («ningun setError(e.message) en Lotes.tsx») se puso en rojo sola el dia
  // que la pantalla gano la correccion de caducidad, sin que el bug del #104
  // hubiera vuelto. Una regla de exclusion se prueba contra lo que debe
  // conservar.
  const desde = src.indexOf('async function confirmarApertura');
  assert.ok(desde !== -1, 'ya no existe confirmarApertura en Lotes.tsx');
  const resto = src.slice(desde);
  const cierre = resto.indexOf('\n  }\n');
  assert.ok(cierre !== -1, 'no encuentro el cierre de confirmarApertura');
  const cuerpoApertura = resto.slice(0, cierre);
  assert.match(cuerpoApertura, /setError\(mensajeApertura\(e\)\)/);
  assert.ok(
    !/setError\(e instanceof Error \? e\.message/.test(cuerpoApertura),
    'confirmarApertura volvió a soltar e.message crudo',
  );
});

test('otro_lote_abierto (036/040): sin enum, con consejo y sin perder el detalle', () => {
  const simple = mensajeApertura(
    new Error('otro_lote_abierto: ya hay otro lote abierto de este ingrediente; agótalo o corrígelo primero'),
  );
  assert.ok(!simple.includes('otro_lote_abierto'));
  assert.ok(simple.startsWith('Ya hay otro lote abierto'));
  assert.ok(simple.includes('díselo a Javi'));
  // La variante de la carrera (038) lleva el lote entre paréntesis.
  const carrera = mensajeApertura(
    new Error('otro_lote_abierto: mientras guardabas quedó abierto otro lote de este ingrediente (M26095A); vuelve a intentarlo'),
  );
  assert.ok(!carrera.includes('otro_lote_abierto'));
  assert.ok(carrera.includes('M26095A'));
});

test('canal_no_permitido (040): no suelta el enum ni el nombre del canal como consejo', () => {
  const m = mensajeApertura(
    new Error('canal_no_permitido: una corrección hecha por una persona desde la web no puede registrarse con otro canal (bot)'),
  );
  assert.ok(!m.includes('canal_no_permitido'));
  assert.ok(m.endsWith(CONSEJO_APERTURA.canal_no_permitido));
  assert.ok(m.includes('díselo a Javi'));
});

test('sin_perfil, perfil_inactivo y sin_tenant tienen consejo propio', () => {
  for (const [codigo, detalle] of [
    ['sin_perfil', 'no se pudo identificar quién hace la operación (ni JWT ni app.perfil_id)'],
    ['perfil_inactivo', 'ese usuario no está activo en este obrador'],
    ['sin_tenant', 'no se pudo determinar el obrador de la petición'],
  ]) {
    assert.ok(CONSEJO_APERTURA[codigo], `${codigo} sin consejo`);
    const m = mensajeApertura(new Error(`${codigo}: ${detalle}`));
    assert.ok(!m.includes(`${codigo}:`), `${codigo} asoma en el aviso`);
    assert.ok(m.includes('díselo a Javi'), `${codigo} no dice qué hacer`);
  }
});

test('«Corregir caducidad» también traduce el error de la RPC, no lo suelta crudo', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const src = readFileSync(fileURLToPath(new URL('../src/pages/Lotes.tsx', import.meta.url)), 'utf8');
  const desde = src.indexOf('async function confirmarCorreccion');
  assert.ok(desde !== -1, 'ya no existe confirmarCorreccion en Lotes.tsx');
  const resto = src.slice(desde);
  const cuerpo = resto.slice(0, resto.indexOf('\n  }\n'));
  assert.match(cuerpo, /setError\(mensajeApertura\(e\)\)/);
  assert.ok(!/setError\(e instanceof Error \? e\.message/.test(cuerpo), 'volvió a soltar e.message crudo');
});

test('un código de la corrección de caducidad se lee sin enum', () => {
  const m = mensajeApertura(new Error('linea_corregida: esa línea ya fue corregida; opera sobre la vigente'));
  assert.equal(m, 'Esa línea ya fue corregida; opera sobre la vigente');
});

test('el comentario de errores.ts no dice que CONSEJO_APERTURA es solo de abrir_lote', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const src = readFileSync(fileURLToPath(new URL('../src/pages/lotes/errores.ts', import.meta.url)), 'utf8');
  assert.ok(!/Los códigos que puede lanzar `abrir_lote`/.test(src));
});

test('otro_lote_abierto: la carrera de abrir_lote (036) y la de corregir_fechas_lote', () => {
  // Textos literales de las RPCs vivas: abrir_lote (20261017160000) añade
  // «y se agotará el que toque»; corregir_fechas_lote (20261017180000) no.
  const carreraAbrir = mensajeApertura(
    new Error(
      'otro_lote_abierto: mientras guardabas quedó abierto otro lote de este ingrediente (M26095A); vuelve a intentarlo y se agotará el que toque',
    ),
  );
  assert.ok(!carreraAbrir.includes('otro_lote_abierto'), 'no asoma el enum');
  assert.ok(carreraAbrir.startsWith('Mientras guardabas'));
  assert.ok(carreraAbrir.includes('M26095A') && carreraAbrir.includes('se agotará el que toque'));
  assert.ok(carreraAbrir.includes(CONSEJO_APERTURA.otro_lote_abierto), 'lleva el consejo');

  const carreraCorregir = mensajeApertura(
    new Error('otro_lote_abierto: mientras guardabas quedó abierto otro lote de este ingrediente (M26095A); vuelve a intentarlo'),
  );
  assert.ok(!carreraCorregir.includes('otro_lote_abierto'));
  assert.ok(carreraCorregir.includes('M26095A') && carreraCorregir.includes(CONSEJO_APERTURA.otro_lote_abierto));

  // Y la variante sin carrera, la de siempre.
  const ya = mensajeApertura(new Error('otro_lote_abierto: ya hay otro lote abierto de este ingrediente; agótalo o corrígelo primero'));
  assert.ok(!ya.includes('otro_lote_abierto') && ya.includes(CONSEJO_APERTURA.otro_lote_abierto));
});

test('canal_no_permitido: la redacción «una operación…» (040) y la de «una corrección…»', () => {
  const nueva = mensajeApertura(
    new Error('canal_no_permitido: una operación hecha por una persona desde la web no puede registrarse con otro canal (bot)'),
  );
  assert.ok(!nueva.includes('canal_no_permitido'));
  assert.ok(nueva.startsWith('Una operación hecha por una persona desde la web'));
  assert.ok(nueva.includes('(bot)') && nueva.endsWith(CONSEJO_APERTURA.canal_no_permitido));

  const vieja = mensajeApertura(
    new Error('canal_no_permitido: una corrección hecha por una persona desde la web no puede registrarse con otro canal (bot)'),
  );
  assert.ok(!vieja.includes('canal_no_permitido') && vieja.endsWith(CONSEJO_APERTURA.canal_no_permitido));
});

// 041: los códigos nuevos de las validaciones de fechas de lote. La RPC ya
// escribe las fechas en DD-MM-YYYY (revisión de Rosi); el caso con fechas ISO se
// conserva porque `fechasEnDMY` las sigue convirtiendo (mensajes de otras RPC).
test('041: lote_solapado y apertura_anterior_albaran llevan consejo y fechas en DD-MM-YYYY', () => {
  const solapado = mensajeApertura(new Error(
    'lote_solapado: de este ingrediente el lote X1 estuvo en uso del 10-06-2026 al 20-06-2026; ' +
    'las fechas que has puesto (desde el 15-06-2026 y sigue abierto) coinciden con las suyas'));
  assert.match(solapado, /X1/);
  assert.match(solapado, /10-06-2026/);
  assert.doesNotMatch(solapado, /\d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(solapado, /al hoy/);
  assert.match(solapado, /otro envase|díselo a Javi/);

  const albaran = mensajeApertura(new Error(
    'apertura_anterior_albaran: el lote no puede abrirse el 30-05-2026 porque el albarán es del 01-06-2026 (no se puede usar antes de recibirlo)'));
  assert.match(albaran, /30-05-2026/);
  assert.doesNotMatch(albaran, /\d{4}-\d{2}-\d{2}/);
  assert.ok(CONSEJO_APERTURA.lote_solapado && CONSEJO_APERTURA.apertura_anterior_albaran);

  // Lo que mande una RPC con fechas ISO sigue saliendo en DD-MM-YYYY.
  const iso = mensajeApertura(new Error(
    'apertura_anterior_albaran: el lote no puede abrirse el 2026-05-30 porque el albarán es del 2026-06-01 (no se puede usar antes de recibirlo)'));
  assert.match(iso, /30-05-2026/);
  assert.doesNotMatch(iso, /\d{4}-\d{2}-\d{2}/);
});

// 041 (B1): corregir la fecha de un albarán a después de la apertura de uno de
// sus lotes, o a una fecha futura, también sale con consejo y sin ISO.
test('041: la fecha del albarán (corregir_cabecera_recepcion) usa los mismos códigos', () => {
  const cabecera = mensajeApertura(new Error(
    'apertura_anterior_albaran: el albarán no puede pasar al 16-06-2026 porque el lote T1 de ese albarán se abrió el 15-06-2026 (un lote no se puede usar antes de recibirlo)'));
  assert.match(cabecera, /T1/);
  assert.match(cabecera, /16-06-2026/);
  assert.doesNotMatch(cabecera, /\d{4}-\d{2}-\d{2}/);
  const futura = mensajeApertura(new Error(
    'fecha_futura: la fecha de un albarán no puede ser futura (24-10-2026)'));
  assert.match(futura, /24-10-2026/);
  assert.match(futura, /hoy o una anterior/);
});
