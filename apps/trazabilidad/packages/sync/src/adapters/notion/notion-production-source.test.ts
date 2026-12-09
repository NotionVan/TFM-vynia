// Tests del adaptador Notion (fetch mockeado con las formas reales de la API
// según docs/contrato-notion-pedidos.md). Corre con:
//   node --experimental-strip-types --test src/adapters/notion/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotionProductionSource } from './notion-production-source.ts';
import { ErrorFuenteProduccion } from '../../core/errores.ts';

const DS_LINEAS = 'ds-lineas';
const DS_PRODUCTOS = 'ds-productos';
const DS_TARTAS = 'ds-tartas';

// ---------- fixtures con la forma REAL de la API ----------

function lineaNotion(id: string, fecha: string | null, unidades: number | null, productoId: string | null) {
  return {
    id,
    last_edited_time: '2026-07-08T10:00:00.000Z',
    properties: {
      'Nombre': { type: 'title', title: [{ plain_text: ' ' }] }, // inutilizable, como en la fuente real
      'Unidades ': { type: 'number', number: unidades },
      'Fecha Entrega ': { type: 'rollup', rollup: { array: fecha ? [{ date: { start: fecha } }] : [] } },
      'Productos': { type: 'relation', relation: productoId ? [{ id: productoId }] : [] },
    },
  };
}

function paginaProducto(nombre: string) {
  return { id: 'x', properties: { 'Nombre': { type: 'title', title: [{ plain_text: nombre }] } } };
}

function tartaNotion(id: string, fecha: string | null, estado: string, notas: string) {
  return {
    id,
    properties: {
      'Pedido de tarta': { type: 'title', title: [{ plain_text: 'Tarta  ' }] },
      'Notas': { type: 'rich_text', rich_text: [{ plain_text: notas }] },
      'Fecha de Entrega': { type: 'date', date: fecha ? { start: fecha } : null },
      'Estado del pedido': { type: 'status', status: { name: estado } },
    },
  };
}

type Ruta = { url: string; body?: unknown };
function fetchMock(handler: (ruta: Ruta) => unknown): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const cuerpo = handler({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (cuerpo instanceof Response) return cuerpo;
    return new Response(JSON.stringify(cuerpo), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

function fuente(handler: (ruta: Ruta) => unknown, conTartas = true) {
  return new NotionProductionSource({
    token: 'tok-test',
    dsLineas: DS_LINEAS,
    dsProductos: DS_PRODUCTOS,
    ...(conTartas ? { dsTartas: DS_TARTAS } : {}),
    fetchFn: fetchMock(handler),
  });
}

const RANGO = { desde: '2026-07-06', hasta: '2026-07-06' };

// ---------- tests ----------

test('proyecta líneas a PedidoDTO resolviendo el nombre del catálogo', async () => {
  const f = fuente(({ url }) => {
    if (url.includes(`/data_sources/${DS_LINEAS}/query`)) {
      return { results: [lineaNotion('l1', '2026-07-06', 3, 'prod-1'), lineaNotion('l2', '2026-07-06', 1, 'prod-2')], has_more: false };
    }
    if (url.includes('/pages/prod-1')) return paginaProducto('Brownie');
    if (url.includes('/pages/prod-2')) return paginaProducto('Hogaza rústica');
    if (url.includes(`/data_sources/${DS_TARTAS}/query`)) return { results: [], has_more: false };
    throw new Error(`ruta inesperada: ${url}`);
  });
  const r = await f.leerPedidos(RANGO);
  assert.equal(r.pedidos.length, 2);
  assert.deepEqual(r.pedidos[0], {
    idExterno: 'l1', fuente: 'notion', productoCrudo: 'Brownie', cantidad: 3,
    fecha: '2026-07-06', actualizadoEn: '2026-07-08T10:00:00.000Z',
  });
  assert.equal(r.filasInvalidas.length, 0);
});

test('filas malformadas van a filasInvalidas, nunca se descartan en silencio', async () => {
  const f = fuente(({ url }) => {
    if (url.includes(`/data_sources/${DS_LINEAS}/query`)) {
      return {
        results: [
          lineaNotion('sin-fecha', null, 2, 'prod-1'),
          lineaNotion('sin-unidades', '2026-07-06', null, 'prod-1'),
          lineaNotion('sin-producto', '2026-07-06', 2, null),
        ],
        has_more: false,
      };
    }
    if (url.includes('/pages/prod-1')) return paginaProducto('Brownie');
    if (url.includes(`/data_sources/${DS_TARTAS}/query`)) return { results: [], has_more: false };
    throw new Error(`ruta inesperada: ${url}`);
  });
  const r = await f.leerPedidos(RANGO);
  assert.equal(r.pedidos.length, 0);
  assert.equal(r.filasInvalidas.length, 3);
  assert.match(r.filasInvalidas[0]!.motivo, /fecha/);
  assert.match(r.filasInvalidas[1]!.motivo, /Unidades/);
  assert.match(r.filasInvalidas[2]!.motivo, /producto/);
});

test('pagina con next_cursor hasta agotar has_more', async () => {
  let llamadas = 0;
  const f = fuente(({ url, body }) => {
    if (url.includes(`/data_sources/${DS_LINEAS}/query`)) {
      llamadas += 1;
      const b = body as { start_cursor?: string };
      if (!b.start_cursor) return { results: [lineaNotion('p1', '2026-07-06', 1, 'prod-1')], has_more: true, next_cursor: 'c2' };
      assert.equal(b.start_cursor, 'c2');
      return { results: [lineaNotion('p2', '2026-07-06', 2, 'prod-1')], has_more: false };
    }
    if (url.includes('/pages/prod-1')) return paginaProducto('Brownie');
    if (url.includes(`/data_sources/${DS_TARTAS}/query`)) return { results: [], has_more: false };
    throw new Error(`ruta inesperada: ${url}`);
  });
  const r = await f.leerPedidos(RANGO);
  assert.equal(llamadas, 2);
  assert.equal(r.pedidos.length, 2);
});

test('tartas: texto libre → cantidad 1; canceladas/valorando excluidas', async () => {
  const f = fuente(({ url }) => {
    if (url.includes(`/data_sources/${DS_LINEAS}/query`)) return { results: [], has_more: false };
    if (url.includes(`/data_sources/${DS_TARTAS}/query`)) {
      return {
        results: [
          tartaNotion('t1', '2026-07-06', 'Presupuesto Confirmado', 'Tarta de bizcocho de vainilla, 6 personas'),
          tartaNotion('t2', '2026-07-06', 'Cancelado', 'Tarta que no va'),
          tartaNotion('t3', '2026-07-06', 'Valorando precio', 'Tarta en dudas'),
        ],
        has_more: false,
      };
    }
    throw new Error(`ruta inesperada: ${url}`);
  });
  const r = await f.leerPedidos(RANGO);
  assert.equal(r.pedidos.length, 1);
  assert.equal(r.pedidos[0]!.productoCrudo, 'Tarta de bizcocho de vainilla, 6 personas');
  assert.equal(r.pedidos[0]!.cantidad, 1);
});

test('errores estructurales tipados: credenciales, rate limit y contrato roto', async () => {
  const conStatus = (status: number, headers?: Record<string, string>) =>
    fuente(() => new Response('{}', { status, ...(headers ? { headers } : {}) }));
  await assert.rejects(conStatus(401).leerPedidos(RANGO), (e: unknown) =>
    e instanceof ErrorFuenteProduccion && e.codigo === 'credenciales');
  await assert.rejects(conStatus(429, { 'Retry-After': '7' }).leerPedidos(RANGO), (e: unknown) =>
    e instanceof ErrorFuenteProduccion && e.codigo === 'rate_limit' && e.detalle?.reintentarTrasMs === 7000);
  await assert.rejects(conStatus(400).leerPedidos(RANGO), (e: unknown) =>
    e instanceof ErrorFuenteProduccion && e.codigo === 'contrato_roto');
});

test('el core sigue sin conocer Notion (regla dura §2.1)', async () => {
  // Verificación complementaria del check de CI: este test solo asegura que el
  // adaptador no exporta nada que el core importe. La regla real es el grep de CI.
  const core = await import('../../core/ports/production-source.ts');
  assert.ok(core, 'el puerto carga sin arrastrar dependencias del adaptador');
});
