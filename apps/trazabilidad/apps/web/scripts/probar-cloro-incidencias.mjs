#!/usr/bin/env node
// 046 (hora de la toma + examen organoléptico) y 047 (incidencias del obrador):
// lógica pura de las dos pantallas + cableado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { horaCorta, etiquetaExamen, textoToma, errorDeToma, EXAMENES } from '../src/pages/controles/cloro.ts';
import { vigentes, ordenar, versionesPrevias, resumen, errorDeIncidencia } from '../src/pages/incidencias/logica.ts';

const leer = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// ---------- 046 ----------
test('horaCorta: quita los segundos de Postgres y no inventa nada', () => {
  assert.equal(horaCorta('09:30:00'), '09:30');
  assert.equal(horaCorta('9:05'), '09:05');
  assert.equal(horaCorta(null), null);
  assert.equal(horaCorta(''), null);
  assert.equal(horaCorta('basura'), null);
});

test('textoToma: solo habla de lo que está anotado; sin datos es null (no «—»)', () => {
  assert.equal(textoToma('09:30:00', 'conforme'), 'toma a las 09:30 · examen organoléptico: conforme');
  assert.equal(textoToma('09:30:00', null), 'toma a las 09:30');
  assert.equal(textoToma(null, 'no_conforme'), 'examen organoléptico: NO conforme');
  assert.equal(textoToma(null, null), null);
  assert.equal(etiquetaExamen('otro'), null);
});

test('EXAMENES: exactamente conforme / no conforme', () => {
  assert.deepEqual(EXAMENES.map((e) => e.valor), ['conforme', 'no_conforme']);
});

test('errorDeToma: sin cloro no hay dónde colgar la hora ni el examen', () => {
  assert.match(errorDeToma({ hayCloro: false, hora: '09:30', examen: '', observaciones: '' }), /cloro/);
  assert.match(errorDeToma({ hayCloro: false, hora: '', examen: 'conforme', observaciones: '' }), /cloro/);
  assert.equal(errorDeToma({ hayCloro: false, hora: '', examen: '', observaciones: '' }), null);
  assert.equal(errorDeToma({ hayCloro: true, hora: '09:30', examen: 'conforme', observaciones: '' }), null);
});

test('errorDeToma: no conforme exige describirlo; hora mal formada se rechaza', () => {
  assert.match(errorDeToma({ hayCloro: true, hora: '', examen: 'no_conforme', observaciones: '  ' }), /Observaciones/);
  assert.equal(errorDeToma({ hayCloro: true, hora: '', examen: 'no_conforme', observaciones: 'turbia' }), null);
  assert.match(errorDeToma({ hayCloro: true, hora: '9h', examen: '', observaciones: '' }), /hora/i);
});

// ---------- 047 ----------
const f = (id, fecha, extra = {}) => ({
  id, fecha, descripcion: 'x', hora_resolucion: null, afecto_apertura: false,
  registrado_en: `${fecha}T10:00:00Z`, corrige_a: null, motivo_correccion: null, ...extra,
});

test('vigentes: una incidencia corregida solo cuenta en su última versión', () => {
  const a = f('a', '2026-10-27');
  const a2 = f('a2', '2026-10-27', { corrige_a: 'a', motivo_correccion: 'hora', hora_resolucion: '18:00:00' });
  const b = f('b', '2026-10-28');
  assert.deepEqual(vigentes([a, a2, b]).map((r) => r.id), ['a2', 'b']);
  assert.equal(versionesPrevias([a, a2, b]).get('a2').id, 'a');
  assert.equal(versionesPrevias([a, a2, b]).has('b'), false);
});

test('ordenar: más reciente primero; el mismo día, la última anotada primero', () => {
  const x = f('x', '2026-10-27', { registrado_en: '2026-10-27T09:00:00Z' });
  const y = f('y', '2026-10-27', { registrado_en: '2026-10-27T15:00:00Z' });
  const z = f('z', '2026-11-02');
  assert.deepEqual(ordenar([x, z, y]).map((r) => r.id), ['z', 'y', 'x']);
});

test('resumen: cuenta sin resolver y las que afectaron a la apertura', () => {
  const r = resumen([
    f('1', '2026-10-27', { hora_resolucion: '18:00:00', afecto_apertura: true }),
    f('2', '2026-10-28'),
    f('3', '2026-10-29', { hora_resolucion: '10:00:00' }),
  ]);
  assert.deepEqual(r, { total: 3, sinResolver: 1, afectaronApertura: 1 });
});

test('errorDeIncidencia: descripción y sí/no obligatorios, hora opcional pero válida', () => {
  assert.match(errorDeIncidencia({ descripcion: ' ', afecto: 'si', hora: '' }), /qué pasó/i);
  assert.match(errorDeIncidencia({ descripcion: 'fusible', afecto: '', hora: '' }), /apertura/);
  assert.match(errorDeIncidencia({ descripcion: 'fusible', afecto: 'no', hora: '6pm' }), /hora/i);
  assert.match(errorDeIncidencia({ descripcion: 'x'.repeat(2001), afecto: 'no', hora: '' }), /larga/);
  assert.equal(errorDeIncidencia({ descripcion: 'fusible', afecto: 'si', hora: '18:00' }), null);
  assert.equal(errorDeIncidencia({ descripcion: 'fusible', afecto: 'no', hora: '' }), null);
});

// ---------- cableado ----------
test('cableado: ruta, sección, icono y RPCs de incidencias; ninguna escritura directa', () => {
  assert.match(leer('../src/App.tsx'), /path="incidencias"/);
  assert.match(leer('../src/constants/secciones.ts'), /clave: 'incidencias', ruta: '\/incidencias'/);
  assert.match(leer('../src/components/Layout.tsx'), /incidencias: I\./);
  const rpcs = leer('../src/lib/rpcs.ts');
  for (const fn of ['registrar_incidencia', 'resolver_incidencia', 'corregir_incidencia']) assert.match(rpcs, new RegExp(`escritura\\('${fn}'`));
  const pagina = leer('../src/pages/Incidencias.tsx');
  assert.doesNotMatch(pagina, /\.insert\(|\.update\(|\.delete\(|\.upsert\(/, 'la pantalla no escribe en la tabla: solo por RPC');
});

test('cableado: registrar/corregir cloro mandan hora y examen a la RPC', () => {
  const rpcs = leer('../src/lib/rpcs.ts');
  assert.match(rpcs, /p_hora_toma/);
  assert.match(rpcs, /p_examen_organoleptico/);
  assert.match(leer('../src/pages/Controles.tsx'), /type="time"/);
});
