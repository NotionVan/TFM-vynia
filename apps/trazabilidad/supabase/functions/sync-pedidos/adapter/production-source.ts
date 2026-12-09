// GENERADO por scripts/generar-sync-adapter.mjs — NO EDITAR A MANO.
// Fuente única: packages/sync/src. Re-ejecutar el script tras cambiarla.

// Puerto core-agnóstico. El core no sabe qué hay al otro lado (una app externa, un CSV, entrada manual…).
// Definición normativa: docs/sync-produccion.md §2. Cambios aquí exigen cambiar el doc primero.

/** Rango de fechas inclusivo. Días locales del obrador (Europe/Madrid), formato 'YYYY-MM-DD'. */
export interface RangoFechas {
  desde: string;
  hasta: string;
}

/**
 * Una línea de pedido tal cual la entrega la fuente. Datos CRUDOS:
 * el producto no está resuelto contra el catálogo interno (eso es trabajo
 * de la ingesta vía producto_mapeos + match_entidad, T18/T44).
 */
export interface PedidoDTO {
  /**
   * Identificador estable en la fuente (en la fuente de Vynia: el id de página
   * de la línea de pedido — la auditoría T08 confirmó que una página = una
   * línea, ver el contrato de la fuente en docs/, sin sufijo de línea).
   * Junto con `fuente`, es la clave natural de idempotencia de la ingesta.
   */
  idExterno: string;
  /** Fuente emisora (nombre del adaptador que produjo el DTO). */
  fuente: string;
  /** Nombre del producto TAL CUAL viene de la fuente, sin normalizar. */
  productoCrudo: string;
  /** Cantidad pedida. T08 observó enteros 1–10; el esquema de la fuente permite decimales y se aceptan tal cual. */
  cantidad: number;
  /** Día de entrega/producción al que refiere el pedido, 'YYYY-MM-DD' Europe/Madrid. */
  fecha: string;
  /** Última edición en la fuente (ISO 8601), si la fuente la expone. Solo diagnóstico. */
  actualizadoEn?: string;
}

/** Fila presente en la fuente que no pudo transformarse en DTO válido. */
export interface FilaInvalida {
  idExterno?: string;
  motivo: string; // p. ej. "cantidad vacía", "fecha ilegible"
}

export interface LecturaPedidos {
  pedidos: PedidoDTO[];
  /** Nunca se descartan en silencio: van a sync_runs.errores. */
  filasInvalidas: FilaInvalida[];
}

export interface ProductionSource {
  /**
   * Lee todos los pedidos con fecha dentro del rango (inclusivo).
   * Lanza ErrorFuenteProduccion ante fallo estructural; JAMÁS devuelve
   * lista vacía como respuesta a un contrato roto.
   */
  leerPedidos(rango: RangoFechas): Promise<LecturaPedidos>;

  // NOTA — sin leerCatalogo() en v1 (decisión razonada, no olvido):
  // el catálogo interno de Vynia son unas decenas de productos estables que
  // Javi cura una vez en la sesión T72, y las sugerencias de la UI de mapeo
  // (T58) se alimentan del propio producto_crudo de los pedidos ya
  // sincronizados, que llega gratis por leerPedidos. Si algún día hace
  // falta, añadirlo es un cambio aditivo al puerto.
}
