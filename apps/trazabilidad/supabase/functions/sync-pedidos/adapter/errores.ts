// GENERADO por scripts/generar-sync-adapter.mjs — NO EDITAR A MANO.
// Fuente única: packages/sync/src. Re-ejecutar el script tras cambiarla.

// Errores tipados del puerto ProductionSource.
// Definición normativa: docs/sync-produccion.md §2.3 (semántica de manejo incluida).
// Nota: sin parameter properties de TS (asignación explícita) para que el módulo
// corra también bajo node --experimental-strip-types (tests) y Deno sin transpilar.

export type CodigoErrorFuente =
  | 'contrato_roto' // el esquema de la fuente no es el esperado (propiedad renombrada, tipo cambiado)
  | 'rate_limit' // la fuente pide frenar
  | 'credenciales' // token inválido, revocado o sin permisos
  | 'fuente_no_disponible'; // red caída, 5xx persistente, timeout

export interface DetalleErrorFuente {
  /** contrato_roto: qué propiedad/tipo se esperaba y qué se encontró. */
  propiedadEsperada?: string;
  encontrado?: string;
  /** rate_limit: espera sugerida por la fuente, si la da. */
  reintentarTrasMs?: number;
  causa?: unknown;
}

export class ErrorFuenteProduccion extends Error {
  readonly codigo: CodigoErrorFuente;
  readonly detalle?: DetalleErrorFuente;

  constructor(codigo: CodigoErrorFuente, mensaje: string, detalle?: DetalleErrorFuente) {
    super(mensaje);
    this.name = 'ErrorFuenteProduccion';
    this.codigo = codigo;
    if (detalle !== undefined) this.detalle = detalle;
  }
}
