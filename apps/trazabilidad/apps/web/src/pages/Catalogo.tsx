import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { trasEscritura, useConsulta } from '../lib/consulta';
import type { Database } from '../lib/database.types';

type AlergenoUE = Database['public']['Tables']['ingredientes']['Row']['alergenos'][number];
import { BRAND, ESTADO } from '../constants/brand';
import { seccion } from '../constants/secciones';
import {
  btnPrimarioStyle,
  btnSecundarioStyle,
  h3Style,
  inputStyle,
  labelStyle,
  mutedTextStyle,
} from '../styles/shared';
import { Badge, Card, Cargando, ErrorMsg, Vacio } from '../components/ui';
import { Button, Cabecera, Vacio as VacioFiltro } from '../components/ui/index';
import { I } from '../components/Icons';
import {
  altaRapida,
  asignarRecetaAProducto,
  crearProducto,
  quitarRecetaDeProducto,
} from '../lib/rpcs';
import { FichaTecnica } from '../components/FichaTecnica';
import { BarraFiltros } from './catalogo/BarraFiltros';
import type { ChipOpcion } from './catalogo/BarraFiltros';
import {
  ALERGENOS,
  NOMBRE_ALERGENO,
  alergenosPresentes,
  conAlergenosSeleccionados,
  conFiltroEstadoIngrediente,
  conFiltroProductos,
  parseAlergenosSeleccionados,
  parseFiltroEstadoIngrediente,
  parseFiltroProductos,
  pasaFiltroAlergenos,
  pasaFiltroEstadoIngrediente,
  pasaFiltroProducto,
} from './catalogo/filtros';
import type { FiltroEstadoIngrediente, FiltroProductos } from './catalogo/filtros';

// Catálogo editable (T59): completar alérgenos/refrigerado/composición de los
// ingredientes (dato sanitario — importante para los creados al vuelo desde la
// cola de recepciones, que nacen sin alérgenos) y el nombre de los proveedores.
// También alta manual de ingredientes (feedback de Elena) vía alta_rapida —
// la misma RPC que usa la alta inline de Recepciones.
//
// Fase 4 (rediseño v2): a 1280px esto era una sola columna de ancho completo
// (735 líneas de scroll vertical) frente al grid de 3 columnas que ya usaba
// Lotes.tsx. Las tres listas pasan a <div className="grid-fichas"> con una
// <Card> por producto/ingrediente/proveedor, y se añade un buscador en la
// Cabecera. Cero cambios de lógica de datos: mismas 7 llamadas .from(),
// mismas RPC, mismo estado.

type Ingrediente = {
  id: string;
  nombre: string;
  alergenos: string[];
  refrigerado: boolean;
  composicion: string | null;
  nota_alergenos: string | null;
};
type Proveedor = { id: string; nombre: string };
type Producto = { id: string; nombre: string };
type RecetaFinal = { id: string; nombre: string };

// Los 14 alérgenos del enum alergeno_ue (D18, orden del anexo II del RGPD) y
// sus nombres viven en ./catalogo/filtros.ts (ALERGENOS/NOMBRE_ALERGENO):
// los usan tanto este componente como los predicados de filtro.

type BufIng = {
  nombre: string;
  refrigerado: boolean;
  alergenos: Set<string>;
  composicion: string;
  nota_alergenos: string;
};

const areaStyle: CSSProperties = { ...inputStyle, minHeight: 60, resize: 'vertical' };

// Clave de caché (lib/consulta.ts) de las 5 tablas del catálogo. Cada
// escritura de esta pantalla invalida TODA la caché del usuario
// (`trasEscritura()`, directamente o vía `escritura()` en lib/rpcs.ts) y
// vuelve a pedir con `recargar()` del hook — ver comentarios en cada función
// de guardado. El estado local (abajo) sigue dando feedback optimista al
// instante; `recargar()` lo reconcilia con lo que quedó guardado de verdad.
const CLAVE_CATALOGO = 'catalogo';

type CatalogoPayload = {
  ingredientes: Ingrediente[];
  proveedores: Proveedor[];
  productos: Producto[];
  recetas: RecetaFinal[];
  mapeos: Record<string, string>;
};

async function cargarCatalogo(): Promise<CatalogoPayload> {
  const [ing, prov, prod, rec, map] = await Promise.all([
    supabase
      .from('ingredientes')
      .select('id, nombre, alergenos, refrigerado, composicion, nota_alergenos')
      .eq('activo', true)
      .order('nombre'),
    supabase.from('proveedores').select('id, nombre').eq('activo', true).order('nombre'),
    supabase.from('productos').select('id, nombre').eq('activo', true).order('nombre'),
    // Solo recetas finales, validadas y vigentes: son las únicas asignables
    // (una intermedia cuelga del BOM, no del producto).
    supabase
      .from('recetas')
      .select('id, nombre')
      .eq('activa', true)
      .eq('tipo', 'final')
      .not('validada_en', 'is', null)
      .is('corregida_por', null)
      .order('nombre'),
    supabase.from('producto_mapeos').select('producto_id, receta_id').eq('activo', true),
  ]);
  if (ing.error || prov.error || prod.error || rec.error || map.error) {
    throw new Error('No se pudo cargar el catálogo. Inténtalo de nuevo en unos segundos.');
  }
  return {
    ingredientes: ing.data as unknown as Ingrediente[],
    proveedores: prov.data as Proveedor[],
    productos: prod.data as Producto[],
    recetas: rec.data as RecetaFinal[],
    mapeos: Object.fromEntries(
      (map.data as { producto_id: string; receta_id: string }[]).map((m) => [m.producto_id, m.receta_id]),
    ),
  };
}

// Sin acentos ni mayúsculas: «proveedor» encuentra «Proveedores», «harina de
// almendra» encuentra «Almendra molida», etc. \p{Diacritic} (con /u) en vez
// de un rango ̀-ͯ escrito a mano: un rango de marcas combinantes
// tecleado directamente en el fichero fuente es ilegible en cualquier editor
// (son caracteres de ancho cero) y frágil ante cualquier normalización de
// texto — la propiedad Unicode dice lo mismo sin ese riesgo.
function normaliza(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

export function Catalogo() {
  // Caché stale-while-revalidate (lib/consulta.ts): pinta al instante lo que
  // ya se había cargado en una visita anterior a esta pestaña, y revalida en
  // segundo plano. El estado local (abajo) sigue siendo la fuente de verdad
  // MIENTRAS la pantalla está montada — se sincroniza desde `payload` cuando
  // llega, y cada escritura lo edita en el sitio, igual que antes.
  const { datos: payload, cargando: cargandoCatalogo, error: errorCarga, recargar: recargarCatalogo } = useConsulta(
    CLAVE_CATALOGO,
    cargarCatalogo,
  );

  // Inicializados desde `payload` (lazy initializer): si la caché ya tenía
  // dato guardado, `payload` existe desde el primer render y no hay un frame
  // de "Cargando catálogo…" de más al volver a esta pestaña.
  const [ingredientes, setIngredientes] = useState<Ingrediente[] | null>(() => payload?.ingredientes ?? null);
  const [proveedores, setProveedores] = useState<Proveedor[] | null>(() => payload?.proveedores ?? null);
  const [productos, setProductos] = useState<Producto[] | null>(() => payload?.productos ?? null);
  const [recetas, setRecetas] = useState<RecetaFinal[] | null>(() => payload?.recetas ?? null);
  // producto_id → receta_id del mapeo ACTIVO (el que el cierre congelará).
  const [mapeos, setMapeos] = useState<Record<string, string>>(() => payload?.mapeos ?? {});
  const [creandoProd, setCreandoProd] = useState(false);
  const [nuevoProducto, setNuevoProducto] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const [editIng, setEditIng] = useState<string | null>(null);
  const [fichaAbierta, setFichaAbierta] = useState<string | null>(null);
  const [buf, setBuf] = useState<BufIng | null>(null);
  const [editProv, setEditProv] = useState<string | null>(null);
  const [bufProv, setBufProv] = useState('');

  // Alta manual de ingredientes (la de proveedores vive en Recepciones).
  const [creando, setCreando] = useState(false);
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevoRefrigerado, setNuevoRefrigerado] = useState(false);

  // Buscador (fase 4): filtra las tres listas por nombre, cliente — no toca
  // ninguna de las 7 llamadas .from() de abajo. Foco automático solo en
  // escritorio (≥720px, mismo umbral que el resto del rediseño): en móvil
  // forzar el teclado al entrar en la pantalla es peor experiencia, no mejor.
  //
  // `autoFocus` (no useRef+useEffect): el <input> del buscador no existe en
  // el DOM hasta que termina de cargar (el return de más abajo pinta
  // <Cargando/> mientras tanto), así que un efecto con deps=[] dispararía
  // ANTES de que el ref tuviera nodo — se comprobó leyendo el orden de
  // returns de este componente, no se dio por buena la primera idea. El
  // autoFocus de React sí se evalúa en el momento en que el nodo se monta de
  // verdad (justo cuando termina la carga), así que no tiene ese problema.
  const [busqueda, setBusqueda] = useState('');
  const enfocarBuscador = window.innerWidth >= 720;
  const filtroTexto = useMemo(() => normaliza(busqueda.trim()), [busqueda]);

  // Filtros (rediseño v2, filtros del catálogo): el estado vive en la URL
  // (`useSearchParams`), no en useState — así el enlace es compartible y el
  // buscador (que NO va a la URL) se distingue claramente. `filtroTexto` de
  // arriba sigue solo en estado local.
  const [searchParams, setSearchParams] = useSearchParams();
  const filtroProductos = useMemo(() => parseFiltroProductos(searchParams), [searchParams]);
  const filtroEstadoIngrediente = useMemo(
    () => parseFiltroEstadoIngrediente(searchParams),
    [searchParams],
  );
  const alergenosSeleccionados = useMemo(
    () => parseAlergenosSeleccionados(searchParams),
    [searchParams],
  );
  const hayFiltroActivoProductos = filtroProductos !== 'todos';
  const hayFiltroActivoIngredientes =
    filtroEstadoIngrediente !== 'todos' || alergenosSeleccionados.length > 0;

  function aplicarFiltroProductos(valor: string) {
    setSearchParams(conFiltroProductos(searchParams, valor as FiltroProductos), { replace: true });
  }
  function quitarFiltrosProductos() {
    setSearchParams(conFiltroProductos(searchParams, 'todos'), { replace: true });
  }
  function aplicarFiltroEstadoIngrediente(valor: string) {
    setSearchParams(
      conFiltroEstadoIngrediente(searchParams, valor as FiltroEstadoIngrediente),
      { replace: true },
    );
  }
  function toggleAlergenoFiltro(clave: string) {
    const activo = alergenosSeleccionados.includes(clave);
    const nuevos = activo
      ? alergenosSeleccionados.filter((c) => c !== clave)
      : [...alergenosSeleccionados, clave];
    setSearchParams(conAlergenosSeleccionados(searchParams, nuevos), { replace: true });
  }
  function quitarFiltrosIngredientes() {
    setSearchParams(
      conAlergenosSeleccionados(conFiltroEstadoIngrediente(searchParams, 'todos'), []),
      { replace: true },
    );
  }

  // recetaVigente (T-2, auditoría 7-sep): un producto puede tener mapeo y aun
  // asi estar mal, si su receta se retiro o se sustituyo. La usan tanto el
  // aviso de salud de mas abajo como el filtro «Receta retirada».
  const recetaVigente = useCallback(
    (id: string) => Boolean(mapeos[id]) && (recetas ?? []).some((r) => r.id === mapeos[id]),
    [mapeos, recetas],
  );

  const productosFiltrados = useMemo(() => {
    return (productos ?? []).filter((p) => {
      if (filtroTexto && !normaliza(p.nombre).includes(filtroTexto)) return false;
      return pasaFiltroProducto(filtroProductos, Boolean(mapeos[p.id]), recetaVigente(p.id));
    });
  }, [productos, filtroTexto, filtroProductos, mapeos, recetaVigente]);

  const ingredientesFiltrados = useMemo(() => {
    return (ingredientes ?? []).filter((ing) => {
      if (filtroTexto && !normaliza(ing.nombre).includes(filtroTexto)) return false;
      if (!pasaFiltroEstadoIngrediente(filtroEstadoIngrediente, ing)) return false;
      return pasaFiltroAlergenos(alergenosSeleccionados, ing);
    });
  }, [ingredientes, filtroTexto, filtroEstadoIngrediente, alergenosSeleccionados]);

  const alergenosDisponibles = useMemo(
    () => alergenosPresentes(ingredientes ?? []),
    [ingredientes],
  );

  async function crearIngrediente() {
    const nombre = nuevoNombre.trim();
    if (!nombre) {
      setError('El nombre no puede estar vacío.');
      return;
    }
    setOcupado(true);
    setError(null);
    try {
      const r = await altaRapida('ingrediente', nombre, undefined, nuevoRefrigerado);
      setIngredientes((prev) => {
        const sin = (prev ?? []).filter((i) => i.id !== r.entidad_id);
        return [
          ...sin,
          {
            id: r.entidad_id,
            nombre,
            alergenos: [],
            refrigerado: nuevoRefrigerado,
            composicion: null,
            nota_alergenos: null,
          },
        ].sort((a, b) => a.nombre.localeCompare(b.nombre));
      });
      setCreando(false);
      setNuevoNombre('');
      setNuevoRefrigerado(false);
      setAviso(`Ingrediente «${nombre}» creado. Recuerda completar sus alérgenos (dato sanitario).`);
      // `altaRapida` ya pasa por `escritura()` (lib/rpcs.ts) y ya invalidó la
      // caché: aquí solo falta que ESTA pantalla recoja lo nuevo.
      recargarCatalogo();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear el ingrediente.');
    } finally {
      setOcupado(false);
    }
  }

  async function crearProductoNuevo() {
    const nombre = nuevoProducto.trim();
    if (!nombre) {
      setError('El nombre no puede estar vacío.');
      return;
    }
    setOcupado(true);
    setError(null);
    try {
      const r = await crearProducto(nombre);
      setProductos((prev) =>
        [...(prev ?? []), { id: r.producto_id, nombre: r.nombre }].sort((a, b) =>
          a.nombre.localeCompare(b.nombre),
        ),
      );
      setCreandoProd(false);
      setNuevoProducto('');
      setAviso(
        `Producto «${nombre}» creado. Asígnale ahora su receta: sin ella, lo que se produzca saldrá como hueco en el informe del día.`,
      );
      // `crearProducto` ya pasa por `escritura()` y ya invalidó la caché.
      recargarCatalogo();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear el producto.');
    } finally {
      setOcupado(false);
    }
  }

  async function cambiarReceta(productoId: string, recetaId: string) {
    setOcupado(true);
    setError(null);
    setAviso(null);
    try {
      if (recetaId) {
        await asignarRecetaAProducto(productoId, recetaId);
        setMapeos((prev) => ({ ...prev, [productoId]: recetaId }));
      } else {
        await quitarRecetaDeProducto(productoId);
        setMapeos((prev) => {
          const { [productoId]: _quitado, ...resto } = prev;
          return resto;
        });
      }
      // Se dice explícitamente porque es contraintuitivo: el cierre congela la
      // receta en cada producción, así que esto no arregla días ya cerrados.
      setAviso('Guardado. Se aplicará a los cierres de aquí en adelante; los días ya cerrados no cambian.');
      // `asignarRecetaAProducto`/`quitarRecetaDeProducto` ya pasan por
      // `escritura()` y ya invalidaron la caché.
      recargarCatalogo();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la receta del producto.');
    } finally {
      setOcupado(false);
    }
  }

  // Sincroniza el estado local editable por IDENTIDAD de `payload` (revisión
  // de calidad-seguridad del PR, 24-sep-2026, 🔴): el guard anterior («solo
  // la primera vez que hay dato») dejaba sin aplicar cualquier revalidación
  // posterior — la lista se veía vieja el resto de la visita tras escribir
  // en OTRA pestaña. Aquí es seguro resincronizar en CADA cambio de
  // referencia: la edición en curso de un ingrediente/proveedor vive en
  // `buf`/`bufProv` (estado APARTE, no derivado de `ingredientes`/
  // `proveedores`) — el render usa `buf`/`bufProv` mientras `editIng`/
  // `editProv` está activo (ver más abajo), nunca el valor en vivo del
  // array, así que refrescar el array no pisa nada que se esté tecleando.
  // Mismo argumento para los formularios de alta (`nuevoNombre`,
  // `nuevoProducto`): estado propio, no derivado.
  const ultimoPayloadSincronizado = useRef<typeof payload>(undefined);
  useEffect(() => {
    if (!payload || payload === ultimoPayloadSincronizado.current) return;
    ultimoPayloadSincronizado.current = payload;
    setIngredientes(payload.ingredientes);
    setProveedores(payload.proveedores);
    setProductos(payload.productos);
    setRecetas(payload.recetas);
    setMapeos(payload.mapeos);
  }, [payload]);

  // La ficha técnica (FichaTecnica.tsx) escribe alérgenos fuera de esta
  // pantalla; su RPC (confirmarAlergenosFicha) ya pasa por `escritura()`
  // (lib/rpcs.ts) y ya invalidó la caché — aquí solo hace falta que ESTA
  // pantalla, ya montada, recoja lo nuevo: `recargar()` del hook, sin fetch
  // paralelo propio.
  const recargarTrasFicha = useCallback(() => {
    recargarCatalogo();
  }, [recargarCatalogo]);

  function abrirIng(i: Ingrediente) {
    setEditProv(null);
    setAviso(null);
    setError(null);
    setEditIng(i.id);
    setBuf({
      nombre: i.nombre,
      refrigerado: i.refrigerado,
      alergenos: new Set(i.alergenos),
      composicion: i.composicion ?? '',
      nota_alergenos: i.nota_alergenos ?? '',
    });
  }

  function toggleAlergeno(clave: string) {
    setBuf((b) => {
      if (!b) return b;
      const s = new Set(b.alergenos);
      if (s.has(clave)) s.delete(clave);
      else s.add(clave);
      return { ...b, alergenos: s };
    });
  }

  async function guardarIng(id: string) {
    if (!buf) return;
    if (!buf.nombre.trim()) {
      setError('El nombre no puede estar vacío.');
      return;
    }
    setOcupado(true);
    setError(null);
    const alergenos = ALERGENOS.filter((a) => buf.alergenos.has(a.clave)).map(
      (a) => a.clave as AlergenoUE,
    );
    const { error: e } = await supabase
      .from('ingredientes')
      .update({
        nombre: buf.nombre.trim(),
        refrigerado: buf.refrigerado,
        alergenos,
        composicion: buf.composicion.trim() || null,
        nota_alergenos: buf.nota_alergenos.trim() || null,
      })
      .eq('id', id);
    setOcupado(false);
    if (e) {
      setError(e.message);
      return;
    }
    setIngredientes((prev) =>
      (prev ?? [])
        .map((i) =>
          i.id === id
            ? {
                ...i,
                nombre: buf.nombre.trim(),
                refrigerado: buf.refrigerado,
                alergenos,
                composicion: buf.composicion.trim() || null,
                nota_alergenos: buf.nota_alergenos.trim() || null,
              }
            : i,
        )
        .sort((a, b) => a.nombre.localeCompare(b.nombre)),
    );
    setEditIng(null);
    setBuf(null);
    setAviso('Ingrediente actualizado.');
    // `.update()` directo (arriba): no pasa por `lib/rpcs.ts`, así que esta
    // pantalla invalida ella misma antes de recoger lo nuevo.
    trasEscritura();
    recargarCatalogo();
  }

  async function guardarProv(id: string) {
    if (!bufProv.trim()) {
      setError('El nombre no puede estar vacío.');
      return;
    }
    setOcupado(true);
    setError(null);
    const { error: e } = await supabase
      .from('proveedores')
      .update({ nombre: bufProv.trim() })
      .eq('id', id);
    setOcupado(false);
    if (e) {
      setError(e.message);
      return;
    }
    setProveedores((prev) =>
      (prev ?? [])
        .map((p) => (p.id === id ? { ...p, nombre: bufProv.trim() } : p))
        .sort((a, b) => a.nombre.localeCompare(b.nombre)),
    );
    setEditProv(null);
    setAviso('Proveedor actualizado.');
    // `.update()` directo: mismo motivo que `guardarIng`.
    trasEscritura();
    recargarCatalogo();
  }

  if (error && !ingredientes) return <ErrorMsg>{error}</ErrorMsg>;
  if (errorCarga && !ingredientes)
    return <ErrorMsg>No se pudo cargar el catálogo. Inténtalo de nuevo en unos segundos.</ErrorMsg>;
  if (cargandoCatalogo || !ingredientes || !proveedores || !productos || !recetas)
    return <Cargando texto="Cargando catálogo…" />;

  // productosFiltrados/ingredientesFiltrados ya están calculados arriba (son
  // useMemo — deben llamarse en todo render, también mientras carga). Aquí
  // solo falta proveedores, que no tiene filtros propios, y el contador.
  const proveedoresFiltrados = filtroTexto
    ? proveedores.filter((p) => normaliza(p.nombre).includes(filtroTexto))
    : proveedores;
  // Los contadores de cabecera reflejan filtros + búsqueda (no solo búsqueda,
  // como antes de esta fase): `activo` decide si se muestra «N de M» o «M».
  const contador = (filtrados: unknown[], total: unknown[], activo: boolean) =>
    activo ? `${filtrados.length} de ${total.length}` : `${total.length}`;

  return (
    <>
      <Cabecera
        titulo={seccion('catalogo').titulo}
        subtitulo="Ingredientes, proveedores y productos: la base de datos que alimenta recetas y recepciones."
        accion={
          <input
            autoFocus={enfocarBuscador}
            type="search"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar en el catálogo…"
            aria-label="Buscar producto, ingrediente o proveedor"
            style={{ ...inputStyle, minWidth: 220 }}
          />
        }
      />
      {aviso && (
        <p style={{ color: ESTADO.exito, fontWeight: 600, margin: '0 0 0.75rem' }}>{aviso}</p>
      )}
      {error && ingredientes && <ErrorMsg>{error}</ErrorMsg>}

      {(() => {
        // recetaVigente vive arriba (useCallback): la usan también el filtro
        // «Receta retirada» y productosFiltrados.
        // Sobre TODOS los productos, no solo los filtrados: es un aviso de
        // salud del catálogo, no algo que deba desaparecer al buscar/filtrar.
        const sinReceta = productos.filter((p) => !mapeos[p.id]).length;
        const conRecetaMuerta = productos.filter((p) => mapeos[p.id] && !recetaVigente(p.id)).length;
        const chipsProductos: ChipOpcion[] = [
          { valor: 'todos', etiqueta: 'Todos' },
          { valor: 'sin-receta', etiqueta: 'Sin receta', n: sinReceta },
          { valor: 'receta-retirada', etiqueta: 'Receta retirada', n: conRecetaMuerta },
        ];
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <h3 style={h3Style}>
                Productos ({contador(productosFiltrados, productos, Boolean(filtroTexto) || hayFiltroActivoProductos)})
              </h3>
              {!creandoProd && (
                <button
                  type="button"
                  style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem' }}
                  disabled={ocupado}
                  onClick={() => {
                    setAviso(null);
                    setError(null);
                    setCreandoProd(true);
                  }}
                >
                  + Nuevo producto
                </button>
              )}
            </div>
            <p style={mutedTextStyle}>
              Lo que sale del horno y se vende. Cada uno necesita su receta: es la que se
              guarda en la producción al cerrar el día, y sin ella el informe queda con un
              hueco y no se puede fijar.
              {sinReceta > 0 && (
                <>
                  {' '}
                  <strong style={{ color: ESTADO.atencion }}>
                    {sinReceta === 1
                      ? 'Hay 1 producto sin receta.'
                      : `Hay ${sinReceta} productos sin receta.`}
                  </strong>
                </>
              )}
              {conRecetaMuerta > 0 && (
                <>
                  {' '}
                  <strong style={{ color: ESTADO.error }}>
                    {conRecetaMuerta === 1
                      ? 'Y 1 con una receta que ya no está vigente: reasígnala.'
                      : `Y ${conRecetaMuerta} con una receta que ya no está vigente: reasígnalas.`}
                  </strong>
                </>
              )}
            </p>
            <BarraFiltros
              filas={[
                {
                  chips: chipsProductos,
                  activos: [filtroProductos],
                  onSeleccionar: aplicarFiltroProductos,
                },
              ]}
              hayFiltroActivo={hayFiltroActivoProductos}
              onQuitarFiltros={quitarFiltrosProductos}
            />
            {creandoProd && (
              <Card style={{ margin: '0.6rem 0 1rem' }}>
                <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <label style={{ ...labelStyle, flex: '1 1 220px' }}>
                    Nombre del producto
                    <input
                      style={inputStyle}
                      value={nuevoProducto}
                      onChange={(e) => setNuevoProducto(e.target.value)}
                      placeholder="p. ej. Bollitos miel y semillas"
                      autoFocus
                    />
                  </label>
                  <div style={{ display: 'flex', gap: '0.5rem', paddingBottom: '0.15rem' }}>
                    <button
                      type="button"
                      className="btn-shine"
                      style={{ ...btnPrimarioStyle, padding: '0.5rem 1rem' }}
                      disabled={ocupado}
                      onClick={() => void crearProductoNuevo()}
                    >
                      {I.Check({ s: 16 })} Crear
                    </button>
                    <button
                      type="button"
                      style={{ ...btnSecundarioStyle, padding: '0.5rem 1rem' }}
                      disabled={ocupado}
                      onClick={() => {
                        setCreandoProd(false);
                        setNuevoProducto('');
                      }}
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              </Card>
            )}
            {productos.length === 0 ? (
              <Vacio>Sin productos todavía.</Vacio>
            ) : productosFiltrados.length === 0 && hayFiltroActivoProductos ? (
              <VacioFiltro
                titulo={
                  filtroProductos === 'sin-receta'
                    ? 'Ningún producto sin receta.'
                    : filtroProductos === 'receta-retirada'
                      ? 'Ningún producto con receta retirada.'
                      : 'Ningún producto con estos filtros.'
                }
                accion={
                  <Button variant="texto" size="s" onClick={quitarFiltrosProductos}>
                    Quitar filtros
                  </Button>
                }
              />
            ) : productosFiltrados.length === 0 ? (
              <Vacio>Nada con «{busqueda.trim()}» en productos.</Vacio>
            ) : (
              <div className="grid-fichas grid-fichas--productos">
                {productosFiltrados.map((p, i) => (
                  <Card key={p.id} indice={i}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{p.nombre}</strong>
                      {!mapeos[p.id] && <Badge color={ESTADO.atencion}>sin receta</Badge>}
                      {mapeos[p.id] && !recetaVigente(p.id) && (
                        <Badge color={ESTADO.error}>receta no vigente</Badge>
                      )}
                    </div>
                    <label style={{ ...labelStyle, margin: '0.7rem 0 0' }}>
                      Receta
                      <select
                        style={inputStyle}
                        value={mapeos[p.id] ?? ''}
                        disabled={ocupado}
                        title={recetas.find((r) => r.id === mapeos[p.id])?.nombre ?? '— sin receta —'}
                        onChange={(e) => void cambiarReceta(p.id, e.target.value)}
                      >
                        <option value="">— sin receta —</option>
                        {mapeos[p.id] && !recetaVigente(p.id) && (
                          // Sin esta opcion el select se quedaria en blanco y
                          // pareceria que no hay nada asignado.
                          <option value={mapeos[p.id]} disabled>
                            (receta retirada o sustituida — elige otra)
                          </option>
                        )}
                        {recetas.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.nombre}
                          </option>
                        ))}
                      </select>
                    </label>
                  </Card>
                ))}
              </div>
            )}
          </>
        );
      })()}

      {(() => {
        // N sobre TODOS los ingredientes, no solo los filtrados — mismo
        // criterio que los chips de Productos.
        const sinAlergenosTotal = ingredientes.filter((i) => i.alergenos.length === 0).length;
        const refrigeradosTotal = ingredientes.filter((i) => i.refrigerado).length;
        const chipsEstado: ChipOpcion[] = [
          { valor: 'todos', etiqueta: 'Todos' },
          { valor: 'sin-alergenos', etiqueta: 'Sin alérgenos declarados', n: sinAlergenosTotal },
          { valor: 'refrigerados', etiqueta: 'Refrigerados', n: refrigeradosTotal },
        ];
        const chipsAlergeno: ChipOpcion[] = alergenosDisponibles.map((a) => ({
          valor: a.clave,
          etiqueta: a.nombre,
          n: a.n,
        }));
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginTop: '1.75rem' }}>
              <h3 style={h3Style}>
                Ingredientes ({contador(ingredientesFiltrados, ingredientes, Boolean(filtroTexto) || hayFiltroActivoIngredientes)})
              </h3>
              {!creando && (
                <button
                  type="button"
                  style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem' }}
                  disabled={ocupado}
                  onClick={() => {
                    setAviso(null);
                    setError(null);
                    setCreando(true);
                  }}
                >
                  + Nuevo ingrediente
                </button>
              )}
            </div>
            <BarraFiltros
              filas={[
                {
                  chips: chipsEstado,
                  activos: [filtroEstadoIngrediente],
                  onSeleccionar: aplicarFiltroEstadoIngrediente,
                },
                ...(chipsAlergeno.length > 0
                  ? [
                      {
                        etiqueta: 'Alérgeno',
                        chips: chipsAlergeno,
                        activos: alergenosSeleccionados,
                        onSeleccionar: toggleAlergenoFiltro,
                      },
                    ]
                  : []),
              ]}
              hayFiltroActivo={hayFiltroActivoIngredientes}
              onQuitarFiltros={quitarFiltrosIngredientes}
            />
          </>
        );
      })()}
      {creando && (
        <Card style={{ margin: '0.6rem 0 1rem' }}>
          <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={{ ...labelStyle, flex: '1 1 220px' }}>
              Nombre del ingrediente
              <input
                style={inputStyle}
                value={nuevoNombre}
                onChange={(e) => setNuevoNombre(e.target.value)}
                placeholder="p. ej. Harina de arroz integral"
                autoFocus
              />
            </label>
            <label style={{ ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: '0.4rem', paddingBottom: '0.55rem' }}>
              <input
                type="checkbox"
                checked={nuevoRefrigerado}
                onChange={(e) => setNuevoRefrigerado(e.target.checked)}
              />
              Refrigerado
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', paddingBottom: '0.15rem' }}>
              <button
                type="button"
                className="btn-shine"
                style={{ ...btnPrimarioStyle, padding: '0.5rem 1rem' }}
                disabled={ocupado}
                onClick={() => void crearIngrediente()}
              >
                {I.Check({ s: 16 })} Crear
              </button>
              <button
                type="button"
                style={{ ...btnSecundarioStyle, padding: '0.5rem 1rem' }}
                disabled={ocupado}
                onClick={() => {
                  setCreando(false);
                  setNuevoNombre('');
                }}
              >
                Cancelar
              </button>
            </div>
          </div>
          <p style={{ ...mutedTextStyle, margin: '0.5rem 0 0' }}>
            Nace sin alérgenos declarados: complétalos con «Editar» en cuanto lo crees (dato sanitario).
          </p>
        </Card>
      )}
      {ingredientes.length === 0 ? (
        <Vacio>Sin ingredientes todavía.</Vacio>
      ) : ingredientesFiltrados.length === 0 && hayFiltroActivoIngredientes ? (
        <VacioFiltro
          titulo={(() => {
            const partes: string[] = [];
            if (filtroEstadoIngrediente === 'sin-alergenos') partes.push('sin alérgenos declarados');
            if (filtroEstadoIngrediente === 'refrigerados') partes.push('refrigerado');
            if (alergenosSeleccionados.length > 0) {
              const nombres = alergenosSeleccionados.map((c) => NOMBRE_ALERGENO[c] ?? c);
              partes.push(`con ${nombres.join(' o ')}`);
            }
            return `Ningún ingrediente ${partes.join(' y ')}.`;
          })()}
          accion={
            <Button variant="texto" size="s" onClick={quitarFiltrosIngredientes}>
              Quitar filtros
            </Button>
          }
        />
      ) : ingredientesFiltrados.length === 0 ? (
        <Vacio>Nada con «{busqueda.trim()}» en ingredientes.</Vacio>
      ) : (
        <div className="grid-fichas">
          {ingredientesFiltrados.map((i) => {
            const sinAlergenos = i.alergenos.length === 0;
            const editando = editIng === i.id;
            return (
              <Card key={i.id}>
                {!editando ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{i.nombre}</strong>
                      {i.refrigerado && (
                        <Badge color={ESTADO.info} icono={I.Copo({ s: 13, c: ESTADO.info })}>
                          refrigerado
                        </Badge>
                      )}
                      {sinAlergenos && (
                        <Badge color={ESTADO.atencion} icono={I.Alerta({ s: 13, c: ESTADO.atencion })}>
                          sin alérgenos
                        </Badge>
                      )}
                    </div>
                    <div style={{ ...mutedTextStyle, marginTop: '0.3rem' }}>
                      {sinAlergenos
                        ? 'Sin alérgenos declarados — revísalo'
                        : `Alérgenos: ${i.alergenos.map((a) => NOMBRE_ALERGENO[a] ?? a).join(', ')}`}
                      {i.nota_alergenos ? ` · ${i.nota_alergenos}` : ''}
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
                      <button
                        type="button"
                        onClick={() => abrirIng(i)}
                        style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem' }}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => setFichaAbierta(fichaAbierta === i.id ? null : i.id)}
                        style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem' }}
                      >
                        {fichaAbierta === i.id ? 'Cerrar ficha' : 'Ficha técnica'}
                      </button>
                    </div>
                    {/* R4: la ficha del proveedor rellena los alérgenos, pero
                        solo tras aprobación humana (dato sanitario). */}
                    {fichaAbierta === i.id && (
                      <div style={{ marginTop: '0.7rem' }}>
                        <FichaTecnica
                          ingredienteId={i.id}
                          nombreIngrediente={i.nombre}
                          onConfirmado={() => void recargarTrasFicha()}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  buf && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                      <label style={labelStyle}>
                        Nombre
                        <input
                          style={inputStyle}
                          value={buf.nombre}
                          onChange={(e) => setBuf({ ...buf, nombre: e.target.value })}
                        />
                      </label>
                      <label style={{ ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: '0.4rem' }}>
                        <input
                          type="checkbox"
                          checked={buf.refrigerado}
                          onChange={(e) => setBuf({ ...buf, refrigerado: e.target.checked })}
                        />
                        Refrigerado
                      </label>
                      <div style={labelStyle}>
                        Alérgenos (anexo II)
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem 0.8rem', marginTop: '0.2rem' }}>
                          {ALERGENOS.map((a) => (
                            <label
                              key={a.clave}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.85rem', fontWeight: 400, color: BRAND.secundario }}
                            >
                              <input
                                type="checkbox"
                                checked={buf.alergenos.has(a.clave)}
                                onChange={() => toggleAlergeno(a.clave)}
                              />
                              {a.nombre}
                            </label>
                          ))}
                        </div>
                      </div>
                      <label style={labelStyle}>
                        Composición (subingredientes)
                        <textarea
                          style={areaStyle}
                          value={buf.composicion}
                          onChange={(e) => setBuf({ ...buf, composicion: e.target.value })}
                        />
                      </label>
                      <label style={labelStyle}>
                        Nota de alérgenos (trazas, «no apto para…»)
                        <input
                          style={inputStyle}
                          value={buf.nota_alergenos}
                          onChange={(e) => setBuf({ ...buf, nota_alergenos: e.target.value })}
                        />
                      </label>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-shine"
                          style={{ ...btnPrimarioStyle, padding: '0.5rem 1rem' }}
                          disabled={ocupado}
                          onClick={() => void guardarIng(i.id)}
                        >
                          {I.Check({ s: 16 })} Guardar
                        </button>
                        <button
                          type="button"
                          style={{ ...btnSecundarioStyle, padding: '0.5rem 1rem' }}
                          disabled={ocupado}
                          onClick={() => {
                            setEditIng(null);
                            setBuf(null);
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )
                )}
              </Card>
            );
          })}
        </div>
      )}

      <h3 style={{ ...h3Style, marginTop: '1.75rem' }}>
        Proveedores ({contador(proveedoresFiltrados, proveedores, Boolean(filtroTexto))})
      </h3>
      {proveedores.length === 0 ? (
        <Vacio>Sin proveedores todavía.</Vacio>
      ) : proveedoresFiltrados.length === 0 ? (
        <Vacio>Nada con «{busqueda.trim()}» en proveedores.</Vacio>
      ) : (
        <div className="grid-fichas">
          {proveedoresFiltrados.map((p) => (
            <Card key={p.id}>
              {editProv === p.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <input style={inputStyle} value={bufProv} onChange={(e) => setBufProv(e.target.value)} autoFocus />
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      type="button"
                      className="btn-shine"
                      style={{ ...btnPrimarioStyle, padding: '0.4rem 0.9rem' }}
                      disabled={ocupado}
                      onClick={() => void guardarProv(p.id)}
                    >
                      Guardar
                    </button>
                    <button
                      type="button"
                      style={{ ...btnSecundarioStyle, padding: '0.4rem 0.9rem' }}
                      disabled={ocupado}
                      onClick={() => setEditProv(null)}
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{p.nombre}</strong>
                  <button
                    type="button"
                    onClick={() => {
                      setEditIng(null);
                      setAviso(null);
                      setError(null);
                      setEditProv(p.id);
                      setBufProv(p.nombre);
                    }}
                    style={{ ...btnSecundarioStyle, padding: '0.25rem 0.6rem', fontSize: '0.8rem' }}
                  >
                    Editar
                  </button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
