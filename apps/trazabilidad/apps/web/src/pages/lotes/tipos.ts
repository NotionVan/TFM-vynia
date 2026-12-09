// Tipos y helpers puros de la lista de lotes (rediseño v2, fase 4): extraídos
// de pages/Lotes.tsx para que ListaLotes no reimplemente la forma del dato.
// Sin llamadas a Supabase aquí — eso sigue en Lotes.tsx (cargar, confirmarApertura).
import type { Database } from '../../lib/database.types';

export type Lote = Pick<
  Database['public']['Tables']['lotes']['Row'],
  'id' | 'n_lote' | 'estado' | 'caducidad' | 'fecha_apertura'
> & {
  ingredientes: { nombre: string } | null;
  recepcion_lineas: {
    // El id de la línea del albarán es la llave de la corrección de fechas
    // (corregir_linea_recepcion, T29): sin él, desde esta pantalla no se
    // puede arreglar una caducidad mal tecleada.
    id: string;
    anulada_en: string | null;
    recepciones: { fecha: string | null; proveedores: { nombre: string } | null } | null;
  } | null;
};

export type GrupoLotes = { ingrediente: string; lotes: Lote[] };

// Agrupa por nombre de ingrediente conservando el orden de llegada: `cargar()`
// en Lotes.tsx ya ordena alfabéticamente por ingrediente y, dentro, por
// caducidad ascendente — así que los lotes de un mismo ingrediente ya llegan
// contiguos y basta con partir la lista la primera vez que cambia el nombre.
export function agruparPorIngrediente(lotes: Lote[]): GrupoLotes[] {
  const grupos: GrupoLotes[] = [];
  const indice = new Map<string, GrupoLotes>();
  for (const l of lotes) {
    const nombre = l.ingredientes?.nombre ?? 'Ingrediente desconocido';
    let g = indice.get(nombre);
    if (!g) {
      g = { ingrediente: nombre, lotes: [] };
      indice.set(nombre, g);
      grupos.push(g);
    }
    g.lotes.push(l);
  }
  return grupos;
}

const DIAS_AVISO_CADUCIDAD = 60;

export type EstadoCaducidad = { sufijo: string; color: 'error' | 'aviso' | null };

// Regla de color/sufijo con la fecha de HOY: caducado (< hoy) → --error " ·
// caducado"; a ≤60 días (incluido hoy) → --aviso " · en N días" (N=0 → " ·
// hoy"); más lejos → sin color ni sufijo. Solo se llama cuando SÍ hay
// `caducidad` — el caso sin fecha ("sin caducidad") lo trata el caller.
export function estadoCaducidad(caducidadIso: string, hoyIso: string): EstadoCaducidad {
  const MS_DIA = 86_400_000;
  const dias = Math.round((Date.parse(caducidadIso) - Date.parse(hoyIso)) / MS_DIA);
  if (dias < 0) return { sufijo: ' · caducado', color: 'error' };
  if (dias <= DIAS_AVISO_CADUCIDAD) return { sufijo: dias === 0 ? ' · hoy' : ` · en ${dias} días`, color: 'aviso' };
  return { sufijo: '', color: null };
}

// Normaliza solo la PRESENTACIÓN de un nº de lote: colapsa espacios sueltos
// alrededor de guiones (p.ej. "4557688010- 22072025" → "4557688010-22072025").
// El dato que viaja a confirmarApertura/Supabase no pasa por aquí.
export function normalizarNLote(nLote: string): string {
  return nLote.replace(/\s*-\s*/g, '-');
}

// ---------------------------------------------------------------------------
// Buscar por NOMBRE DE INGREDIENTE, no solo por nº de lote.
// Petición de Elena (Sentry 153893638, 15-oct-2026): «en lotes, necesito que
// se pueda buscar además de por número de lote por nombre de ingrediente».
//
// Por qué el filtro se hace aquí y no en la consulta: `ilike '%limon%'` de
// Postgres NO casa «Limón», y el obrador tiene acentos en medio catálogo
// (Azúcar blanco, Almidón de maiz, Limón). La alternativa —`unaccent`, que sí
// está instalada en producción— ataría la pantalla a una extensión que la
// suite de CI levanta a mano y obligaría a una migración; con 121
// ingredientes, traer la lista y filtrarla aquí cuesta menos y acierta más.
// ---------------------------------------------------------------------------

export type IngredienteSimple = { id: string; nombre: string };

/** 'Azucar' -> 'azucar'. NFD separa el diacritico del caracter base y el
 * rango U+0300 a U+036F son justo las marcas combinantes, asi que se borran
 * sin tocar la letra. La n con virgulilla NO sobrevive —su forma NFD es n +
 * U+0303, que cae en ese rango— y es lo que conviene aqui: «mañana» y
 * «manana» encuentran lo mismo. */
export function sinAcentos(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Los ingredientes cuyo nombre contiene TODAS las palabras de la consulta, en
 * cualquier orden y sin mirar acentos ni mayúsculas: «harina arroz» encuentra
 * «Harina de arroz» y «arroz harina» también. Exigir todas (y no cualquiera)
 * evita que «harina de arroz» devuelva medio catálogo por el «de».
 * Consulta vacía → ninguno: quien busca nada no pide todo.
 */
export function ingredientesQueCasan(
  ingredientes: IngredienteSimple[],
  texto: string,
): IngredienteSimple[] {
  const palabras = sinAcentos(texto).split(/\s+/).filter((p) => p !== '');
  if (palabras.length === 0) return [];
  return ingredientes.filter((i) => {
    const nombre = sinAcentos(i.nombre);
    return palabras.every((p) => nombre.includes(p));
  });
}

/** Tope de lotes que devuelve la búsqueda por ingrediente. Medido el
 * 16-oct-2026 contra producción: 247 lotes vivos, «harina» casa 29 y una
 * letra suelta llega a 204. No es un límite de rendimiento de esta consulta
 * (que es plana) sino de pantalla: una lista más larga que esto no se lee. */
export const TOPE_LOTES_POR_INGREDIENTE = 100;

/**
 * Aplica el tope y dice si se ha recortado. Existe como función y no como un
 * `slice` suelto en la pantalla por una razón concreta: mientras el tope era
 * una constante y el corte vivía en el `.tsx`, bajarlo a 1 dejaba la suite
 * entera en verde — la lista de Elena se habría truncado a un lote sin que
 * nada se enterara (lo cazó la revisión del PR probando esa mutación).
 *
 * La consulta pide TOPE+1 a propósito: es la única forma de distinguir
 * «hay justo 100» de «hay más de 100» sin un COUNT aparte.
 */
export function recorteLotes<T>(lotes: T[]): { visibles: T[]; hayMas: boolean } {
  return {
    visibles: lotes.slice(0, TOPE_LOTES_POR_INGREDIENTE),
    hayMas: lotes.length > TOPE_LOTES_POR_INGREDIENTE,
  };
}

/** Lo mínimo para abrir un envase: lo que tienen tanto un `Lote` de la lista
 *  como un `NodoLote` de la búsqueda. */
export type LoteAbrible = {
  id: string;
  n_lote: string;
  ingrediente: string;
  caducidad: string | null;
};

/**
 * El estado de un lote de proveedor a partir de sus dos fechas.
 *
 * La búsqueda (`NodoLote` de lib/rpcs.ts) no trae la columna `estado`, pero sí
 * `fecha_apertura` y `fecha_agotamiento`, y eso basta para saber si un lote
 * encontrado se puede abrir (VYNIA-GESTION-PEDIDOS-153894762). La
 * correspondencia está MEDIDA, no supuesta: el 15-oct-2026, sobre las 247
 * filas vivas de producción, cerrado ⇔ las dos null (202/202), abierto ⇔ solo
 * apertura (34/34) y agotado ⇔ con agotamiento (11/11).
 *
 * Vive aquí y no en HojaApertura.tsx porque este fichero solo tiene
 * `import type`: así lo puede cargar `node --experimental-strip-types` desde
 * scripts/ y se puede probar.
 */
export function estadoDeLasFechas(
  fecha_apertura: string | null,
  fecha_agotamiento: string | null,
): 'cerrado' | 'abierto' | 'agotado' {
  if (fecha_agotamiento) return 'agotado';
  if (fecha_apertura) return 'abierto';
  return 'cerrado';
}

/**
 * Los lotes de una búsqueda que NO se pueden abrir: corregidos (hay una
 * versión nueva, `corregido_por`) o de un producto quitado del albarán
 * (`recepcion_lineas.anulada_en`). La RPC `trazabilidad_lote` devuelve el
 * lote igualmente —el inspector necesita verlos— pero `abrir_lote` los
 * rechaza (`lote_corregido`, `lote_anulado`), así que ofrecer «Marcar
 * apertura» sobre ellos solo lleva a un error. Es la misma condición que ya
 * aplican las listas (`.is('corregido_por', null)` y
 * `.is('recepcion_lineas.anulada_en', null)`).
 */
export type FilaVigencia = {
  id: string;
  corregido_por: string | null;
  recepcion_lineas: { anulada_en: string | null } | null;
};

export function idsLotesNoAbribles(filas: FilaVigencia[]): Set<string> {
  const ids = new Set<string>();
  for (const f of filas) {
    if (f.corregido_por !== null || f.recepcion_lineas?.anulada_en != null) ids.add(f.id);
  }
  return ids;
}

/** Lotes cuya línea de albarán se anuló: no están en uso y no son "sin abrir". */
export function idsLotesAnulados(filas: FilaVigencia[]): Set<string> {
  const ids = new Set<string>();
  for (const f of filas) if (f.recepcion_lineas?.anulada_en != null) ids.add(f.id);
  return ids;
}

// ---------------------------------------------------------------------------
// «Corregir apertura» (corregir_fechas_lote, T29).
//
// Petición de Elena, 18-oct-2026 (Sentry VYNIA-GESTION-PEDIDOS-1Y/-1Z/-20):
// «sale un error que no me permite abrir un lote con fecha de mayo porque
// tengo abierto uno con fecha de septiembre […] necesito que se pueda abrir o
// modificar la fecha de apertura de los lotes».
//
// `abrir_lote` asume que el envase que se abre es el MÁS NUEVO y por eso agota
// al abierto anterior; si se abre uno con fecha más antigua que el abierto,
// rechaza con `fecha_incoherente`. Javi decidió (19-oct) no tocar abrir_lote y
// exponer la RPC que ya existía. Lo de abajo es la lógica pura de esa hoja,
// aquí y no en el .tsx para poder probarla (este fichero solo tiene
// `import type`).
// ---------------------------------------------------------------------------

/** Lo mínimo del lote que se corrige: sirve un `Lote` de la lista y un
 *  `NodoLote` de la búsqueda. */
export type LoteCorregible = { id: string; n_lote: string; ingrediente: string };

/** Lo que la hoja lee del lote en el momento de abrirla (no se fía de la
 *  lista, que puede estar vieja) y del otro envase abierto, si lo hay. */
export type ContextoFechas = {
  fecha_apertura: string | null;
  fecha_agotamiento: string | null;
  otroAbierto: { n_lote: string; fecha_apertura: string } | null;
};

/**
 * Qué «Se agotó el» proponer. Es el caso de Elena: abre el lote de mayo
 * cuando ya hay uno de septiembre abierto → el de mayo se agotó cuando se
 * abrió el de septiembre, así que el resultado es «agotado» y no choca con
 * `otro_lote_abierto`. Solo se propone si la apertura es anterior o igual a la
 * del abierto; si es posterior, este lote sería el más nuevo y lo que toca es
 * cerrar el otro (la hoja lo avisa), no inventar una fecha.
 */
export function agotamientoSugerido(
  ctx: Pick<ContextoFechas, 'otroAbierto'>,
  apertura: string,
): string {
  const otro = ctx.otroAbierto;
  if (!otro || apertura === '') return '';
  return apertura <= otro.fecha_apertura ? otro.fecha_apertura : '';
}

export type ValoracionFechas = {
  estado: 'cerrado' | 'abierto' | 'agotado';
  /** Por qué no se puede guardar; null si se puede. */
  bloqueo: string | null;
};

/**
 * Lo mismo que comprobará la RPC, antes de pulsar: así el rechazo no llega
 * DESPUÉS en un callejón sin salida (la lección de la 034 con la caducidad).
 * La RPC sigue siendo la que manda; esto solo evita el viaje de ida y vuelta.
 */
export function valorarFechas(
  ctx: ContextoFechas,
  apertura: string,
  agotamiento: string,
): ValoracionFechas {
  const estado = estadoDeLasFechas(apertura || null, agotamiento || null);
  if (apertura === '' && agotamiento !== '') {
    return { estado, bloqueo: 'Para poner cuándo se agotó hay que poner también cuándo se abrió.' };
  }
  if (agotamiento !== '' && agotamiento < apertura) {
    return { estado, bloqueo: 'No puede agotarse antes de haberse abierto.' };
  }
  if (estado === 'abierto' && ctx.otroAbierto) {
    return {
      estado,
      bloqueo:
        `Ahora mismo está abierto el lote ${ctx.otroAbierto.n_lote} de este ingrediente. ` +
        'Dos no pueden estar abiertos a la vez: pon cuándo se agotó este, o corrige primero el otro.',
    };
  }
  if (apertura === (ctx.fecha_apertura ?? '') && agotamiento === (ctx.fecha_agotamiento ?? '')) {
    return { estado, bloqueo: 'Las fechas son las mismas que ya tiene.' };
  }
  return { estado, bloqueo: null };
}

const PALABRA_ESTADO = { cerrado: 'sin abrir', abierto: 'abierto', agotado: 'agotado' } as const;

function dmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}

/** El aviso tras corregir, con las fechas en DD-MM-YYYY y el estado en palabras. */
export function avisoFechasCorregidas(
  nLote: string,
  apertura: string,
  agotamiento: string,
): string {
  const estado = PALABRA_ESTADO[estadoDeLasFechas(apertura || null, agotamiento || null)];
  const fechas =
    apertura === ''
      ? 'sin fecha de apertura'
      : agotamiento === ''
        ? `abierto el ${dmy(apertura)}`
        : `abierto el ${dmy(apertura)} y agotado el ${dmy(agotamiento)}`;
  return (
    `Lote ${nLote} corregido: ${fechas} (${estado}). ` +
    'Las fechas anteriores quedan guardadas en el histórico.'
  );
}

/**
 * Cuándo se abrió un lote, dicho en una frase (VYNIA-GESTION-PEDIDOS-1Q:
 * «al buscar por número de lote me tiene que indicar también el día que se
 * abrió»). Antes cada pantalla lo escribía a su manera: la ficha ponía
 * «abierto —» para un envase sin abrir (indistinguible de un dato perdido), el
 * resultado de una elaboración no lo traía y la fila de un lote agotado solo
 * decía «Agotado». Una sola redacción para todos:
 *   sin abrir · abierto el 05-10-2026 · abierto el 05-10-2026 · agotado el 12-10-2026
 * Fechas DD-MM-YYYY (lib/fecha.ts). Se reordena el ISO sin pasar por Date.
 */
export function textoApertura(
  apertura: string | null,
  agotamiento: string | null = null,
  anulado = false,
): string {
  // Reordena el ISO sin pasar por Date. Local (no lib/fecha): este módulo lo
  // carga el test de node sin resolver extensiones.
  const dmy = (iso: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : '—';
  };
  if (anulado) return 'ANULADO (quitado del albarán)' + (apertura ? ` · abierto el ${dmy(apertura)}` : '');
  if (!apertura && !agotamiento) return 'sin abrir';
  const partes = [apertura ? `abierto el ${dmy(apertura)}` : 'sin fecha de apertura'];
  if (agotamiento) partes.push(`agotado el ${dmy(agotamiento)}`);
  return partes.join(' · ');
}
