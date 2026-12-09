// GENERADO por scripts/generar-sync-adapter.mjs — NO EDITAR A MANO.
// Fuente única: packages/sync/src. Re-ejecutar el script tras cambiarla.

// Adaptador Notion del puerto ProductionSource (T43) — SOLO LECTURA.
// Única pieza del sync que conoce Notion (docs/sync-produccion.md §2.1).
// Contrato de la fuente: docs/contrato-notion-pedidos.md (auditoría T08,
// re-verificado en vivo el 2026-07-09). Sin @notionhq/client: fetch puro,
// portable a la Edge Function (Deno) y a Node (tests).
//
// Estrategia B del contrato: una sola query a la data source de LÍNEAS
// («Registros de pedido») filtrando por el rollup `Fecha Entrega ` (¡espacio
// final!), que devuelve directamente producto × unidades × día. El nombre del
// producto se resuelve contra el catálogo de Notion (cache por lectura).
// Edge case «Pedidos de Tartas»: texto libre sin catálogo → producto_crudo
// desde Notas/título, cantidad 1.

import type {
  LecturaPedidos,
  PedidoDTO,
  FilaInvalida,
  ProductionSource,
  RangoFechas,
} from './production-source.ts';
import { ErrorFuenteProduccion } from './errores.ts';

export interface ConfigNotion {
  /** Token de integración de Notion (SOLO lectura). */
  token: string;
  /** data_source_id de «Registros de pedido» (líneas). */
  dsLineas: string;
  /** data_source_id del catálogo «Productos» de Notion. */
  dsProductos: string;
  /** data_source_id de «Pedidos de Tartas» (edge case); omitir para saltarlo. */
  dsTartas?: string;
  /** Inyectable en tests. */
  fetchFn?: typeof fetch;
}

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2025-09-03'; // versión con data sources (data_source_id)

// Nombres EXACTOS de propiedad del contrato (espacio final incluido).
const PROP_UNIDADES = 'Unidades ';
const PROP_FECHA_ROLLUP = 'Fecha Entrega ';
const PROP_PRODUCTOS = 'Productos';
const PROP_TARTA_FECHA = 'Fecha de Entrega';
const PROP_TARTA_ESTADO = 'Estado del pedido';
const PROP_TARTA_NOTAS = 'Notas';
// Estados de tarta que NO cuentan como pedido (contrato: excluir)
const TARTA_ESTADOS_EXCLUIDOS = new Set(['Cancelado', 'Valorando precio']);

type PaginaNotion = { id: string; properties: Record<string, unknown>; last_edited_time?: string };

export class NotionProductionSource implements ProductionSource {
  private readonly config: ConfigNotion;

  constructor(config: ConfigNotion) {
    this.config = config;
  }

  async leerPedidos(rango: RangoFechas): Promise<LecturaPedidos> {
    const pedidos: PedidoDTO[] = [];
    const filasInvalidas: FilaInvalida[] = [];
    const nombresProducto = new Map<string, string>(); // pageId producto Notion → nombre

    // 1) líneas de pedido del rango (estrategia B, con paginación)
    const lineas = await this.queryTodas(this.config.dsLineas, {
      and: [
        { property: PROP_FECHA_ROLLUP, rollup: { any: { date: { on_or_after: rango.desde } } } },
        { property: PROP_FECHA_ROLLUP, rollup: { any: { date: { on_or_before: rango.hasta } } } },
      ],
    });

    // 2) resolver nombres de producto (páginas únicas referenciadas)
    const idsProducto = new Set<string>();
    for (const linea of lineas) {
      const rel = this.relacion(linea, PROP_PRODUCTOS);
      if (rel) idsProducto.add(rel);
    }
    for (const id of idsProducto) {
      const nombre = await this.tituloDePagina(id);
      if (nombre) nombresProducto.set(id, nombre);
    }

    // 3) proyectar cada línea a PedidoDTO
    for (const linea of lineas) {
      const fecha = this.fechaRollup(linea, PROP_FECHA_ROLLUP);
      const unidades = this.numero(linea, PROP_UNIDADES);
      const productoId = this.relacion(linea, PROP_PRODUCTOS);
      const nombre = productoId ? nombresProducto.get(productoId) : undefined;
      if (!fecha) {
        filasInvalidas.push({ idExterno: linea.id, motivo: `sin fecha en rollup «${PROP_FECHA_ROLLUP}»` });
        continue;
      }
      if (unidades == null) {
        filasInvalidas.push({ idExterno: linea.id, motivo: `«${PROP_UNIDADES}» vacía` });
        continue;
      }
      if (!nombre) {
        filasInvalidas.push({ idExterno: linea.id, motivo: 'línea sin producto resoluble en el catálogo Notion' });
        continue;
      }
      const dto: PedidoDTO = {
        idExterno: linea.id,
        fuente: 'notion',
        productoCrudo: nombre,
        cantidad: unidades,
        fecha,
      };
      if (linea.last_edited_time) dto.actualizadoEn = linea.last_edited_time;
      pedidos.push(dto);
    }

    // 4) edge case tartas: encargos a medida, texto libre, cantidad 1
    if (this.config.dsTartas) {
      const tartas = await this.queryTodas(this.config.dsTartas, {
        and: [
          { property: PROP_TARTA_FECHA, date: { on_or_after: rango.desde } },
          { property: PROP_TARTA_FECHA, date: { on_or_before: rango.hasta } },
        ],
      });
      for (const tarta of tartas) {
        const estado = this.status(tarta, PROP_TARTA_ESTADO);
        if (estado && TARTA_ESTADOS_EXCLUIDOS.has(estado)) continue;
        const fecha = this.fechaPlano(tarta, PROP_TARTA_FECHA);
        if (!fecha) {
          filasInvalidas.push({ idExterno: tarta.id, motivo: 'tarta sin fecha de entrega' });
          continue;
        }
        const descripcion = this.textoLibre(tarta, PROP_TARTA_NOTAS) || this.titulo(tarta) || 'Tarta por encargo';
        const dto: PedidoDTO = {
          idExterno: tarta.id,
          fuente: 'notion',
          productoCrudo: descripcion.slice(0, 200).trim() || 'Tarta por encargo',
          cantidad: 1,
          fecha,
        };
        if (tarta.last_edited_time) dto.actualizadoEn = tarta.last_edited_time;
        pedidos.push(dto);
      }
    }

    return { pedidos, filasInvalidas };
  }

  // ---------- HTTP ----------

  private async peticion(ruta: string, body?: unknown): Promise<Record<string, unknown>> {
    const f = this.config.fetchFn ?? fetch;
    let resp: Response;
    try {
      resp = await f(`${NOTION_API}${ruta}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          'Notion-Version': NOTION_VERSION,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new ErrorFuenteProduccion('fuente_no_disponible', `sin conexión con Notion: ${String(e)}`, { causa: e });
    }
    if (resp.status === 401 || resp.status === 403) {
      throw new ErrorFuenteProduccion('credenciales', `Notion rechazó el token (${resp.status})`);
    }
    if (resp.status === 429) {
      const espera = Number(resp.headers.get('Retry-After') ?? '1') * 1000;
      throw new ErrorFuenteProduccion('rate_limit', 'Notion pide frenar (429)', { reintentarTrasMs: espera });
    }
    if (resp.status === 400 || resp.status === 404) {
      // filtro sobre propiedad inexistente/renombrada, o data source desaparecida
      const detalle = await resp.text().catch(() => '');
      throw new ErrorFuenteProduccion('contrato_roto', `Notion ${resp.status}: ${detalle.slice(0, 300)}`);
    }
    if (!resp.ok) {
      throw new ErrorFuenteProduccion('fuente_no_disponible', `Notion respondió ${resp.status}`);
    }
    return (await resp.json()) as Record<string, unknown>;
  }

  /** Query a una data source con paginación completa. */
  private async queryTodas(dataSourceId: string, filter: unknown): Promise<PaginaNotion[]> {
    const resultados: PaginaNotion[] = [];
    let cursor: string | undefined;
    do {
      const body: Record<string, unknown> = { filter, page_size: 100 };
      if (cursor) body.start_cursor = cursor;
      const r = await this.peticion(`/data_sources/${dataSourceId}/query`, body);
      const pagina = (r.results as PaginaNotion[] | undefined) ?? [];
      resultados.push(...pagina);
      cursor = r.has_more ? (r.next_cursor as string) : undefined;
    } while (cursor);
    return resultados;
  }

  private async tituloDePagina(pageId: string): Promise<string | null> {
    const r = await this.peticion(`/pages/${pageId}`);
    return this.titulo(r as unknown as PaginaNotion);
  }

  // ---------- extracción de propiedades (formas de la API de Notion) ----------

  private prop(p: PaginaNotion, nombre: string): Record<string, unknown> | undefined {
    return (p.properties as Record<string, Record<string, unknown>>)[nombre];
  }

  private numero(p: PaginaNotion, nombre: string): number | null {
    const v = this.prop(p, nombre);
    return typeof v?.number === 'number' ? (v.number as number) : null;
  }

  private relacion(p: PaginaNotion, nombre: string): string | null {
    const v = this.prop(p, nombre);
    const rel = v?.relation as { id: string }[] | undefined;
    return rel?.[0]?.id ?? null;
  }

  private fechaRollup(p: PaginaNotion, nombre: string): string | null {
    const v = this.prop(p, nombre);
    const arr = (v?.rollup as { array?: { date?: { start?: string } }[] })?.array;
    const start = arr?.[0]?.date?.start;
    return start ? start.slice(0, 10) : null;
  }

  private fechaPlano(p: PaginaNotion, nombre: string): string | null {
    const v = this.prop(p, nombre);
    const start = (v?.date as { start?: string } | null)?.start;
    return start ? start.slice(0, 10) : null;
  }

  private status(p: PaginaNotion, nombre: string): string | null {
    const v = this.prop(p, nombre);
    return ((v?.status as { name?: string } | null)?.name) ?? null;
  }

  private textoLibre(p: PaginaNotion, nombre: string): string {
    const v = this.prop(p, nombre);
    const arr = (v?.rich_text as { plain_text?: string }[] | undefined) ?? [];
    return arr.map((t) => t.plain_text ?? '').join('').trim();
  }

  private titulo(p: PaginaNotion): string | null {
    for (const v of Object.values(p.properties ?? {})) {
      const prop = v as Record<string, unknown>;
      if (prop.type === 'title') {
        const arr = (prop.title as { plain_text?: string }[] | undefined) ?? [];
        const texto = arr.map((t) => t.plain_text ?? '').join('').trim();
        return texto || null;
      }
    }
    return null;
  }
}
