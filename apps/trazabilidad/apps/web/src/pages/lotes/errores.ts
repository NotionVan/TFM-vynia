// El aviso que ve Elena cuando no se puede marcar la apertura de un envase
// (src/pages/Lotes.tsx, confirmarApertura).
//
// Por qué existe: VYNIA-GESTION-PEDIDOS-153891647. Elena reportó «hay
// ingredientes que no me deja abrirlos, revisa los errores. Por ejemplo, la
// miel M26085A con apertura el 9 de septiembre no me deja realizarla». Lo que
// le salía era el texto crudo de la RPC:
//
//   fecha_incoherente: el lote M26095A que quedaría agotado se abrió el
//   2026-10-01, posterior a la fecha de apertura pedida (2026-09-09)
//
// Tres cosas mal, las mismas que en VYNIA-GESTION-PEDIDOS-1F: el nombre del
// enum suelto delante (que no es de nadie), las fechas en ISO cuando toda la
// app las escribe DD-MM-YYYY, y ninguna pista de qué puede hacer ella.
//
// `mensajeUtil` (lib/rpcs.ts) deja pasar entero el `codigo: prosa` a propósito
// — hay código que comprueba el prefijo (LineasPendientes.tsx mira
// `startsWith('producto_duplicado')`), así que el Error conserva su código y
// la traducción se hace aquí, al pintarlo. Mismo reparto que MOTIVO_ILEGIBLE
// en recepciones/tipos.ts.
//
// Este módulo NO importa nada, igual que recepciones/tipos.ts: así lo puede
// cargar `node --experimental-strip-types` desde scripts/, que resuelve los
// imports como ESM de verdad y exigiría la extensión. Por eso `isoADMY` no es
// `fechaDMY` de lib/fecha.ts — ver su comentario.

/** Los consejos por código de error que ve Elena en la pantalla de Lotes:
 * los de `abrir_lote` y `corregir_fechas_lote` (versión vigente de las dos:
 * 20261023130000, la 041), los que comparten con ellos la corrección de
 * caducidad (`corregir_linea_recepcion`, 041) y los dos que
 * `corregir_cabecera_recepcion` (041) devuelve por la fecha del albarán,
 * `fecha_futura` y `apertura_anterior_albaran` (hoy la web no llama a esa RPC;
 * el bot sí puede, y el código ya tiene su consejo), y
 * las RPCs de contexto (`otro_lote_abierto` desde 036, `canal_no_permitido`
 * desde 040, y `sin_perfil`/`sin_tenant`/`perfil_inactivo` de la identidad).
 * Un código que no esté aquí no se pierde: `mensajeApertura` enseña su prosa. */
export const CONSEJO_APERTURA: Record<string, string> = {
  fecha_incoherente:
    'Si de verdad lo abriste ese día, usa «Corregir apertura» en este lote (así pones también cuándo se agotó el otro envase); si no te deja, díselo a Javi.',
  lote_ya_agotado:
    'Para volver a abrirlo, usa «Corregir apertura» en este lote y quita la fecha de «Se agotó el»; si no te deja, díselo a Javi.',
  // `corregir_fechas_lote` (Corregir apertura):
  motivo_obligatorio: 'Escribe por qué se corrige.',
  fechas_incoherentes:
    'Revisa las fechas: no puede haber «Se agotó el» sin «Se abrió el», ni antes de ella.',
  lote_corregido: 'Ese registro se corrigió: abre la versión nueva del lote.',
  lote_anulado: 'Si el producto sí llegó, vuelve a añadirlo en Entradas.',
  lote_no_encontrado: 'Recarga la página: puede que ese lote ya no esté.',
  fecha_futura: 'Pon la fecha de hoy o una anterior.',
  // 041:
  apertura_anterior_albaran:
    'Un lote no se puede abrir antes del día en que llegó el albarán: revisa la fecha.',
  lote_solapado:
    'Esas fechas coinciden con las de otro envase del mismo ingrediente. Revisa cuándo se abrió y cuándo se agotó cada uno; si no sabes cuál está bien, díselo a Javi.',
  lote_ya_abierto: '',
  otro_lote_abierto:
    'Primero hay que marcar como agotado el otro envase de ese ingrediente, o corregir su fecha: si no sabes cuál es, díselo a Javi.',
  canal_no_permitido: 'No es un fallo tuyo, es de la app: díselo a Javi.',
  sin_perfil: 'Cierra sesión, vuelve a entrar y repítelo; si sigue igual, díselo a Javi.',
  perfil_inactivo: 'Tu usuario no está activo en este obrador: díselo a Javi.',
  sin_tenant: 'Cierra sesión, vuelve a entrar y repítelo; si sigue igual, díselo a Javi.',
};

// Las fechas viajan en ISO dentro del texto de la RPC, y el resto de la
// pantalla las pinta DD-MM-YYYY: dos formatos en el mismo aviso confunden.
//
// Deliberadamente MÁS ESTRECHA que `fechaDMY` de lib/fecha.ts, que además
// acepta Date y timestamps y cae a '—': aquí solo entran fechas puras
// YYYY-MM-DD, porque es lo único que escriben los `raise` de abrir_lote. Si
// algún día este módulo puede importar, esto se sustituye por fechaDMY.
function isoADMY(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}

function fechasEnDMY(texto: string): string {
  return texto.replace(/\d{4}-\d{2}-\d{2}/g, isoADMY);
}

function capitalizar(texto: string): string {
  const inicial = texto.charAt(0);
  return inicial === '' ? texto : inicial.toUpperCase() + texto.slice(1);
}

// `fecha_incoherente` es el único cuyo texto no se entiende tal cual: habla de
// un lote «que quedaría agotado», que es jerga del modelo de relevo. Se
// reescribe contando lo que pasa de verdad; si la frase no casa (porque la RPC
// cambie), se cae al camino genérico en vez de perder el aviso.
const RE_INCOHERENTE =
  /el lote (.+?) que quedaría agotado se abrió el (\d{4}-\d{2}-\d{2}), posterior a la fecha de apertura pedida \((\d{4}-\d{2}-\d{2})\)/;

/**
 * El texto de un error de apertura, en lenguaje de obrador. Nunca lanza: un
 * aviso que revienta deja la pantalla sin decir nada.
 */
export function mensajeApertura(e: unknown): string {
  const bruto = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  if (bruto.trim() === '') return 'No se pudo abrir el lote.';

  const partido = /^([a-z_]+): ([\s\S]+)$/.exec(bruto);
  // Sin código: `mensajeUtil` ya lo cambió por una frase legible, o es un
  // error de red. Se enseña tal cual.
  if (!partido) return bruto;

  const codigo = partido[1] ?? '';
  const detalle = partido[2] ?? '';

  if (codigo === 'fecha_incoherente') {
    const m = RE_INCOHERENTE.exec(detalle);
    if (m && m[1] && m[2] && m[3]) {
      const [, otroLote, desde, pedida] = m;
      return (
        `De este ingrediente ya hay otro envase abierto: el lote ${otroLote}, desde el ${isoADMY(desde)}. ` +
        `Si marcas este como abierto el ${isoADMY(pedida)}, el otro habría quedado agotado antes de abrirse. ` +
        CONSEJO_APERTURA.fecha_incoherente
      );
    }
  }

  const consejo = CONSEJO_APERTURA[codigo];
  const frase = capitalizar(fechasEnDMY(detalle));
  // Código que no conocemos: se enseña la prosa sin el prefijo, que ya es
  // mejor que soltarle el nombre del enum.
  return consejo ? `${frase} ${consejo}` : frase;
}
