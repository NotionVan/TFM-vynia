// Cliente tipado de las RPCs del motor y del informe (migraciones 003 y 007).
// Contratos: docs/contrato-motor-trazabilidad.md y docs/contrato-rpcs-lotes.md.
import { supabase } from './supabase';
import { trasEscritura } from './consulta';

// De dónde vino un lote y cuándo entró (migración 022). `fecha` y `proveedor`
// son nullables de verdad: la cabecera de una recepción admite ambos vacíos y
// el motor devuelve null antes que inventarse un valor.
export type RecepcionDeLote = {
  recepcion_id: string;
  fecha: string | null;
  proveedor: string | null;
};

export type NodoLote = {
  tipo: 'lote';
  lote_id: string;
  n_lote: string;
  caducidad: string;
  fecha_apertura: string | null;
  fecha_agotamiento: string | null;
  ingrediente_id: string;
  ingrediente: string;
  recepcion: RecepcionDeLote | null;
  origen?: 'override' | 'por_defecto' | 'elaboracion';
  fuera_de_vigencia?: boolean;
  cantidad?: number;
  unidad?: string;
};

export type NodoFaltante = {
  tipo: 'faltante';
  motivo:
    | 'sin_receta'
    | 'receta_no_validada'
    | 'sin_lote'
    | 'requiere_override'
    | 'sin_elaboracion'
    | 'linea_sin_resolver'
    | 'produccion_sin_registrar';
  ingrediente?: string;
  receta?: string;
  heredado?: boolean;
  candidatos?: NodoLote[];
  cantidad?: number;
  unidad?: string;
};

export type NodoElaboracion = {
  tipo: 'elaboracion';
  receta_id: string;
  receta: string;
  elaboracion_id: string;
  fecha: string;
  lote_interno: string;
  cantidad?: number;
  unidad?: string;
  hijos: (NodoLote | NodoFaltante)[];
};

export type NodoArbol = NodoLote | NodoFaltante | NodoElaboracion;

export type ArbolProduccion = {
  produccion: {
    id: string;
    producto: string;
    fecha: string;
    lote_interno: string;
    cantidad: number;
  };
  arbol:
    | { tipo: 'receta'; receta_id: string; receta: string; hijos: NodoArbol[] }
    | (NodoFaltante & { receta_id?: string });
  huecos: { motivo: string; ingrediente_id?: string; receta_id?: string }[];
};

export type InformeDia = {
  fecha: string;
  producciones: ArbolProduccion[];
  producciones_sin_registrar: {
    texto_crudo: string;
    motivo: 'produccion_sin_registrar';
    candidatos?: string[];
  }[];
  // Líneas pendientes que alguien revisó y descartó con motivo (migración 031).
  // La clave solo existe si el día tiene algún descarte; un informe fijado antes
  // de la 031 no la trae.
  lineas_descartadas?: {
    texto_crudo: string;
    producto_id?: string;
    motivo_descarte: string;
    descartada_en: string;
    descartada_por: string | null;
    canal: string;
  }[];
  recepciones: {
    recepcion_id: string;
    estado: string;
    proveedor: string | null;
    check_etiquetado_sg: boolean | null;
    etiquetado_incidencia: string | null;
    temperatura_estado: string;
    temperatura_rango: string | null;
    lineas: {
      descripcion: string;
      ingrediente: string | null;
      n_lote: string | null;
      caducidad: string | null;
      lote: NodoLote | null;
    }[];
  }[];
  aperturas_lote: {
    momento_registro: string;
    accion: 'abierto' | 'agotado';
    lote: NodoLote;
    autor: string | null;
    canal: string;
  }[];
  contraste_pedidos:
    | { producto_crudo: string; pedido: number; declarado: number | null }[]
    | null;
  resumen_huecos: {
    motor: { motivo: string; ingrediente_id?: string }[];
    produccion_sin_registrar: number;
    captura: {
      temperaturas_pendientes: number;
      recepciones_borrador: number;
      cierre_confirmado: boolean;
    };
  };
  metadatos: {
    generado_en: string;
    ultimo_sync: string | null;
    fijado: boolean;
    version_fijada: number | null;
    fijado_en: string | null;
    difiere_del_fijado: boolean | null;
  };
};

export type ResultadoBusquedaLote =
  | { tipo: 'produccion'; detalle: ArbolProduccion }
  | {
      tipo: 'elaboracion';
      detalle: {
        elaboracion_id: string;
        receta: string;
        fecha: string;
        lote_interno: string;
        lotes: (NodoLote | NodoFaltante)[];
      };
    }
  | {
      tipo: 'lote_proveedor';
      // `recepcion` ya viene en NodoLote desde la 022 — antes la inversa era
      // la única ruta que lo traía y se declaraba aquí aparte.
      detalle: NodoLote & {
        elaboraciones: { elaboracion_id: string; receta: string; fecha: string; lote_interno: string }[];
        producciones: {
          produccion_id: string;
          producto: string;
          fecha: string;
          lote_interno: string;
          via: 'directo' | 'intermedia';
          origen: string | null;
        }[];
      };
    };

// database.types.ts se generó antes de las migraciones 003–007: las RPCs
// nuevas aún no están tipadas ahí, así que este es el único punto del código
// con un cast. Se retirará al regenerar tipos (T16).
async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>)(fn, args);
  if (error) throw new Error(mensajeUtil(error.message));
  return data as T;
}

// `rpc()`/`rpcNueva()` los usan tanto lecturas (informeDia, buscarLote,
// matchEntidad) como escrituras: envolver TODO en `trasEscritura()` habría
// vaciado la caché en cada lectura, dejándola inútil. `escritura()` /
// `escrituraNueva()` son el punto único por el que pasan las RPC que SÍ
// mutan datos (revisión de calidad-seguridad del PR, 24-sep-2026, 🔴): cada
// función exportada de más abajo que escribe usa una de las dos en vez de
// `rpc`/`rpcNueva` directamente. Las escrituras que no pasan por aquí
// (`.update()`/`.insert()` directos en páginas, `functions.invoke(...)` de
// extracción) llaman a `trasEscritura()` ellas mismas — ver el grep en el
// commit de este fichero.
async function escritura<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const resultado = await rpc<T>(fn, args);
  trasEscritura();
  return resultado;
}

// Nuestras RPCs lanzan errores TIPADOS y escritos para Elena
// (`producto_duplicado: ya existe un producto con ese nombre`). Cualquier otra
// cosa viene de Postgres y no está pensada para leerse en una pantalla: un
// choque contra un índice único sale como «duplicate key value violates unique
// constraint "productos_tenant_id_slug_key"». Se guarda en consola para quien
// depure y se enseña algo que se entienda (auditoría 7-sep, hallazgo B6).
function mensajeUtil(mensaje: string): string {
  if (/^[a-z_]+: /.test(mensaje)) return mensaje;
  console.error("[rpc] error sin tipar:", mensaje);
  return "No se pudo guardar. Vuelve a intentarlo; si sigue igual, avisa a Javi.";
}

export function informeDia(fecha: string): Promise<InformeDia> {
  return rpc<InformeDia>('informe_dia', { p_fecha: fecha });
}

export function fijarInforme(fecha: string): Promise<{ fecha: string; version: number; hash: string }> {
  return escritura('fijar_informe', { p_fecha: fecha, p_canal: 'web' });
}

export async function buscarLote(texto: string): Promise<ResultadoBusquedaLote[]> {
  const r = await rpc<{ resultados: ResultadoBusquedaLote[] }>('trazabilidad_lote', {
    p_texto: texto,
  });
  return r.resultados;
}

// Ciclo de vida del lote de proveedor (T25): Elena marca a mano cuándo abre
// cada envase. Si había otro lote abierto del mismo ingrediente, la RPC lo
// agota en la misma transacción (relevo) y lo devuelve en `agotado`.
export function abrirLote(
  loteId: string,
  fecha?: string,
): Promise<{ abierto: unknown; agotado: unknown | null }> {
  return escritura('abrir_lote', { p_lote_id: loteId, p_fecha: fecha ?? null, p_canal: 'web' });
}

// ---------- Matching + confirmación de recepciones (005/006, cola OCR) ----------

export type TipoEntidad = 'ingrediente' | 'proveedor' | 'producto';

export type Candidato = { entidad_id: string; nombre: string; score: number };
export type ResultadoMatch =
  | { resultado: 'alias'; entidad_id: string; nombre: string; score: number }
  | { resultado: 'candidatos'; candidatos: Candidato[] }
  | { resultado: 'nuevo'; candidatos: []; texto_original: string };

export function matchEntidad(tipo: TipoEntidad, texto: string): Promise<ResultadoMatch> {
  return rpc<ResultadoMatch>('match_entidad', { p_tipo: tipo, p_texto: texto });
}

export function confirmarAlias(
  tipo: TipoEntidad,
  texto: string,
  entidadId: string,
): Promise<{ resultado: string; entidad_id: string }> {
  return escritura('confirmar_alias', {
    p_tipo: tipo,
    p_texto: texto,
    p_entidad_id: entidadId,
    p_canal: 'web',
  });
}

export function altaRapida(
  tipo: TipoEntidad,
  nombre: string,
  textoOriginal?: string,
  refrigerado = false,
): Promise<{ entidad_id: string; alias_guardado: boolean }> {
  return escritura('alta_rapida', {
    p_tipo: tipo,
    p_nombre: nombre,
    p_texto_original: textoOriginal ?? null,
    p_refrigerado: refrigerado,
    p_canal: 'web',
  });
}

export function confirmarRecepcion(
  recepcionId: string,
): Promise<{ recepcion_id: string; estado: string; lotes?: unknown[] }> {
  return escritura('confirmar_recepcion', { p_recepcion_id: recepcionId, p_canal: 'web' });
}

export function descartarRecepcion(
  recepcionId: string,
  motivo: string,
): Promise<{ recepcion_id: string; estado: string }> {
  return escritura('descartar_recepcion', {
    p_recepcion_id: recepcionId,
    p_motivo: motivo,
    p_canal: 'web',
  });
}

// 030 (reportes de Elena 11 y 12): quitar un producto de un albarán y anular
// el albarán entero. En borrador la línea se borra; ya confirmado se marca y su
// lote queda inutilizable, pero NADA se borra. Si de esa línea cuelga algo (el
// lote se abrió, o se usó en producción) la RPC falla con un error tipado que
// dice qué lo ata: ese caso es una corrección, no una retirada.
export function quitarLineaRecepcion(
  lineaId: string,
  motivo: string,
): Promise<{ linea_id: string; recepcion_id: string; resultado: 'eliminada' | 'anulada' }> {
  return escritura('quitar_linea_recepcion', {
    p_linea_id: lineaId,
    p_motivo: motivo,
    p_canal: 'web',
  });
}

export function anularRecepcion(
  recepcionId: string,
  motivo: string,
): Promise<{ recepcion_id: string; estado: string; lineas_anuladas?: number; informes_fijados?: unknown[] }> {
  return escritura('anular_recepcion', {
    p_recepcion_id: recepcionId,
    p_motivo: motivo,
    p_canal: 'web',
  });
}

// T29 — corregir la CADUCIDAD de un lote ya registrado. Petición de Elena
// (Sentry 153891837): «en lotes necesito que me deje modificar la fecha de
// caducidad en caso de que me haya equivocado en el mes o año».
//
// La vía es la RPC de corrección de la línea del albarán, no un UPDATE sobre
// `lotes`: la restricción #2 del CLAUDE.md prohíbe tocar un registro de
// compliance en silencio. `corregir_linea_recepcion` crea una línea nueva y
// un LOTE NUEVO enlazados al erróneo (`corrige_a`/`corregido_por`), heredando
// su ciclo de vida (si el envase estaba abierto, sigue abierto), marca los
// viejos y devuelve el informe de impacto obligatorio: qué elaboraciones y
// producciones habían consumido el lote que se corrige. Nada se borra y el
// lote corregido conserva su historia.
//
// Consecuencia para el caller: el `lote_id` que tenía en la mano DEJA de ser
// el vigente. Hay que recargar, no parchear la fila en sitio.
export type ImpactoCorreccionLote = {
  linea_original: string;
  linea_nueva: string;
  lote_original: string | null;
  lote_nuevo: string | null;
  impacto: {
    elaboraciones_afectadas: { elaboracion_id: string; receta: string; fecha: string; lote_interno: string }[];
    producciones_afectadas: {
      produccion_id: string;
      producto: string;
      fecha: string;
      lote_interno: string;
      via: 'directo' | 'intermedia';
      origen: string | null;
    }[];
    // Los informes YA FIJADOS de días en que ese lote estaba abierto. Es la
    // parte del impacto que más pesa y la más fácil de tirar: por la
    // restricción #5 el papel del inspector sale de un snapshot inmutable,
    // así que corregir la caducidad NO cambia lo ya entregado — hay que
    // decirlo y ofrecer volver a fijarlo. Medido el 16-oct-2026: 29 de los
    // 247 lotes vigentes caen sobre alguno de los 5 informes fijados, y 16
    // de esos 29 no tienen ni elaboraciones ni producciones, así que sin
    // esta clave se quedarían completamente mudos.
    informes_fijados_afectados: { fecha: string; version: number }[];
  };
};

// ---------- Aviso a Javi de cada corrección (038) ----------
// Javi, 17-oct-2026: «quiero un aviso por Telegram de cada corrección (quién,
// qué, motivo, valor viejo y nuevo), por el canal de avisos que ya existe». La
// RPC ya ha dejado el aviso ENCOLADO en su misma transacción (tabla
// `avisos_correccion`); esto solo le dice a la Edge Function que lo vacíe.
//
// FIRE-AND-FORGET, y es deliberado:
//   · la corrección ya está escrita y confirmada cuando esto corre, así que el
//     aviso no puede hacerla fallar ni retrasar la pantalla de Elena;
//   · si falla, el aviso se queda en la cola y lo recoge el siguiente barrido,
//     además de ir a Sentry desde la propia función. O sea que el fallo NO es
//     mudo, pero tampoco es asunto de quien está corrigiendo un albarán;
//   · el aviso es para Javi: enseñarle a Elena un error de un canal que no es
//     el suyo solo la asustaría sin darle nada que hacer.
// El `.then(undefined, …)` con los dos brazos no es manía: una promesa
// rechazada sin manejador sale como `unhandledrejection` (el FIX-70 del repo
// de pedidos fue exactamente eso), y `invoke` puede rechazar por red.
function dispararAvisoCorreccion(): void {
  try {
    void supabase.functions
      .invoke('avisar-correccion', { body: {} })
      .then(undefined, () => undefined);
  } catch {
    /* ni un error del disparo puede tocar la corrección ya guardada */
  }
}

export async function corregirCaducidadLote(
  lineaId: string,
  caducidad: string,
  motivo: string,
): Promise<ImpactoCorreccionLote> {
  const impacto = await escritura<ImpactoCorreccionLote>('corregir_linea_recepcion', {
    p_linea_id: lineaId,
    p_motivo: motivo,
    p_caducidad: caducidad,
    p_canal: 'web',
  });
  // Solo si la corrección salió bien: si lanzó, no hay nada de lo que avisar.
  dispararAvisoCorreccion();
  return impacto;
}

// Corregir las fechas de apertura y agotamiento de un lote de proveedor
// (T29, `corregir_fechas_lote`). `apertura` null = volver a «sin abrir»;
// `agotamiento` solo con apertura. La RPC exige motivo y deja el histórico, y
// desde la 038 encola el aviso a Javi: se dispara igual que en la caducidad.
export async function corregirFechasLote(
  loteId: string,
  apertura: string | null,
  agotamiento: string | null,
  motivo: string,
): Promise<unknown> {
  const lote = await escritura<unknown>('corregir_fechas_lote', {
    p_lote_id: loteId,
    p_fecha_apertura: apertura,
    p_fecha_agotamiento: agotamiento,
    p_motivo: motivo,
    p_canal: 'web',
  });
  dispararAvisoCorreccion();
  return lote;
}

// ---------- Validación de recetas desde PDF (012, T50/T73) ----------

export type TipoReceta = 'final' | 'intermedia';

export type LineaRecetaResuelta = {
  ingrediente_id?: string | null;
  subreceta_id?: string | null;
  cantidad?: number | null;
  unidad?: string | null;
};

export function crearRecetaDesdePdf(
  pdfId: string,
  tipo: TipoReceta = 'final',
): Promise<{ receta_id: string; estado?: string; idempotente?: boolean; nombre?: string; rendimiento?: string | null; tipo?: TipoReceta }> {
  return escritura('crear_receta_desde_pdf', { p_pdf_id: pdfId, p_tipo: tipo, p_canal: 'web' });
}

// Corrección de un pedido de referencia del sync (014): asignar producto,
// ajustar cantidad o anular. En días con informe fijado exige motivo.
export function corregirPedidoRef(
  pedidoRefId: string,
  productoId: string | null,
  anular: boolean | null = null,
  motivo?: string,
): Promise<{ pedido_ref_id: string; producto_id: string | null; anulado: boolean }> {
  return escritura('corregir_pedido_ref', {
    p_pedido_ref_id: pedidoRefId,
    p_producto_id: productoId,
    p_cantidad: null,
    p_anular: anular,
    p_motivo: motivo ?? null,
    p_canal: 'web',
  });
}

// ---------- 032: recordar el nombre de un pedido sin identificar ----------
//
// Estas tres RPCs llegan con la migración 032, y la web puede desplegarse
// ANTES de que esa migración se aplique (se aplican a mano, ver CLAUDE.md).
// Mientras no esté, PostgREST responde PGRST202 «Could not find the function»:
// eso NO es un fallo del usuario, así que se distingue con una clase propia
// para poder caer al comportamiento de siempre (corregir pedido a pedido) y
// decirlo en pantalla, en vez de enseñar «no se pudo guardar».
export class FaltaMigracion extends Error {}

async function rpcNueva<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>)(fn, args);
  if (error) {
    if (error.code === 'PGRST202' || /Could not find the function/i.test(error.message)) {
      throw new FaltaMigracion(
        'falta_migracion: esta pantalla necesita una actualización de la base de datos que todavía no está aplicada.',
      );
    }
    throw new Error(mensajeUtil(error.message));
  }
  return data as T;
}

// Las tres RPC de la 032 (resolverPedidosPorNombre, descartarPedidosPorNombre,
// dejarDeDescartarNombre) son escrituras: mismo motivo que `escritura()`.
async function escrituraNueva<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const resultado = await rpcNueva<T>(fn, args);
  trasEscritura();
  return resultado;
}

export type ResueltoPorNombre = {
  texto: string;
  producto_id: string;
  producto: string;
  alias: 'aprendido' | 'ya_estaba' | 'cambiado';
  descarte_retirado: boolean;
  resueltos: number;
  fechas_fijadas: string[];
};

// Aprende «este nombre es este producto» y resuelve de golpe todos los pedidos
// pendientes con ese nombre. Los siguientes los casa el sync solo.
export function resolverPedidosPorNombre(
  texto: string,
  productoId: string,
  motivo?: string,
): Promise<ResueltoPorNombre> {
  return escrituraNueva('resolver_pedidos_por_nombre', {
    p_texto: texto,
    p_producto_id: productoId,
    p_motivo: motivo ?? null,
    p_canal: 'web',
  });
}

// Anula todos los pedidos pendientes con ese nombre y (si recordar) hace que
// los que lleguen después entren ya anulados.
export function descartarPedidosPorNombre(
  texto: string,
  motivo: string,
  recordar = true,
): Promise<{ texto: string; anulados: number; recordado: 'si' | 'ya_estaba' | 'no'; fechas_fijadas: string[] }> {
  return escrituraNueva('descartar_pedidos_por_nombre', {
    p_texto: texto,
    p_motivo: motivo,
    p_recordar: recordar,
    p_canal: 'web',
  });
}

export function dejarDeDescartarNombre(
  descarteId: string,
): Promise<{ descarte_id: string; texto: string; resultado: 'retirado' | 'ya_retirado' }> {
  return escrituraNueva('dejar_de_descartar_nombre', { p_descarte_id: descarteId, p_canal: 'web' });
}

// Alta manual de receta en borrador (016) — sin PDF; líneas y validación
// siguen el mismo circuito que las creadas desde PDF.
export function crearRecetaManual(
  nombre: string,
  tipo: 'final' | 'intermedia',
  rendimiento?: string,
): Promise<{ receta_id: string; nombre: string; tipo: string; estado: string }> {
  return escritura('crear_receta_manual', {
    p_nombre: nombre,
    p_tipo: tipo,
    p_rendimiento: rendimiento ?? null,
    p_canal: 'web',
  });
}

export function guardarLineasReceta(
  recetaId: string,
  lineas: LineaRecetaResuelta[],
): Promise<{ receta_id: string; lineas: number }> {
  return escritura('guardar_lineas_receta', { p_receta_id: recetaId, p_lineas: lineas, p_canal: 'web' });
}

// Informe que devuelve validar_receta cuando el borrador era una CORRECCIÓN de
// una validada (031): qué queda afectado en la vista viva de días ya pasados.
export type ImpactoCorreccion = {
  producciones_pasadas: number;
  dias_afectados: number;
  dias_con_informe_fijado: number;
  elaboraciones: number;
};

export function validarReceta(
  recetaId: string,
): Promise<{
  receta_id: string;
  estado: string;
  lineas: number;
  avisos?: string[];
  corrige_a?: string | null;
  mapeos_movidos?: number;
  impacto?: ImpactoCorreccion | null;
}> {
  return escritura('validar_receta', { p_receta_id: recetaId, p_canal: 'web' });
}

// Corregir una receta ya validada (031, T03 §6.5): abre un BORRADOR editable,
// copia de la validada. La validada sigue vigente hasta que se valide la copia.
export function corregirRecetaValidada(
  recetaId: string,
  motivo: string,
): Promise<{
  receta_id: string;
  corrige_a: string;
  estado?: string;
  lineas?: number;
  idempotente?: boolean;
  rendimiento_propuesto_del_pdf?: boolean;
}> {
  return escritura('corregir_receta_validada', { p_receta_id: recetaId, p_motivo: motivo, p_canal: 'web' });
}

export function descartarRecetaBorrador(
  recetaId: string,
  motivo?: string,
): Promise<{ receta_id: string; activa: boolean }> {
  return escritura('descartar_receta_borrador', {
    p_receta_id: recetaId,
    p_motivo: motivo ?? null,
    p_canal: 'web',
  });
}

// ---------- Fichas técnicas → alérgenos del ingrediente (018, R4) ----------
//
// La extracción propone; la persona dispone. `confirmarAlergenosFicha` recibe
// la lista que Elena ha aprobado, no la que sugirió el modelo: es un dato
// sanitario y ninguna extracción escribe sola en `ingredientes`.

export type AlergenoUE =
  | 'gluten' | 'crustaceos' | 'huevos' | 'pescado' | 'cacahuetes' | 'soja' | 'leche'
  | 'frutos_de_cascara' | 'apio' | 'mostaza' | 'sesamo' | 'sulfitos' | 'altramuces' | 'moluscos';

export type AlergenoDetectado = {
  alergeno: AlergenoUE;
  texto_original: string;
  confianza: number;
};

export type ExtraccionFicha = {
  ilegible: boolean;
  motivo_ilegible: string | null;
  producto: { nombre: { valor: string | null }; marca: { valor: string | null }; proveedor: { valor: string | null } };
  composicion: { valor: string | null };
  alergenos_presentes: AlergenoDetectado[];
  alergenos_trazas: AlergenoDetectado[];
  declaraciones_sin_mapear: string[];
  declara_sin_gluten: { valor: string | null };
};

export type FichaTecnica = {
  id: string;
  ingrediente_id: string;
  estado: 'subida' | 'extraida' | 'error' | 'confirmada' | 'descartada';
  storage_path: string;
  error_motivo: string | null;
  extraccion: { extraccion: ExtraccionFicha; metadatos: { modelo: string } } | null;
  creado_en: string;
};

// Última ficha viva del ingrediente (la que espera aprobación, o la última
// confirmada). `fichas_tecnicas` llegó en la 018, posterior a la generación de
// database.types.ts, así que la consulta vive aquí — junto al resto de la
// deuda de tipado, que se salda al regenerar (T16).
export async function ultimaFichaTecnica(ingredienteId: string): Promise<FichaTecnica | null> {
  const cliente = supabase as unknown as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (c: string, v: string) => {
          neq: (c: string, v: string) => {
            order: (c: string, o: { ascending: boolean }) => {
              limit: (n: number) => {
                maybeSingle: () => PromiseLike<{ data: unknown; error: { message: string } | null }>;
              };
            };
          };
        };
      };
    };
  };
  const { data, error } = await cliente
    .from('fichas_tecnicas')
    .select('id, ingrediente_id, estado, storage_path, error_motivo, extraccion, creado_en')
    .eq('ingrediente_id', ingredienteId)
    .neq('estado', 'descartada')
    .order('creado_en', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as FichaTecnica) ?? null;
}

export function confirmarAlergenosFicha(
  fichaId: string,
  alergenos: AlergenoUE[],
  nota?: string,
): Promise<{ ficha_id: string; ingrediente_id: string; alergenos: AlergenoUE[] }> {
  return escritura('confirmar_alergenos_ficha', {
    p_ficha_id: fichaId,
    p_alergenos: alergenos,
    p_nota: nota ?? null,
    p_canal: 'web',
  });
}

export function descartarFicha(fichaId: string, motivo?: string): Promise<{ ficha_id: string; estado: string }> {
  return escritura('descartar_ficha', { p_ficha_id: fichaId, p_motivo: motivo ?? null, p_canal: 'web' });
}

// ---------- Cierre del día de producción (006, T30/T31) ----------

export type ProduccionCreada = { produccion_id: string; producto: string; lote_interno: string; cantidad: number };
export type LineaPendiente = { texto_crudo: string; producto_id?: string; motivo: string; candidatos?: Candidato[] };
export type ResultadoCierre = {
  cierre_id: string;
  fecha: string;
  producciones: ProduccionCreada[];
  pendientes: LineaPendiente[];
  contraste_pedidos: { producto_crudo?: string; pedido: number; declarado: number | null }[];
};

export type LineaCierre = {
  producto_id?: string | null;
  cantidad?: number;
  cantidad_pedidos?: number | null;
  sobrante?: number | null;
  texto?: string;
};

export function cerrarDiaProduccion(cierreId: string, lineas: LineaCierre[]): Promise<ResultadoCierre> {
  return escritura('cerrar_dia_produccion', { p_cierre_id: cierreId, p_lineas: lineas, p_canal: 'web' });
}

// Cierre del día SIN foto de la hoja (migración 033, VYNIA-GESTION-PEDIDOS-17):
// crea el borrador vacío de ese día; las líneas se añaden a mano y se confirma
// con `cerrarDiaProduccion`, igual que uno de foto. Va por `escrituraNueva`
// porque la web puede desplegarse antes de que la 033 esté aplicada: en ese
// caso lanza `FaltaMigracion` y la pantalla lo dice en vez de «no se pudo guardar».
export function crearCierreManual(
  fecha: string,
): Promise<{ cierre_id: string; fecha: string; estado: 'borrador'; manual: true }> {
  return escrituraNueva('crear_cierre_manual', { p_fecha: fecha, p_canal: 'web' });
}

export function descartarCierre(cierreId: string, motivo: string): Promise<{ cierre_id: string; estado: string }> {
  return escritura('descartar_cierre', { p_cierre_id: cierreId, p_motivo: motivo, p_canal: 'web' });
}

// Descarta (con motivo obligatorio) una línea pendiente de un cierre YA
// confirmado — migración 031. No borra nada: el cierre queda como estaba y el
// descarte se guarda aparte, con quién, cuándo y por qué. `indice` es la
// posición de la línea en `cierres_dia.lineas_pendientes` (empieza en 0).
export function descartarLineaPendiente(
  cierreId: string,
  indice: number,
  motivo: string,
): Promise<{
  resultado: 'descartada' | 'ya_descartada';
  fecha?: string;
  informes_fijados: { fecha: string; version: number }[];
}> {
  return escritura('descartar_linea_pendiente', {
    p_cierre_id: cierreId,
    p_indice: indice,
    p_motivo: motivo,
    p_canal: 'web',
  });
}

export function crearProduccionManual(
  productoId: string,
  fecha: string,
  cantidad: number,
  cantidadPedidos?: number | null,
  sobrante?: number | null,
): Promise<{ produccion_id: string; lote_interno: string }> {
  return escritura('crear_produccion_manual', {
    p_producto_id: productoId,
    p_fecha: fecha,
    p_cantidad: cantidad,
    p_canal: 'web',
    p_cantidad_pedidos: cantidadPedidos ?? null,
    p_sobrante: sobrante ?? null,
  });
}

// ---------- Catálogo de productos + mapeo producto→receta (020, T44) ----------
//
// El mapeo es lo que el cierre del día congela en `producciones.receta_id`.
// Sin él, toda producción nace `sin_receta` y el informe del día no puede
// quedar limpio — que es como estuvo el sistema hasta la migración 020.
// Cambiar un mapeo NO reescribe nada ya cerrado: solo afecta a cierres futuros.

export function crearProducto(
  nombre: string,
): Promise<{ producto_id: string; nombre: string; slug: string }> {
  return escritura('crear_producto', { p_nombre: nombre, p_canal: 'web' });
}

export function asignarRecetaAProducto(
  productoId: string,
  recetaId: string,
): Promise<{ mapeo_id: string; producto_id: string; receta_id: string; sin_cambios?: boolean }> {
  return escritura('asignar_receta_a_producto', {
    p_producto_id: productoId,
    p_receta_id: recetaId,
    p_canal: 'web',
  });
}

export function quitarRecetaDeProducto(
  productoId: string,
): Promise<{ producto_id: string; sin_cambios?: boolean }> {
  return escritura('quitar_receta_de_producto', { p_producto_id: productoId, p_canal: 'web' });
}

// ---------- Controles diarios APPCC (028) ----------
//
// Petición de Elena: temperaturas de nevera y arcón + cloro del agua, por día.
// Los cuatro controles del día van en UNA llamada porque su gesto es uno solo:
// teclear lo que ha medido y confirmar. Los que deja en blanco no viajan — un
// hueco es un hueco, y la RPC nunca lo rellena con un 0.

export type ControlAppcc =
  | 'temperatura_nevera'
  | 'temperatura_arcon'
  | 'temperatura_vitrina'
  | 'cloro_agua';

// Examen organoléptico del agua (046): aspecto, olor y sabor. Solo cuelga de la
// medición de cloro.
export type ExamenOrganoleptico = 'conforme' | 'no_conforme';

export function registrarAppcc(
  valores: Partial<Record<ControlAppcc, number>>,
  fecha: string,
  observaciones?: string,
  // 046 — datos de la toma de agua del cloro. Vacío = no se anota (null), nunca
  // un valor por defecto.
  cloro?: { horaToma?: string | null; examen?: ExamenOrganoleptico | null },
): Promise<{ fecha: string; registros: { id: string; tipo: ControlAppcc; valor: number }[] }> {
  return escritura('registrar_appcc', {
    p_valores: valores,
    p_fecha: fecha,
    p_observaciones: observaciones ?? null,
    p_canal: 'web',
    p_hora_toma: cloro?.horaToma || null,
    p_examen_organoleptico: cloro?.examen || null,
  });
}

// Corregir NO pisa nada: escribe un apunte nuevo enlazado al anterior. Por eso
// el motivo es obligatorio, y por eso el original sigue siendo visible después.
export function corregirAppcc(
  registroId: string,
  valor: number,
  motivo: string,
  // 046 — solo para el cloro. null/undefined = conservar lo que ya tenía.
  cloro?: { horaToma?: string | null; examen?: ExamenOrganoleptico | null },
): Promise<{
  id: string;
  corrige_a: string;
  fecha: string;
  tipo: ControlAppcc;
  valor_anterior: number;
  valor: number;
}> {
  return escritura('corregir_appcc', {
    p_registro_id: registroId,
    p_valor: valor,
    p_motivo: motivo,
    p_canal: 'web',
    p_hora_toma: cloro?.horaToma || null,
    p_examen_organoleptico: cloro?.examen || null,
  });
}

// ---------- Incidencias del obrador (047) ----------
//
// Petición de Elena: «fecha, descripción, hora de resolución y si afectó a la
// apertura». Append-only como los controles: resolver/corregir escriben una
// versión nueva con motivo, nunca pisan. `horaResolucion` null = sin resolver.

export function registrarIncidencia(datos: {
  descripcion: string;
  afectoApertura: boolean;
  fecha: string;
  horaResolucion?: string | null;
}): Promise<{ id: string; fecha: string }> {
  return escritura('registrar_incidencia', {
    p_descripcion: datos.descripcion,
    p_afecto_apertura: datos.afectoApertura,
    p_fecha: datos.fecha,
    p_hora_resolucion: datos.horaResolucion || null,
    p_canal: 'web',
  });
}

export function resolverIncidencia(
  incidenciaId: string,
  horaResolucion: string,
): Promise<{ id: string; corrige_a: string; hora_resolucion: string }> {
  return escritura('resolver_incidencia', {
    p_incidencia_id: incidenciaId,
    p_hora_resolucion: horaResolucion,
    p_canal: 'web',
  });
}

export function corregirIncidencia(
  incidenciaId: string,
  datos: { descripcion: string; horaResolucion: string | null; afectoApertura: boolean },
  motivo: string,
): Promise<{ id: string; corrige_a: string; fecha: string }> {
  return escritura('corregir_incidencia', {
    p_incidencia_id: incidenciaId,
    p_descripcion: datos.descripcion,
    p_hora_resolucion: datos.horaResolucion || null,
    p_afecto_apertura: datos.afectoApertura,
    p_motivo: motivo,
    p_canal: 'web',
  });
}
