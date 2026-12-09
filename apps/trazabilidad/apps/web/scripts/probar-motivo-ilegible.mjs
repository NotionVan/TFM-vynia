#!/usr/bin/env node
// Prueba la lógica PURA del aviso de «no se pudo leer» de Entradas
// (src/pages/recepciones/tipos.ts): MOTIVO_ILEGIBLE y explicacionRechazo.
//
// Por qué existe: VYNIA-GESTION-PEDIDOS-1F. Elena subió un ticket de
// Mercadona como albarán y la pantalla le dijo «La app no ha podido leer
// ningún producto de este documento (tipo_incorrecto)». Dos cosas mal: el
// nombre del enum suelto entre paréntesis (que no es de nadie, misma razón
// que ETIQUETA_TIPO), y que la app SÍ había leído el documento y SÍ sabía
// por qué lo rechazaba — la frase estaba en `campos_no_reconocidos` y se
// tiraba. El payload de `rechazo_real` es el de producción, tal cual
// (recepción d78e9c84…, 2026-10-01T16:10:37Z, prompt-albaran.v1).
//
// Mismo patrón que probar-consulta.mjs: sin dependencias nuevas, `node:test`
// nativo y `--experimental-strip-types` para importar el .ts directamente
// (tipos.ts es puro; su único import es `import type`, que strip-types quita).

import test from 'node:test';
import assert from 'node:assert/strict';

import { MOTIVO_ILEGIBLE, explicacionRechazo } from '../src/pages/recepciones/tipos.ts';

// Copiado de produccion: extraccion_bruta de la recepcion que disparo el /fallo.
const rechazo_real = {
  extraccion: {
    lineas: [],
    ilegible: true,
    schema_version: 'albaran.v0',
    tipo_documento: 'albaran',
    motivo_ilegible: 'tipo_incorrecto',
    campos_no_reconocidos: [
      {
        zona: 'desconocida',
        texto:
          'MERCADONA, S.A. A-46103834 - Factura simplificada de ticket de compra, no es un albarán de proveedor',
      },
    ],
  },
  metadatos: { modelo: 'claude-opus-4-8', valida: true, intentos: 1 },
};

test('los cinco motivos del esquema tienen frase en lenguaje de obrador', () => {
  // comunes.v0.json: borrosa | recortada | iluminacion | tipo_incorrecto | otro | null
  for (const motivo of ['borrosa', 'recortada', 'iluminacion', 'tipo_incorrecto', 'otro']) {
    const frase = MOTIVO_ILEGIBLE[motivo];
    assert.equal(typeof frase, 'string', `falta la frase de ${motivo}`);
    assert.ok(frase.length > 0);
    // Lo que no puede pasar es que se cuele el identificador: ni la etiqueta
    // pelada ni nada con guion bajo. («borrosa» aparte: ahí el nombre del enum
    // ES una palabra española normal, y la primera versión de este test la
    // suspendió por eso — la regla buena es «no parezca un identificador», no
    // «no contenga esas letras».)
    assert.notEqual(frase, motivo, `la frase de ${motivo} es el nombre del enum pelado`);
    assert.ok(!frase.includes('_'), `la frase de ${motivo} parece un identificador`);
    assert.ok(/^[A-ZÁÉÍÓÚÑ].*\.$/.test(frase), `la frase de ${motivo} no es una frase`);
  }
});

test('tipo_incorrecto no dice «no se pudo leer»: dice que no es un albaran', () => {
  const frase = MOTIVO_ILEGIBLE.tipo_incorrecto;
  assert.ok(frase.toLowerCase().includes('albarán'));
  assert.ok(!frase.toLowerCase().includes('no ha podido leer'));
});

test('explicacionRechazo saca la frase del modelo del caso real', () => {
  assert.equal(
    explicacionRechazo(rechazo_real),
    'MERCADONA, S.A. A-46103834 - Factura simplificada de ticket de compra, no es un albarán de proveedor',
  );
});

test('explicacionRechazo es null cuando no hay nada que contar', () => {
  assert.equal(explicacionRechazo(null), null);
  assert.equal(explicacionRechazo(undefined), null);
  assert.equal(explicacionRechazo({}), null);
  assert.equal(explicacionRechazo({ extraccion: {} }), null);
  assert.equal(explicacionRechazo({ extraccion: { campos_no_reconocidos: null } }), null);
  assert.equal(explicacionRechazo({ extraccion: { campos_no_reconocidos: [] } }), null);
});

test('explicacionRechazo aguanta basura sin lanzar', () => {
  // La extraccion la escribe un modelo: el campo puede venir con formas raras.
  assert.equal(explicacionRechazo({ extraccion: { campos_no_reconocidos: [{}] } }), null);
  assert.equal(
    explicacionRechazo({ extraccion: { campos_no_reconocidos: [{ texto: '   ' }, { texto: 'vale' }] } }),
    'vale',
  );
  assert.equal(explicacionRechazo({ extraccion: { campos_no_reconocidos: [{ texto: null }] } }), null);
  assert.equal(
    explicacionRechazo({ extraccion: { campos_no_reconocidos: [{ texto: 42 }, { texto: 'bien' }] } }),
    'bien',
  );
  assert.equal(explicacionRechazo({ extraccion: { campos_no_reconocidos: 'no es un array' } }), null);
});

test('una explicacion larguisima se recorta, no se vuelca entera', () => {
  const larga = 'x'.repeat(400);
  const salida = explicacionRechazo({ extraccion: { campos_no_reconocidos: [{ texto: larga }] } });
  assert.equal(salida.length, 161); // 160 + el caracter de elision
  assert.ok(salida.endsWith('…'));
});
