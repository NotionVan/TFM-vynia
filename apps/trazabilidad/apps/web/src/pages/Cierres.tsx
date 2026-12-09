import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { consulta, supabase } from '../lib/supabase';
import { trasEscritura, useConsulta } from '../lib/consulta';
import {
  FaltaMigracion,
  cerrarDiaProduccion,
  confirmarAlias,
  crearCierreManual,
  crearProducto as altaProductoCatalogo,
  descartarCierre,
  matchEntidad,
  type Candidato,
  type LineaCierre,
  type ResultadoCierre,
} from '../lib/rpcs';
import { BRAND, ESTADO, FUENTE } from '../constants/brand';
import { N, seccion } from '../constants/secciones';
import { fechaDMY } from '../lib/fecha';
import { SEGUNDOS_LECTURA_TIPICOS, estadoLectura, useSondeo } from '../lib/lectura';
import {
  btnPrimarioStyle,
  btnSecundarioStyle,
  btnTextoStyle,
  cardStyle,
  h3Style,
  inputStyle,
  mutedTextStyle,
} from '../styles/shared';
import { Badge, Card, Cargando, ErrorMsg, Vacio as NotaVacia } from '../components/ui';
import { Adjunto, Button, Cabecera, Hoja, ListaAgrupada, Vacio, useVerEnMovil } from '../components/ui/index';
import { I } from '../components/Icons';
import { SubirFoto, type ResultadoSubida } from '../components/SubirFoto';
import { LineasPendientes } from '../components/LineasPendientes';
import { useMarca } from '../auth/MarcaProvider';

// Cierre del día de producción (T30/T31, núcleo del criterio de salida F1).
// La producción diaria entra por foto de la hoja de fin de jornada (pedidos +
// sobrante por producto). Aquí Javi revisa la extracción, resuelve cada producto
// contra el catálogo y cierra el día: cerrar_dia_produccion materializa una
// producción por producto con su lote interno {SLUG-YYYYMMDD}.
// Desde la 033 (VYNIA-GESTION-PEDIDOS-17) un cierre también puede nacer SIN
// foto («Cerrar un día a mano»): borrador vacío, líneas tecleadas, y se confirma
// con la misma RPC. Cierre sin `foto_path` = cierre a mano.

type Simple = { id: string; nombre: string };

type CampoTexto = { valor?: string | null };
type CampoEntero = { valor?: number | null };

type Cierre = {
  id: string;
  fecha: string;
  foto_path: string | null;
  extraccion_bruta: {
    extraccion?: {
      cabecera?: { fecha?: CampoTexto };
      lineas?: { texto_original?: string; producto_texto?: CampoTexto; pedidos?: CampoEntero; sobrante?: CampoEntero }[];
      ilegible?: boolean;
    };
    metadatos?: { valida?: boolean };
  } | null;
  creado_en: string;
};

type LineaBuffer = {
  key: string;
  texto: string;
  producto_texto: string;
  producto_id: string;
  pedidos: string;
  sobrante: string;
  match: Candidato[] | null;
  buscando: boolean;
  aprender: boolean;
  manual?: boolean; // fila añadida a mano (no vino en el OCR de la hoja)
};

const inputCelda: CSSProperties = { ...inputStyle, padding: '0.4rem 0.55rem', fontSize: '0.9rem', width: '100%' };
const thStyle: CSSProperties = {
  textAlign: 'left',
  padding: '0.4rem 0.5rem',
  borderBottom: `2px solid ${BRAND.muted}`,
  color: BRAND.secundario,
  fontFamily: FUENTE.titulo,
  fontSize: '0.78rem',
  letterSpacing: '0.03em',
  textTransform: 'uppercase',
};
const tdStyle: CSSProperties = {
  padding: '0.45rem 0.5rem',
  borderBottom: '1px solid var(--linea-suave)',
  verticalAlign: 'top',
};

let contadorKey = 0;
const nuevaKey = () => `c${(contadorKey += 1)}`;

// Día de hoy en ISO para el <input type="date"> (mismo criterio que SubirFoto).
function hoyIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const lineaVacia = (): LineaBuffer => ({
  key: nuevaKey(),
  texto: '',
  producto_texto: '',
  producto_id: '',
  pedidos: '',
  sobrante: '',
  match: null,
  buscando: false,
  aprender: false,
  manual: true,
});

// Clave de caché (lib/consulta.ts) de la lista de cierres en borrador. El
// detalle (abrir un cierre) sigue sin pasar por la caché.
const CLAVE_LISTA_CIERRES = 'cierres:lista';

async function cargarListaCierres(): Promise<Cierre[]> {
  const borr = await supabase
    .from('cierres_dia')
    .select('id, fecha, foto_path, extraccion_bruta, creado_en')
    .eq('estado', 'borrador')
    .order('fecha', { ascending: false });
  if (borr.error) throw new Error('No se pudieron cargar los cierres.');
  return borr.data as unknown as Cierre[];
}

// Firma de qué le importa a LineasPendientes (id + si ya tiene extracción):
// mientras no cambie ninguna de las dos cosas, recargar la lista de cierres
// no tiene por qué disparar sus 4 consultas otra vez.
function firmaCierres(lista: Cierre[]): string {
  return lista.map((c) => `${c.id}:${c.extraccion_bruta != null}`).join('|');
}

export function Cierres() {
  const marca = useMarca();
  // Caché stale-while-revalidate: mismo patrón que Recepciones.tsx.
  const { datos: listaPayload, cargando: cargandoLista, error: errorLista, recargar: recargarLista } = useConsulta(
    CLAVE_LISTA_CIERRES,
    cargarListaCierres,
  );
  const [cierres, setCierres] = useState<Cierre[] | null>(() => listaPayload ?? null);
  const [productos, setProductos] = useState<Simple[]>([]);
  const [sel, setSel] = useState<Cierre | null>(null);
  const anclaDetalle = useVerEnMovil(sel?.id);
  const [lineas, setLineas] = useState<LineaBuffer[]>([]);
  const [fotoUrl, setFotoUrl] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoCierre | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [pedir, setPedir] = useState<{ titulo: string; onOk: (v: string) => void } | null>(null);
  const [pedirValor, setPedirValor] = useState('');
  const [fechaManual, setFechaManual] = useState(hoyIso);
  const [creandoManual, setCreandoManual] = useState(false);

  function abrirPedir(titulo: string, inicial: string, onOk: (v: string) => void) {
    setError(null);
    setPedirValor(inicial);
    setPedir({ titulo, onOk });
  }
  function confirmarPedir() {
    if (!pedir) return;
    const cb = pedir.onOk;
    const v = pedirValor;
    setPedir(null);
    cb(v);
  }

  // Sube SOLO cuando la lista cambió de verdad (id nuevo/quitado, o una fila
  // que pasó de "leyendo" a tener extracción) — no en cada tick del sondeo.
  // El bloque de líneas pendientes de días ya cerrados
  // (components/LineasPendientes) hace 4 consultas cada vez que esto sube:
  // antes subía en CADA `cargarLista()`, y el sondeo llama a `cargarLista()`
  // cada 2 s mientras hay una hoja «leyendo» — 4 consultas de más cada 2 s
  // aunque nada hubiera cambiado. El sondeo sigue trayendo las líneas en
  // cuanto llegan: lo que cambia es que ya no repite el trabajo de
  // LineasPendientes cuando la lista es idéntica a la de hace 2 s.
  const [refresco, setRefresco] = useState(0);
  const firmaCierresRef = useRef<string>('');
  const primeraCargaLista = useRef(true);
  // Fuerza a recalcular el estado de lectura aunque la fila no cambie (tope de 3 min).
  const [, setTic] = useState(0);

  // Sincroniza el estado local por IDENTIDAD de `listaPayload` (revisión de
  // calidad-seguridad del PR, 24-sep-2026, 🔴): el guard anterior («solo la
  // primera vez que hay dato») hacía que una revalidación posterior a esa
  // primera vez —p. ej. la que dispara `recargar()` más abajo tras cerrar un
  // día— nunca llegara al estado local que se pinta. Aquí es seguro
  // resincronizar en CADA cambio de referencia: la lista de cierres no tiene
  // edición inline de fila (`lineas`/`sel` cuelgan de `abrir()`, no de esta
  // lista). La comparación de firma —que decide si sube `refresco`— vive
  // aquí ahora: antes vivía dentro del `cargarLista()` de más abajo, que
  // hacía su propio fetch; ahora ESTE es el único sitio que recibe listas
  // nuevas, vengan del montaje o de una escritura.
  const ultimoPayloadSincronizado = useRef<typeof listaPayload>(undefined);
  useEffect(() => {
    if (!listaPayload || listaPayload === ultimoPayloadSincronizado.current) return;
    ultimoPayloadSincronizado.current = listaPayload;
    setCierres(listaPayload);
    const firma = firmaCierres(listaPayload);
    if (primeraCargaLista.current || firma !== firmaCierresRef.current) {
      primeraCargaLista.current = false;
      firmaCierresRef.current = firma;
      setRefresco((n) => n + 1);
    }
  }, [listaPayload]);

  // Único camino de lectura tras escribir (igual que Recepciones.tsx):
  // `trasEscritura()` invalida TODA la caché del usuario y `recargar()` del
  // hook dispara `cargarListaCierres()` — la misma función que usa
  // `useConsulta` al montar. Sin fetch paralelo propio.
  const cargarLista = useCallback(() => {
    trasEscritura();
    recargarLista();
  }, [recargarLista]);

  useEffect(() => {
    void (async () => {
      // Sin catálogo de productos no se puede resolver ninguna línea de la
      // hoja: un desplegable vacío parece «no hay productos dados de alta».
      try {
        const data = await consulta(
          'el catálogo de productos',
          supabase.from('productos').select('id, nombre').eq('activo', true).order('nombre'),
        );
        setProductos((data as Simple[]) ?? []);
      } catch (e) {
        setError(
          `${e instanceof Error ? e.message : 'No se pudo cargar el catálogo.'} Sin él no puedes asignar productos a las líneas de la hoja.`,
        );
      }
    })();
  }, []);

  const abrir = useCallback(async (c: Cierre) => {
    setSel(c);
    setAviso(null);
    setError(null);
    setResultado(null);
    setFotoUrl(null);
    const crudas = c.extraccion_bruta?.extraccion?.lineas ?? [];
    if (!c.foto_path) {
      // Cierre a mano (033): no hay hoja que leer; se empieza con una fila.
      setLineas([lineaVacia()]);
      return;
    }
    setLineas(
      crudas.map((l) => ({
        key: nuevaKey(),
        texto: l.texto_original ?? '',
        producto_texto: l.producto_texto?.valor ?? '',
        producto_id: '',
        pedidos: l.pedidos?.valor != null ? String(l.pedidos.valor) : '',
        sobrante: l.sobrante?.valor != null ? String(l.sobrante.valor) : '',
        match: null,
        buscando: false,
        aprender: false,
      })),
    );
    if (c.foto_path) {
      try {
        const firmada = await consulta(
          'la foto de la hoja de jornada',
          supabase.storage.from('fotos').createSignedUrl(c.foto_path, 3600),
        );
        setFotoUrl(firmada?.signedUrl ?? null);
      } catch {
        setFotoUrl(null);
        setError(
          'No se ha podido cargar la foto de la hoja. No cierres el día sin verla: no habría con qué comparar las cantidades que ha leído la app.',
        );
      }
    }
  }, []);

  function editar(idx: number, campo: keyof LineaBuffer, valor: unknown) {
    setLineas((prev) => prev.map((l, i) => (i === idx ? { ...l, [campo]: valor } : l)));
  }

  // Añadir un producto que no venía en la hoja (p. ej. la hoja no lo recogió, o
  // se produjo algo extra): fila nueva donde se elige el producto del catálogo
  // y se meten pedidos/sobrante. Se empaqueta igual que las líneas del OCR.
  function agregarLineaManual() {
    setLineas((prev) => [...prev, lineaVacia()]);
  }

  function quitarLinea(idx: number) {
    setLineas((prev) => prev.filter((_, i) => i !== idx));
  }

  async function sugerirProducto(idx: number) {
    const l = lineas[idx];
    if (!l || !l.producto_texto) return;
    editar(idx, 'buscando', true);
    try {
      const m = await matchEntidad('producto', l.producto_texto);
      if (m.resultado === 'alias') {
        setLineas((prev) => prev.map((x, i) => (i === idx ? { ...x, producto_id: m.entidad_id, aprender: false, match: [], buscando: false } : x)));
      } else if (m.resultado === 'candidatos') {
        setLineas((prev) => prev.map((x, i) => (i === idx ? { ...x, match: m.candidatos, buscando: false } : x)));
      } else {
        setLineas((prev) => prev.map((x, i) => (i === idx ? { ...x, match: [], buscando: false } : x)));
      }
    } catch {
      editar(idx, 'buscando', false);
    }
  }

  function elegirCandidato(idx: number, c: Candidato) {
    setLineas((prev) => prev.map((l, i) => (i === idx ? { ...l, producto_id: c.entidad_id, aprender: true, match: null } : l)));
  }

  function crearProducto(idx: number) {
    const l = lineas[idx];
    if (!l) return;
    // Sin texto de la hoja (línea añadida a mano) no hay alias que aprender: no
    // se lo prometas en el título del diálogo.
    const titulo = l.producto_texto
      ? 'Nombre del producto (el texto de la hoja se aprende como alias)'
      : 'Nombre del producto nuevo (se da de alta en el catálogo)';
    abrirPedir(titulo, l.producto_texto, async (entrada) => {
      const nom = entrada.trim();
      if (!nom) return;
      setOcupado(true);
      setError(null);
      try {
        const r = await altaProductoCatalogo(nom);
        setProductos((prev) => [...prev, { id: r.producto_id, nombre: r.nombre }].sort((a, b) => a.nombre.localeCompare(b.nombre)));
        setLineas((prev) => prev.map((x, i) => (i === idx ? { ...x, producto_id: r.producto_id, aprender: false, match: null } : x)));
        // El alias es secundario: el producto YA existe. Si falla, se dice, pero
        // no se deshace el alta (y la próxima hoja volverá a preguntar por ese texto).
        let aliasFallo = false;
        if (l.producto_texto.trim() !== '') {
          try {
            await confirmarAlias('producto', l.producto_texto, r.producto_id);
          } catch {
            aliasFallo = true;
          }
        }
        setAviso(
          `Producto «${r.nombre}» creado y asignado.` +
            (aliasFallo ? ' No pude recordar el texto de la hoja: la próxima vez habrá que elegirlo a mano.' : '') +
            ' Asígnale su receta en Catálogo: sin ella, lo que produzcas sale como hueco en el informe del día.',
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo crear el producto.');
      } finally {
        setOcupado(false);
      }
    });
  }

  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const cantidadDe = (l: LineaBuffer) => (num(l.pedidos) ?? 0) + (num(l.sobrante) ?? 0);

  const nombreProducto = (id: string) => productos.find((p) => p.id === id)?.nombre ?? '';

  async function cerrar() {
    if (!sel) return;
    // Cierre a mano (033): no hay hoja detrás, así que una línea sin producto o
    // sin cantidad no es «algo que la foto leyó mal y se resuelve luego»: sería
    // una línea pendiente vacía, sin texto que enseñar. Se pide completarla o
    // quitarla antes de cerrar.
    if (!sel.foto_path) {
      if (lineas.length === 0) {
        setError('Añade al menos un producto con «+ Añadir producto» antes de cerrar el día.');
        return;
      }
      const incompletas = lineas.filter((l) => !l.producto_id || cantidadDe(l) <= 0).length;
      if (incompletas > 0) {
        setError(
          `${incompletas === 1 ? 'Hay 1 línea' : `Hay ${incompletas} líneas`} sin producto o sin cantidad. Complétala${incompletas === 1 ? '' : 's'} o quítala${incompletas === 1 ? '' : 's'} antes de cerrar el día.`,
        );
        return;
      }
    }
    setOcupado(true);
    setError(null);
    try {
      const payload: LineaCierre[] = lineas.map((l) => ({
        producto_id: l.producto_id || null,
        cantidad: cantidadDe(l),
        cantidad_pedidos: num(l.pedidos),
        sobrante: num(l.sobrante),
        // Una fila añadida a mano no trae texto de la hoja: si acaba pendiente,
        // que al menos diga de qué producto era.
        texto: l.texto || l.producto_texto || nombreProducto(l.producto_id),
      }));
      const r = await cerrarDiaProduccion(sel.id, payload);
      // Aprender alias de los productos aceptados por sugerencia difusa.
      for (const l of lineas) {
        if (l.aprender && l.producto_id && l.producto_texto) {
          await confirmarAlias('producto', l.producto_texto, l.producto_id);
        }
      }
      setResultado(r);
      setAviso(`Día ${fechaDMY(r.fecha)} cerrado: ${r.producciones.length} producción(es) creada(s)${r.pendientes.length ? `, ${r.pendientes.length} pendiente(s)` : ''}.`);
      setSel(null);
      await cargarLista();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cerrar el día.');
    } finally {
      setOcupado(false);
    }
  }

  function descartar() {
    if (!sel) return;
    const cierreId = sel.id;
    abrirPedir('Motivo del descarte (obligatorio)', '', async (entrada) => {
      const motivo = entrada.trim();
      if (!motivo) {
        setError('El motivo del descarte es obligatorio.');
        return;
      }
      setOcupado(true);
      try {
        await descartarCierre(cierreId, motivo);
        setAviso('Cierre descartado.');
        setSel(null);
        await cargarLista();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo descartar.');
      } finally {
        setOcupado(false);
      }
    });
  }

  // Cierre a mano (033): crea el borrador vacío del día elegido y lo abre.
  async function crearManual() {
    if (!fechaManual) {
      setError('Elige de qué día es el cierre.');
      return;
    }
    setCreandoManual(true);
    setError(null);
    setAviso(null);
    try {
      const r = await crearCierreManual(fechaManual);
      await cargarLista();
      await abrir({ id: r.cierre_id, fecha: r.fecha, foto_path: null, extraccion_bruta: null, creado_en: new Date().toISOString() });
      setAviso(`Cierre del ${fechaDMY(r.fecha)} creado. Añade los productos y pulsa «Cerrar el día».`);
    } catch (e) {
      setError(
        e instanceof FaltaMigracion
          ? 'Cerrar un día a mano todavía no está disponible: falta una actualización de la base de datos. Avisa a Javi; mientras tanto, sube la foto de la hoja.'
          : e instanceof Error
            ? e.message
            : 'No se pudo crear el cierre.',
      );
    } finally {
      setCreandoManual(false);
    }
  }

  // Tras subir la hoja: recarga la cola y abre el borrador recién creado.
  async function alSubirHoja(r: ResultadoSubida) {
    await cargarLista();
    try {
      const data = await consulta(
        'la hoja recién leída',
        supabase.from('cierres_dia').select('id, fecha, foto_path, extraccion_bruta, creado_en').eq('id', r.id).single(),
      );
      if (data) await abrir(data as unknown as Cierre);
    } catch {
      setAviso('La foto se ha subido y está en la lista de abajo, pero no se ha podido abrir. Ábrela a mano.');
    }
  }

  // Lectura en segundo plano (misma mecánica que Entradas): mientras la hoja
  // abierta no tiene extracción se relee cada 2 s; sin nada abierto, se
  // refresca la lista mientras alguna se esté leyendo.
  const lecturaSel = sel ? estadoLectura(sel) : 'lista';
  const leyendo = lecturaSel === 'leyendo';
  const hayLecturaEnLista = (cierres ?? []).some((c) => estadoLectura(c) === 'leyendo');
  useSondeo(leyendo || (!sel && hayLecturaEnLista), async () => {
    setTic((t) => t + 1);
    if (!sel) {
      // Un tick de sondeo es una LECTURA: basta revalidar la lista, sin
      // trasEscritura() (que vaciaría la caché de todas las pantallas cada 2 s).
      recargarLista();
      return;
    }
    const { data } = await supabase.from('cierres_dia').select('id, fecha, foto_path, extraccion_bruta, creado_en').eq('id', sel.id).single();
    const c = data as unknown as Cierre | null;
    if (c && c.extraccion_bruta != null) {
      await cargarLista();
      await abrir(c);
    }
  });

  if (errorLista && !cierres) return <ErrorMsg>{errorLista.message}</ErrorMsg>;
  if (cargandoLista || !cierres) return <Cargando texto="Cargando cierres…" />;

  return (
    <>
      {/* R3: separar en la interfaz lo que entra (recepciones) de lo que se
          produce (cierres), y decir cuánto espera a Elena.
          Fase 3: primero la acción — antes la pantalla abría con el título y
          tres párrafos de texto explicativo antes de llegar a ella.
          Sin huecos (esta fase): SubirFoto ya no va en la prop `accion` de
          Cabecera (una acción ancha aplastaba el título en columnas
          estrechas, pasaba en Producción) — va debajo, igual que en
          Recepciones.tsx. SubirFoto no se toca: solo cambia dónde se pinta. */}
      <Cabecera
        titulo={seccion('cierres').titulo}
        subtitulo="La foto de la hoja de fin de jornada: repasa lo leído y confirma para cerrar el día."
      />
      {/* El texto largo que explicaba el mecanismo (repasar, confirmar, qué
          crea exactamente el cierre) no se ha perdido: ya vivía TAMBIÉN en
          Ayuda (id="cierres", enlazada aquí abajo desde antes de esta fase)
          con más detalle del que había aquí. Lo que queda en pantalla es el
          estado (cuántas hojas esperan) y dos enlaces cortos. */}
      <p style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
        {cierres.length > 0 ? (
          <strong style={{ color: ESTADO.atencion }}>
            Tienes {cierres.length} {cierres.length === 1 ? 'hoja esperando' : 'hojas esperando'} tu revisión.
          </strong>
        ) : (
          <strong style={{ color: ESTADO.exito }}>No tienes ninguna pendiente.</strong>
        )}{' '}
        La mercancía que recibes de proveedor no está aquí: eso son las{' '}
        <Link to="/recepciones" style={{ color: BRAND.primario, fontWeight: 600 }}>
          {N('recepciones')}
        </Link>
        .{' '}
        <Link to="/ayuda#cierres" style={{ color: BRAND.primario, fontWeight: 600 }}>
          Cómo funciona esto
        </Link>
      </p>
      {aviso && (
        <p style={{ ...cardStyle, color: 'var(--ok)', background: 'var(--ok-bg)', borderColor: 'transparent', boxShadow: 'none', padding: '0.7rem 1rem' }}>{aviso}</p>
      )}
      {error && !sel && <ErrorMsg>{error}</ErrorMsg>}

      <SubirFoto
        tipo="hoja_jornada"
        etiqueta="Subir foto de la hoja de jornada"
        ayuda="Haz una foto de la hoja de fin de jornada (o elige una imagen o un PDF). La app lee los productos y las cantidades y te la deja abajo para repasarla: no se guarda nada hasta que confirmes."
        onSubido={alSubirHoja}
      />

      {/* Cierre a mano (033, reporte de Elena VYNIA-GESTION-PEDIDOS-17): para
          el día que no hay foto de la hoja. Crea el borrador vacío y lo abre
          abajo, con el mismo editor y el mismo «Cerrar el día» que una foto. */}
      <div className="cierre-manual" style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
        <strong style={{ color: BRAND.secundario }}>¿Sin foto de la hoja?</strong>{' '}
        <span style={mutedTextStyle}>Cierra el día a mano: eliges el día y escribes los productos.</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', marginTop: '0.5rem' }}>
          <label style={{ ...mutedTextStyle, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Día
            <input
              type="date"
              value={fechaManual}
              max={hoyIso()}
              disabled={creandoManual}
              onChange={(e) => setFechaManual(e.target.value)}
              style={{ ...inputStyle, width: 'auto', padding: '0.25rem 0.5rem' }}
            />
          </label>
          <Button variant="secundario" cargando={creandoManual} onClick={() => void crearManual()}>
            Cerrar un día a mano
          </Button>
        </div>
      </div>

      {resultado && (
        <Card style={{ marginBottom: '1rem' }}>
          <h3 style={h3Style}>Día {fechaDMY(resultado.fecha)} cerrado</h3>
          {resultado.producciones.length > 0 && (
            <ul className="plana" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', margin: '0.5rem 0' }}>
              {resultado.producciones.map((p) => (
                <li key={p.produccion_id} style={{ fontSize: '0.9rem' }}>
                  {I.Check({ s: 15, c: ESTADO.exito })} <strong>{p.producto}</strong> · lote <code>{p.lote_interno}</code> · {p.cantidad} ud
                </li>
              ))}
            </ul>
          )}
          {resultado.pendientes.length > 0 && (
            <p style={{ ...mutedTextStyle, color: ESTADO.atencion }}>
              {resultado.pendientes.length} línea(s) quedaron pendientes (sin producto o sin cantidad): {resultado.pendientes.map((x) => x.texto_crudo).filter(Boolean).join(', ')}. Resuélvelas dando de alta la producción manualmente.
            </p>
          )}
        </Card>
      )}

      {/* Líneas de la hoja que al cerrar no dieron producción: darlas de alta o
          descartarlas con motivo (migración 031). Integración sin cambios —
          fase 3 solo toca el entorno visual alrededor, no esto. */}
      <LineasPendientes productos={productos} refresco={refresco} onAviso={setAviso} />

      <div className="recepciones-layout">
        <aside>
          {cierres.length === 0 ? (
            <Vacio
              titulo="Nada pendiente"
              texto={`Sube la foto de la hoja de fin de jornada con el botón de arriba${marca.tieneBot ? ' o mándala por el bot' : ''}: aparecerá aquí para revisarla. Si no tienes la foto, «Cerrar un día a mano».`}
            />
          ) : (
            <ListaAgrupada
              grupos={[{ titulo: `Esperando tu revisión · ${cierres.length}`, items: cierres }]}
              clave={(c) => c.id}
              renderItem={(c) => {
                const activo = sel?.id === c.id;
                const invalida = c.extraccion_bruta?.metadatos?.valida === false;
                // Fila reutilizando .lista-albaranes__fila (pages/recepciones/
                // ListaAlbaranes.tsx, fase 2): es genérica — "fila clicable
                // dentro de un grupo de ListaAgrupada" — sin nada propio de
                // Entradas en la regla CSS, así que no hace falta duplicarla
                // con otro nombre para Producción.
                return (
                  <button
                    type="button"
                    onClick={() => void abrir(c)}
                    className={activo ? 'lista-albaranes__fila lista-albaranes__fila--activa' : 'lista-albaranes__fila'}
                  >
                    <span className="lista-albaranes__texto">
                      <strong>{fechaDMY(c.fecha)}</strong>
                    </span>
                    {!c.foto_path ? (
                      <Badge color={ESTADO.info}>A mano</Badge>
                    ) : estadoLectura(c) === 'leyendo' ? (
                      <Badge color={ESTADO.info}>Leyendo…</Badge>
                    ) : estadoLectura(c) === 'interrumpida' ? (
                      <Badge color={ESTADO.atencion}>Sin leer</Badge>
                    ) : invalida ? (
                      <Badge color={ESTADO.atencion}>Extracción inválida</Badge>
                    ) : (
                      <Badge color={ESTADO.info}>Para revisar</Badge>
                    )}
                  </button>
                );
              }}
            />
          )}
        </aside>

        {sel && (
          <Card>
            <div ref={anclaDetalle} className="ancla-detalle" aria-hidden="true" />
            {error && <ErrorMsg>{error}</ErrorMsg>}
            {/* Cierre a mano: sin foto no se reserva la columna del adjunto
                (mismo modificador que Recetas sin PDF). */}
            <div className={`recepcion-detalle${sel.foto_path ? '' : ' recepcion-detalle--sin-adjunto'}`}>
              <div>
                {fotoUrl ? (
                  <Adjunto url={fotoUrl} alt="Hoja de fin de jornada" className="recepcion-foto" style={{ width: '100%', borderRadius: 12, border: `1px solid ${BRAND.muted}` }} />
                ) : !sel.foto_path ? (
                  <NotaVacia>Cierre a mano: sin foto de la hoja. Escribe cada producto que se hizo ese día.</NotaVacia>
                ) : (
                  <NotaVacia>Sin foto.</NotaVacia>
                )}
              </div>

              <div>
                <p style={{ ...mutedTextStyle, marginBottom: '0.75rem' }}>
                  Día <strong style={{ color: BRAND.secundario }}>{fechaDMY(sel.fecha)}</strong>. Resuelve cada producto; la cantidad producida = pedidos + sobrante. Al cerrar se crea un lote interno por producto.
                </p>
                {leyendo && (
                  <>
                    <div className="lectura-en-curso" role="status">
                      <span className="lectura-en-curso__punto" aria-hidden="true" />
                      <div>
                        <strong>Leyendo la hoja…</strong>
                        <p>
                          Suele tardar unos {SEGUNDOS_LECTURA_TIPICOS} segundos. No hace falta esperar aquí: los
                          productos aparecerán solos en esta hoja.
                        </p>
                      </div>
                    </div>
                    {[0, 1, 2].map((i) => <div key={i} className="lectura-esqueleto" aria-hidden="true" />)}
                  </>
                )}
                {lecturaSel === 'interrumpida' && (
                  <NotaVacia>
                    La lectura de esta foto no llegó a terminar. Añade los productos a mano con «+ Añadir producto»,
                    mirando la foto, o descarta esta hoja y vuelve a subirla.
                  </NotaVacia>
                )}
                {!leyendo && (
                <table className="tabla-fichas" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                  <thead>
                    <tr>
                      <th style={thStyle}>Texto de la hoja</th>
                      <th style={thStyle}>Producto</th>
                      <th style={thStyle}>Pedidos</th>
                      <th style={thStyle}>Sobrante</th>
                      <th style={thStyle}>= Producido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lineas.map((l, idx) => (
                      <tr key={l.key}>
                        <td data-etiqueta="Texto de la hoja" style={{ ...tdStyle, maxWidth: 200, fontSize: '0.82rem', color: BRAND.texto2 }}>
                          {l.manual ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                              <em style={mutedTextStyle}>añadido a mano</em>
                              <button type="button" onClick={() => quitarLinea(idx)} style={{ ...btnTextoStyle, padding: '0.15rem 0.5rem', fontSize: '0.74rem', minHeight: 'auto', color: ESTADO.error }}>
                                quitar
                              </button>
                            </span>
                          ) : (
                            l.texto || l.producto_texto
                          )}
                          {/* Toda linea sin producto resuelto ofrece «+ crear»: también la que
                              se añade a mano con «+ Añadir producto», que nace sin
                              `producto_texto`. Antes el bloque entero dependía de que hubiera
                              texto de la hoja, así que el único camino que el propio texto de
                              ayuda recomienda para «lo que no salía en la hoja» era un callejón
                              sin salida cuando el producto aún no estaba en el catálogo
                              (VYNIA-GESTION-PEDIDOS-1D y -1E: los bollitos de trigo sarraceno y
                              los viñacaos no estaban dados de alta). «sugerir» y los parecidos
                              SÍ necesitan texto de la hoja: buscan por ese texto. */}
                          {!l.producto_id && (
                            <div style={{ marginTop: '0.35rem', display: 'flex', flexWrap: 'wrap', gap: '0.3rem', alignItems: 'center' }}>
                              {l.producto_texto && (
                                <button type="button" disabled={l.buscando} style={{ ...btnSecundarioStyle, padding: '0.2rem 0.55rem', fontSize: '0.76rem', minHeight: 36 }} onClick={() => void sugerirProducto(idx)}>
                                  {l.buscando ? 'buscando…' : 'sugerir'}
                                </button>
                              )}
                              {l.producto_texto && l.match?.length === 0 && <span style={mutedTextStyle}>sin parecido</span>}
                              <button type="button" disabled={ocupado} onClick={() => crearProducto(idx)} style={{ ...btnSecundarioStyle, padding: '0.2rem 0.55rem', fontSize: '0.76rem', minHeight: 36 }}>
                                + crear
                              </button>
                              {l.match?.map((c) => (
                                <button
                                  key={c.entidad_id}
                                  type="button"
                                  onClick={() => elegirCandidato(idx, c)}
                                  style={{ border: `1px solid ${BRAND.primario}`, color: BRAND.primario, background: BRAND.primarioSuave, borderRadius: 999, padding: '0.15rem 0.55rem', fontSize: '0.76rem', cursor: 'pointer', minHeight: 36 }}
                                >
                                  {c.nombre} <em style={{ ...mutedTextStyle, fontStyle: 'normal' }}>{c.score.toFixed(2)}</em>
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td data-etiqueta="Producto" style={tdStyle}>
                          <select
                            style={{ ...inputCelda, borderColor: l.producto_id ? BRAND.muted : ESTADO.atencion }}
                            value={l.producto_id}
                            onChange={(e) => editar(idx, 'producto_id', e.target.value)}
                          >
                            <option value="">— sin resolver —</option>
                            {productos.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.nombre}
                              </option>
                            ))}
                          </select>
                          {l.aprender && l.producto_id && (
                            <span style={{ ...mutedTextStyle, display: 'block', marginTop: '0.2rem' }}>aprende «{l.producto_texto.slice(0, 18)}…»</span>
                          )}
                        </td>
                        <td data-etiqueta="Pedidos" style={tdStyle}>
                          <input type="number" min="0" value={l.pedidos} onChange={(e) => editar(idx, 'pedidos', e.target.value)} style={{ ...inputCelda, width: '4.5rem' }} />
                        </td>
                        <td data-etiqueta="Sobrante" style={tdStyle}>
                          <input type="number" min="0" value={l.sobrante} onChange={(e) => editar(idx, 'sobrante', e.target.value)} style={{ ...inputCelda, width: '4.5rem' }} />
                        </td>
                        <td data-etiqueta="= Producido" style={{ ...tdStyle, fontFamily: FUENTE.titulo, color: BRAND.secundario }}>{cantidadDe(l)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                )}
                {!leyendo && (
                <button
                  type="button"
                  onClick={agregarLineaManual}
                  style={{ ...btnSecundarioStyle, padding: '0.35rem 0.8rem', fontSize: '0.85rem', margin: '0.6rem 0' }}
                >
                  + Añadir producto
                </button>
                )}
                {sel.foto_path ? (
                <p style={{ ...mutedTextStyle, margin: '0.75rem 0' }}>
                  ¿Produjiste algo que no salía en la hoja (o que no se leyó)? Pulsa <strong>«+ Añadir producto»</strong> y elígelo del desplegable; si aún no está en el catálogo, pulsa <strong>«+ crear»</strong> en esa misma fila. Las líneas sin producto o con producido = 0 quedan como pendientes (no bloquean el cierre; se resuelven después dando de alta la producción). Un 0 explícito en «sobrante» es legítimo; una casilla vacía es ausente.
                </p>
                ) : (
                <p style={{ ...mutedTextStyle, margin: '0.75rem 0' }}>
                  Una fila por producto: elígelo del desplegable (si no está en el catálogo, <strong>«+ crear»</strong>) y escribe pedidos y sobrante (producido = pedidos + sobrante). Pulsa <strong>«+ Añadir producto»</strong> para cada uno más. Si te equivocas de día, <strong>Descartar</strong> y vuelve a crearlo.
                </p>
                )}

                <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button type="button" className="btn-shine" style={btnPrimarioStyle} disabled={ocupado || leyendo} onClick={() => void cerrar()}>
                    {I.Check({ s: 17 })} Cerrar el día
                  </button>
                  <button type="button" style={{ ...btnTextoStyle, color: ESTADO.error }} disabled={ocupado || leyendo} onClick={() => descartar()}>
                    Descartar
                  </button>
                </div>
              </div>
            </div>
          </Card>
        )}
      </div>

      {/* Overlay migrado a Hoja (fase 3): antes rgba(27, 28, 57, 0.35) hardcodeado
          aquí, mismo cambio que ya hizo LineasPendientes.tsx en la fase 2. */}
      <Hoja abierta={!!pedir} onCerrar={() => setPedir(null)} titulo={pedir?.titulo ?? ''}>
        {pedir && (
          <div className="pedir-modal">
            <input
              autoFocus
              className="input-nativo"
              value={pedirValor}
              onChange={(e) => setPedirValor(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') confirmarPedir();
              }}
            />
            <div className="pedir-modal__acciones">
              <Button variant="secundario" onClick={() => setPedir(null)}>
                Cancelar
              </Button>
              <Button variant="primario" onClick={() => confirmarPedir()}>
                Aceptar
              </Button>
            </div>
          </div>
        )}
      </Hoja>
    </>
  );
}
