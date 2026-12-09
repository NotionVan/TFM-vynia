import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { consulta, supabase } from '../lib/supabase';
import { trasEscritura, useConsulta } from '../lib/consulta';
import {
  altaRapida,
  anularRecepcion,
  confirmarAlias,
  confirmarRecepcion,
  descartarRecepcion,
  matchEntidad,
  quitarLineaRecepcion,
  type Candidato,
} from '../lib/rpcs';
import { BRAND, ESTADO, mezcla } from '../constants/brand';
import { N, seccion } from '../constants/secciones';
import { avisoCaducidadAntesDeEntrada, fechaDMY } from '../lib/fecha';
import { SEGUNDOS_LECTURA_TIPICOS, estadoLectura, useSondeo } from '../lib/lectura';
import { cardStyle } from '../styles/shared';
import { Badge, Cargando, ErrorMsg, TituloPantalla, Vacio as NotaVacia } from '../components/ui';
import { Adjunto, Button, Cabecera, FechaInput, Field, Hoja, Select, Vacio } from '../components/ui/index';
import type { SelectOpcion } from '../components/ui/index';
import { SubirFoto, type ResultadoSubida } from '../components/SubirFoto';
import { useMarca } from '../auth/MarcaProvider';
import { I } from '../components/Icons';
import { ListaAlbaranes } from './recepciones/ListaAlbaranes';
import { LineaAlbaran } from './recepciones/LineaAlbaran';
import { BarraAcciones } from './recepciones/BarraAcciones';
import { ETIQUETA_TIPO, MOTIVO_ILEGIBLE, explicacionRechazo, type FotoBorrador, type LineaBuffer, type Recepcion, type Simple } from './recepciones/tipos';

// La cola de revisión OCR (T48/T49 base): los borradores creados por la Edge
// Function extraer-documento (foto → extracción). Javi revisa foto vs
// extracción, resuelve ingredientes contra el catálogo (aprendiendo alias) y
// confirma o descarta. La confirmación exige, por línea, ingrediente + nº de
// lote + caducidad (lo valida la BD); aquí solo se guía.
//
// Rediseño v2 / fase 2: esta pantalla es la que arrancó el rediseño (tabla de
// inputs recortada a 1280px, detalle de 4 líneas midiendo ~7644px en móvil).
// La lógica de datos (abajo) es IDÉNTICA a como estaba: solo cambia cómo se
// pinta, ahora con las piezas de components/ui/ y tres ficheros nuevos bajo
// pages/recepciones/ (LineaAlbaran, ListaAlbaranes, BarraAcciones).

const SELECT_RECEPCION =
  'id, tenant_id, tipo_documento, estado, fecha, proveedor_id, check_etiquetado_sg, temperatura_estado, temperatura_rango, foto_path, extraccion_bruta, creado_en';

// Clave provisional de una línea que aún no está en la BD.
let contadorNuevas = 0;

// Clave de caché (lib/consulta.ts) de la lista de recepciones (borradores +
// confirmadas recientes). Los DETALLES (abrir un albarán) siguen sin pasar
// por la caché: `abrir()` lee siempre en fresco.
const CLAVE_LISTA_RECEPCIONES = 'recepciones:lista';

type ListaRecepciones = { borradores: Recepcion[]; confirmadas: Recepcion[] };

async function cargarListaRecepciones(): Promise<ListaRecepciones> {
  // Las dos consultas no dependen una de otra: en paralelo.
  const [bRes, cRes] = await Promise.all([
    supabase.from('recepciones').select(SELECT_RECEPCION).eq('estado', 'borrador').order('creado_en', { ascending: false }),
    // Los confirmados recientes, para poder anularlos o quitarles un producto.
    supabase
      .from('recepciones')
      .select(SELECT_RECEPCION)
      .eq('estado', 'confirmada')
      .order('fecha', { ascending: false, nullsFirst: false })
      .limit(40),
  ]);
  if (bRes.error) throw new Error('No se pudieron cargar los borradores.');
  if (cRes.error) {
    // No bloquea la cola de revisión, pero no se calla: si esta lista sale
    // vacía por un error parece que no hay ningún albarán confirmado.
    throw new Error('No se pudieron cargar los albaranes ya confirmados. Vuelve a entrar en unos segundos.');
  }
  return {
    borradores: bRes.data as unknown as Recepcion[],
    confirmadas: (cRes.data as unknown as Recepcion[]) ?? [],
  };
}

export function Recepciones() {
  const marca = useMarca();
  // Caché stale-while-revalidate: pinta al instante la lista de una visita
  // anterior y revalida al montar. El estado local sigue siendo la fuente de
  // verdad mientras la pantalla está montada (igual que en Catalogo.tsx):
  // `cargarLista()` (usada tras cada escritura y por el sondeo) invalida la
  // caché y vuelve a pedir, sin depender del flag `cargando` del hook — así
  // no hay pantalla de carga de más en cada recarga tras escribir.
  const { datos: listaPayload, cargando: cargandoLista, error: errorLista, recargar: recargarLista } = useConsulta(
    CLAVE_LISTA_RECEPCIONES,
    cargarListaRecepciones,
  );
  const [borradores, setBorradores] = useState<Recepcion[] | null>(() => listaPayload?.borradores ?? null);
  const [confirmadas, setConfirmadas] = useState<Recepcion[]>(() => listaPayload?.confirmadas ?? []);
  const [ingredientes, setIngredientes] = useState<Simple[]>([]);
  const [proveedores, setProveedores] = useState<Simple[]>([]);
  const [sel, setSel] = useState<Recepcion | null>(null);
  const [lineas, setLineas] = useState<LineaBuffer[]>([]);
  const [fotoUrl, setFotoUrl] = useState<string | null>(null);
  const [fotos, setFotos] = useState<FotoBorrador[]>([]);
  const [proveedorId, setProveedorId] = useState('');
  const [fecha, setFecha] = useState('');
  const [checkSg, setCheckSg] = useState(false);
  // Cadena de frío (APPCC): con refrigerados en el albarán, la BD exige
  // temperatura 'registrada' (+ rango) o 'pendiente' explícito al confirmar.
  const [tempEstado, setTempEstado] = useState<Recepcion['temperatura_estado']>('no_aplica');
  const [tempRango, setTempRango] = useState('');
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  // Modal de entrada propio (sustituye a window.prompt): un campo de texto y,
  // cuando se pide, una casilla. La usa el alta de ingrediente para preguntar
  // si va en frío: sin ella el ingrediente nacía `refrigerado = false`, que es
  // afirmar «no necesita cadena de frío» sin que nadie lo haya dicho.
  const [pedir, setPedir] = useState<{
    titulo: string;
    casilla?: string;
    onOk: (v: string, marcado: boolean) => void;
  } | null>(null);
  const [pedirValor, setPedirValor] = useState('');
  const [pedirMarcado, setPedirMarcado] = useState(false);

  function abrirPedir(
    titulo: string,
    inicial: string,
    onOk: (v: string, marcado: boolean) => void,
    casilla?: string,
  ) {
    setError(null);
    setPedirValor(inicial);
    setPedirMarcado(false);
    setPedir({ titulo, onOk, ...(casilla ? { casilla } : {}) });
  }
  function confirmarPedir() {
    if (!pedir) return;
    const cb = pedir.onOk;
    const v = pedirValor;
    const marcado = pedirMarcado;
    setPedir(null);
    cb(v, marcado);
  }

  // Sincroniza el estado local con la caché por IDENTIDAD de `listaPayload`
  // (revisión de calidad-seguridad del PR, 24-sep-2026, 🔴): antes el guard
  // era «solo la primera vez que hay dato», así que una revalidación que
  // llegara DESPUÉS de esa primera vez (p. ej. al confirmar una recepción en
  // otra pestaña y volver a esta) nunca se aplicaba al estado local que se
  // pinta — la lista se veía vieja el resto de la visita. Aquí es seguro
  // resincronizar en CADA cambio de referencia: la lista de recepciones no
  // tiene edición inline de fila (los únicos campos editables — `lineas`,
  // `proveedorId`, etc. — cuelgan de `sel`, que se llena con `abrir()`, no
  // con esta lista), así que no hay ningún formulario abierto que una
  // resincronización pueda pisar a mitad de edición.
  const ultimoPayloadSincronizado = useRef<typeof listaPayload>(undefined);
  useEffect(() => {
    if (!listaPayload || listaPayload === ultimoPayloadSincronizado.current) return;
    ultimoPayloadSincronizado.current = listaPayload;
    setBorradores(listaPayload.borradores);
    setConfirmadas(listaPayload.confirmadas);
  }, [listaPayload]);

  // Único camino de lectura tras escribir: `trasEscritura()` (lib/consulta.ts)
  // invalida TODA la caché del usuario (no solo esta clave: confirmar una
  // recepción crea lotes, que también deja vieja la caché de Lotes y del
  // Dashboard) y `recargar()` del propio hook dispara una nueva llamada a
  // `cargarListaRecepciones()` — la MISMA función que ya usa `useConsulta` al
  // montar. Ya no hay un fetch paralelo propio compitiendo con el del hook.
  const cargarLista = useCallback(() => {
    trasEscritura();
    recargarLista();
  }, [recargarLista]);

  useEffect(() => {
    void (async () => {
      const [ing, prov] = await Promise.all([
        supabase.from('ingredientes').select('id, nombre').eq('activo', true).order('nombre'),
        supabase.from('proveedores').select('id, nombre').eq('activo', true).order('nombre'),
      ]);
      // Un catálogo que no carga deja los desplegables vacíos, y eso se lee
      // como «no hay nada dado de alta» → «pues lo creo otra vez», duplicando.
      if (ing.error || prov.error) {
        setError('No se pudo cargar el catálogo de ingredientes y proveedores. No des nada de alta hasta que cargue: podrías duplicar lo que ya existe.');
        return;
      }
      setIngredientes((ing.data as Simple[]) ?? []);
      setProveedores((prov.data as Simple[]) ?? []);
    })();
  }, []);

  const abrir = useCallback(async (r: Recepcion) => {
    setSel(r);
    setAviso(null);
    setError(null);
    setProveedorId(r.proveedor_id ?? '');
    setFecha(r.fecha ?? '');
    setCheckSg(r.check_etiquetado_sg ?? false);
    setTempEstado(r.temperatura_estado ?? 'no_aplica');
    setTempRango(r.temperatura_rango ?? '');
    setFotoUrl(null);
    setFotos([]);
    setLineas([]);

    // Las líneas, la foto principal y (si es un ticket Mercadona) las fotos
    // de ticket/etiquetas no dependen unas de otras: se piden las tres EN
    // PARALELO. Cada bloque atrapa su propio error sin cortar a los demás —
    // antes, un fallo al leer las líneas cortaba con un `return` temprano y
    // ni la foto ni las fotos del ticket llegaban a pedirse.

    // Si esto falla hay que decirlo: un albarán al que no se le pudieron
    // cargar las líneas se ve idéntico a uno que no traía ninguna.
    const cargarLineas = async () => {
      try {
        const ls = await consulta(
          'las líneas de este albarán',
          supabase
            .from('recepcion_lineas')
            .select('id, descripcion_original, ingrediente_id, n_lote, caducidad, cantidad, unidad, confianza, extraido')
            .eq('recepcion_id', r.id)
            .is('corregida_por', null)
            .is('anulada_en', null)
            .order('creado_en'),
        );
        setLineas(
          ((ls as unknown as Record<string, unknown>[]) ?? []).map((l) => ({
            id: l.id as string,
            descripcion_original: (l.descripcion_original as string) ?? '',
            ingrediente_id: (l.ingrediente_id as string) ?? '',
            n_lote: (l.n_lote as string) ?? '',
            caducidad: (l.caducidad as string) ?? '',
            cantidad: l.cantidad != null ? String(l.cantidad) : '',
            unidad: (l.unidad as string) ?? '',
            confianza: (l.confianza as Record<string, number | null>) ?? null,
            aprender: false,
            match: null,
            buscando: false,
            nueva: false,
            manual: (l.extraido as { origen?: string } | null)?.origen === 'manual',
          })),
        );
      } catch (e) {
        setError(
          `${e instanceof Error ? e.message : 'No se pudieron cargar las líneas.'} Vuelve a abrirlo; si sigue igual, no lo confirmes y avisa a Javi.`,
        );
      }
    };

    // La foto no bloquea la pantalla, pero su ausencia NO puede pasar por
    // «este albarán no tenía foto»: toda la revisión consiste en contrastar la
    // foto contra lo que leyó la app.
    const cargarFotoPrincipal = async () => {
      if (!r.foto_path) return;
      try {
        const firmada = await consulta(
          'la foto del albarán',
          supabase.storage.from('fotos').createSignedUrl(r.foto_path, 3600),
        );
        setFotoUrl(firmada?.signedUrl ?? null);
      } catch {
        setFotoUrl(null);
        setError(
          'No se ha podido cargar la foto del albarán. No confirmes sin verla: no habría con qué comparar lo que ha leído la app.',
        );
      }
    };

    // Mercadona: ticket + etiquetas. Mismo criterio que arriba — si no se
    // pueden cargar hay que decirlo, no dejar la pantalla como si no hubiera.
    const cargarFotosTicket = async () => {
      if (r.tipo_documento !== 'ticket_mercadona') return;
      try {
        const fs = await consulta(
          'las fotos del ticket y de las etiquetas',
          supabase
            .from('recepcion_fotos')
            .select('id, tipo, storage_path')
            .eq('recepcion_id', r.id)
            .order('creado_en'),
        );
        const rutas = (fs as unknown as { id: string; tipo: 'ticket' | 'etiqueta'; storage_path: string }[]) ?? [];
        if (rutas.length === 0) {
          setFotos([]);
          return;
        }
        // createSignedUrls (plural): una sola llamada de red para todas las
        // fotos del ticket, en vez de N `createSignedUrl` una a una.
        const { data: firmadas } = await supabase.storage
          .from('fotos')
          .createSignedUrls(rutas.map((f) => f.storage_path), 3600);
        setFotos(rutas.map((f, i) => ({ id: f.id, tipo: f.tipo, url: firmadas?.[i]?.signedUrl ?? null })));
      } catch (e) {
        setError(
          `${e instanceof Error ? e.message : 'No se pudieron cargar las fotos.'} No confirmes sin verlas: los nº de lote se copian de las etiquetas.`,
        );
      }
    };

    await Promise.all([cargarLineas(), cargarFotoPrincipal(), cargarFotosTicket()]);
  }, []);

  // «+ Añadir producto»: una fila en blanco con las mismas columnas que las que
  // lee el modelo. No toca la BD hasta «Guardar cambios» o «Confirmar»
  // (restricción #4: nada se guarda sin que la persona lo confirme).
  function anadirLinea() {
    contadorNuevas += 1;
    setLineas((prev) => [
      ...prev,
      {
        id: `nueva-${contadorNuevas}`,
        descripcion_original: '',
        ingrediente_id: '',
        n_lote: '',
        caducidad: '',
        cantidad: '',
        unidad: '',
        confianza: null,
        aprender: false,
        match: null,
        buscando: false,
        nueva: true,
        manual: true,
      },
    ]);
  }

  function editarLinea(idx: number, campo: keyof LineaBuffer, valor: unknown) {
    setLineas((prev) => prev.map((l, i) => (i === idx ? { ...l, [campo]: valor } : l)));
  }

  async function sugerirIngrediente(idx: number) {
    const linea = lineas[idx];
    if (!linea) return;
    editarLinea(idx, 'buscando', true);
    try {
      const m = await matchEntidad('ingrediente', linea.descripcion_original);
      if (m.resultado === 'alias') {
        setLineas((prev) =>
          prev.map((l, i) =>
            i === idx ? { ...l, ingrediente_id: m.entidad_id, aprender: false, match: [], buscando: false } : l,
          ),
        );
      } else if (m.resultado === 'candidatos') {
        editarLinea(idx, 'match', m.candidatos);
        editarLinea(idx, 'buscando', false);
      } else {
        editarLinea(idx, 'match', []);
        editarLinea(idx, 'buscando', false);
      }
    } catch {
      editarLinea(idx, 'buscando', false);
    }
  }

  function elegirCandidato(idx: number, c: Candidato) {
    // Aceptar una sugerencia difusa = aprender el alias al guardar.
    setLineas((prev) =>
      prev.map((l, i) => (i === idx ? { ...l, ingrediente_id: c.entidad_id, aprender: true, match: null } : l)),
    );
  }

  async function sugerirProveedor() {
    const texto = sel?.extraccion_bruta?.extraccion?.cabecera?.proveedor?.valor;
    if (!texto) return;
    const m = await matchEntidad('proveedor', texto);
    if (m.resultado === 'alias') setProveedorId(m.entidad_id);
    else if (m.resultado === 'candidatos' && m.candidatos[0]) setProveedorId(m.candidatos[0].entidad_id);
    else setAviso(`Sin proveedor parecido a «${texto}» — pulsa «+ crear» para darlo de alta.`);
  }

  // Alta rápida inline: crea la entidad + aprende el alias del texto del documento.
  function crearProveedor() {
    abrirPedir('Nombre del proveedor a crear', proveedorTexto ?? '', async (entrada) => {
      const nombre = entrada.trim();
      if (!nombre) return;
      setOcupado(true);
      setError(null);
      try {
        const r = await altaRapida('proveedor', nombre, proveedorTexto ?? undefined);
        setProveedores((prev) =>
          [...prev, { id: r.entidad_id, nombre }].sort((a, b) => a.nombre.localeCompare(b.nombre)),
        );
        setProveedorId(r.entidad_id);
        setAviso(`Proveedor «${nombre}» creado y seleccionado.`);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo crear el proveedor.');
      } finally {
        setOcupado(false);
      }
    });
  }

  function crearIngrediente(idx: number) {
    const linea = lineas[idx];
    if (!linea) return;
    abrirPedir(
      'Nombre del ingrediente (edítalo a su forma limpia; el texto del albarán se aprende como alias)',
      linea.descripcion_original,
      async (entrada, refrigerado) => {
        const nombre = entrada.trim();
        if (!nombre) return;
        setOcupado(true);
        setError(null);
        try {
          const r = await altaRapida('ingrediente', nombre, linea.descripcion_original, refrigerado);
          setIngredientes((prev) =>
            [...prev, { id: r.entidad_id, nombre }].sort((a, b) => a.nombre.localeCompare(b.nombre)),
          );
          setLineas((prev) =>
            prev.map((l, i) => (i === idx ? { ...l, ingrediente_id: r.entidad_id, aprender: false, match: null } : l)),
          );
          setAviso(
            refrigerado
              ? `Ingrediente «${nombre}» creado y asignado, marcado como refrigerado: esta recepción te pedirá la temperatura.`
              : `Ingrediente «${nombre}» creado y asignado.`,
          );
        } catch (e) {
          setError(e instanceof Error ? e.message : 'No se pudo crear el ingrediente.');
        } finally {
          setOcupado(false);
        }
      },
      'Va en frío (nevera o congelador)',
    );
  }

  async function guardar(): Promise<boolean> {
    if (!sel) return false;
    // Una fila nueva sin nada escrito no es un borrador de línea, es un olvido:
    // se avisa antes de escribir nada, en vez de descartarla en silencio.
    const vacia = lineas.findIndex(
      (l) =>
        l.nueva &&
        !l.descripcion_original.trim() &&
        !l.ingrediente_id &&
        !l.n_lote.trim() &&
        !l.caducidad &&
        !l.cantidad &&
        !l.unidad.trim(),
    );
    if (vacia >= 0) {
      setError(`La línea ${vacia + 1} está en blanco: rellénala o quítala con «Quitar».`);
      return false;
    }
    setOcupado(true);
    setError(null);
    // Los ids de las filas nuevas se sustituyen por los reales según se
    // insertan, y se aplican en el `finally` aunque algo falle a medias: un
    // segundo «Guardar» no debe duplicar las que ya entraron.
    const idsReales = new Map<string, string>();
    try {
      const { error: eCab } = await supabase
        .from('recepciones')
        .update({
          proveedor_id: proveedorId || null,
          fecha: fecha || null,
          check_etiquetado_sg: checkSg,
          temperatura_estado: tempEstado,
          temperatura_rango: tempEstado === 'registrada' ? tempRango.trim() || null : null,
        })
        .eq('id', sel.id);
      if (eCab) throw new Error(eCab.message);

      for (const l of lineas) {
        const campos = {
          ingrediente_id: l.ingrediente_id || null,
          n_lote: l.n_lote.trim() || null,
          caducidad: l.caducidad || null,
          cantidad: l.cantidad ? Number(l.cantidad) : null,
          unidad: l.unidad.trim() || null,
        };
        if (l.nueva) {
          // `descripcion_original` es NOT NULL: sin texto del documento se usa
          // el nombre del ingrediente elegido (la validación de arriba ya
          // garantiza que hay una de las dos cosas o algún otro campo).
          const texto =
            l.descripcion_original.trim() ||
            nombreIngrediente(l.ingrediente_id) ||
            'Producto añadido a mano';
          const { data: fila, error: eI } = await supabase
            .from('recepcion_lineas')
            .insert({
              tenant_id: sel.tenant_id,
              recepcion_id: sel.id,
              descripcion_original: texto,
              ...campos,
              extraido: { origen: 'manual' },
            })
            .select('id')
            .single();
          if (eI) throw new Error(eI.message);
          idsReales.set(l.id, (fila as { id: string }).id);
        } else {
          const { error: eL } = await supabase
            .from('recepcion_lineas')
            .update(l.manual ? { ...campos, descripcion_original: l.descripcion_original.trim() || 'Producto añadido a mano' } : campos)
            .eq('id', l.id);
          if (eL) throw new Error(eL.message);
        }
        if (l.aprender && l.ingrediente_id && l.descripcion_original) {
          await confirmarAlias('ingrediente', l.descripcion_original, l.ingrediente_id);
        }
      }
      // `.update()`/`.insert()` directos (arriba): no pasan por `lib/rpcs.ts`,
      // así que esta pantalla tiene que invalidar la caché ella misma. No
      // todas las llamadas a `guardar()` pasan luego por `cargarLista()` (el
      // botón «Guardar cambios» de BarraAcciones llama a `guardar()` solo).
      trasEscritura();
      setAviso('Cambios guardados.');
      return true;
    } catch (e) {
      // Un fallo a mitad puede dejar escrita la cabecera: invalidar igual, para
      // que ninguna lista cacheada siga enseñando lo de antes.
      trasEscritura();
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
      return false;
    } finally {
      if (idsReales.size > 0) {
        setLineas((prev) =>
          prev.map((l) => (idsReales.has(l.id) ? { ...l, id: idsReales.get(l.id)!, nueva: false } : l)),
        );
      }
      setOcupado(false);
    }
  }

  async function confirmar() {
    if (!sel) return;
    if (lineas.length === 0) {
      setError('Este documento no tiene ningún producto. Añade al menos uno con «+ Añadir producto» o descártalo.');
      return;
    }
    if (!(await guardar())) return;
    setOcupado(true);
    try {
      await confirmarRecepcion(sel.id);
      setAviso('Recepción confirmada. Se han creado sus lotes.');
      setSel(null);
      await cargarLista();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo confirmar.');
    } finally {
      setOcupado(false);
    }
  }

  // 030 — quitar un producto del albarán. En borrador la línea se borra; en un
  // albarán confirmado se marca (y su lote deja de poder abrirse), pero nada se
  // borra. La RPC se niega si de esa línea cuelga algo: el error lo explica.
  function quitarLinea(idx: number) {
    const linea = lineas[idx];
    const recepcion = sel;
    if (!linea || !recepcion) return;
    // Una fila que aún no se ha guardado no existe en la BD: se quita de la
    // pantalla, sin motivo ni RPC (no hay registro que proteger).
    if (linea.nueva) {
      setLineas((prev) => prev.filter((_, i) => i !== idx));
      return;
    }
    const confirmada = recepcion.estado === 'confirmada';
    abrirPedir(
      confirmada
        ? `¿Por qué se quita «${linea.descripcion_original}»? (queda registrado)`
        : `Motivo para quitar «${linea.descripcion_original}»`,
      '',
      async (entrada) => {
        const motivo = entrada.trim();
        if (!motivo) {
          setError('Hay que decir por qué se quita el producto.');
          return;
        }
        setOcupado(true);
        setError(null);
        try {
          const r = await quitarLineaRecepcion(linea.id, motivo);
          // Recargar primero: `abrir` limpia avisos, así que el mensaje va después.
          // En borrador la línea ya no existe: se quita de la pantalla sin
          // recargar, para no perder las líneas añadidas a mano que aún no
          // se han guardado ni lo que se esté editando en las demás.
          if (r.resultado === 'eliminada') {
            setLineas((prev) => prev.filter((x) => x.id !== linea.id));
          } else {
            await abrir(recepcion);
          }
          await cargarLista();
          setAviso(
            r.resultado === 'eliminada'
              ? `«${linea.descripcion_original}» quitado del albarán.`
              : `«${linea.descripcion_original}» quitado del albarán. El registro se conserva con tu motivo y su lote ya no se puede abrir.`,
          );
        } catch (e) {
          setError(e instanceof Error ? e.message : 'No se pudo quitar el producto.');
        } finally {
          setOcupado(false);
        }
      },
    );
  }

  // 030 — anular el albarán entero (ya confirmado). Todo o nada: si algún lote
  // suyo se abrió o se usó, la RPC lo rechaza y dice cuál.
  function anular() {
    if (!sel) return;
    const recepcionId = sel.id;
    abrirPedir('¿Por qué se anula este albarán? (queda registrado)', '', async (entrada) => {
      const motivo = entrada.trim();
      if (!motivo) {
        setError('Hay que decir por qué se anula el albarán.');
        return;
      }
      setOcupado(true);
      setError(null);
      try {
        const r = await anularRecepcion(recepcionId, motivo);
        setAviso(
          `Albarán anulado. Deja de contar para los informes; el registro y sus ${
            r.lineas_anuladas ?? 0
          } línea(s) se conservan con tu motivo.`,
        );
        setSel(null);
        await cargarLista();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo anular el albarán.');
      } finally {
        setOcupado(false);
      }
    });
  }

  function descartar() {
    if (!sel) return;
    const recepcionId = sel.id;
    abrirPedir('Motivo del descarte (obligatorio)', '', async (entrada) => {
      const motivo = entrada.trim();
      if (!motivo) {
        setError('El motivo del descarte es obligatorio.');
        return;
      }
      setOcupado(true);
      try {
        await descartarRecepcion(recepcionId, motivo);
        setAviso('Borrador descartado.');
        setSel(null);
        await cargarLista();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo descartar.');
      } finally {
        setOcupado(false);
      }
    });
  }

  // Un albarán confirmado no se reedita (lo impide la BD desde la 001): se
  // mira, se le quita un producto o se anula entero.
  const soloLectura = sel?.estado === 'confirmada';

  // Lectura en segundo plano (foto recién subida): mientras el borrador abierto
  // no tiene extracción, se relee cada 2 s y, al llegar, se reabre con sus
  // líneas. Sin nada abierto, se refresca la lista mientras alguno se lea.
  // `tic` fuerza a recalcular el estado aunque la fila no cambie (tope de 3 min).
  const [, setTic] = useState(0);
  const lecturaSel = sel && sel.estado === 'borrador' ? estadoLectura(sel) : 'lista';
  const leyendo = lecturaSel === 'leyendo';
  const hayLecturaEnLista = (borradores ?? []).some((r) => estadoLectura(r) === 'leyendo');
  useSondeo(leyendo || (!sel && hayLecturaEnLista), async () => {
    setTic((t) => t + 1);
    if (!sel) {
      // Un tick de sondeo es una LECTURA: basta revalidar la lista, sin
      // trasEscritura() (que vaciaría la caché de todas las pantallas cada 2 s).
      recargarLista();
      return;
    }
    const { data } = await supabase.from('recepciones').select(SELECT_RECEPCION).eq('id', sel.id).single();
    const r = data as unknown as Recepcion | null;
    if (r && r.extraccion_bruta != null) {
      await cargarLista();
      await abrir(r);
    }
  });
  const proveedorTexto = sel?.extraccion_bruta?.extraccion?.cabecera?.proveedor?.valor ?? null;
  function nombreIngrediente(id: string): string {
    return ingredientes.find((i) => i.id === id)?.nombre ?? '';
  }

  // Tras subir una foto: recarga la cola y abre el borrador recién creado, que
  // es lo que esa persona quiere ver (foto al lado, líneas leídas a la derecha).
  async function alSubirAlbaran(r: ResultadoSubida) {
    await cargarLista();
    try {
      const data = await consulta(
        'el albarán recién leído',
        supabase.from('recepciones').select(SELECT_RECEPCION).eq('id', r.id).single(),
      );
      if (data) await abrir(data as unknown as Recepcion);
    } catch {
      setAviso('La foto se ha subido y está en la lista de abajo, pero no se ha podido abrir. Ábrela a mano.');
    }
  }

  // Solo se rinde la pantalla entera si aún no hay lista que enseñar; con los
  // borradores cargados, el error va sobre la lista (igual que en Cierres).
  if (errorLista && !borradores) return <ErrorMsg>{errorLista.message}</ErrorMsg>;
  if (error && !sel && !borradores) return <ErrorMsg>{error}</ErrorMsg>;
  if (cargandoLista || !borradores) return <Cargando texto="Cargando recepciones…" />;

  const opcionesProveedor: SelectOpcion[] = [
    { valor: '', etiqueta: '— elegir —' },
    ...proveedores.map((p) => ({ valor: p.id, etiqueta: p.nombre })),
  ];
  const opcionesTemperatura: SelectOpcion[] = [
    { valor: 'no_aplica', etiqueta: 'No aplica (sin refrigerados)' },
    { valor: 'registrada', etiqueta: 'Registrada (indica el rango)' },
    { valor: 'pendiente', etiqueta: 'Pendiente (la registro luego)' },
  ];
  const tituloDetalle =
    proveedores.find((p) => p.id === sel?.proveedor_id)?.nombre ??
    proveedorTexto ??
    (sel ? ETIQUETA_TIPO[sel.tipo_documento] ?? sel.tipo_documento : '');

  return (
    <>
      {/* R3 (revisión de Elena, 9-ago): recepciones y cierres son dos cosas
          distintas y la interfaz no lo decía. Cada pantalla se presenta con el
          lenguaje del obrador y con lo que está esperando a Elena. */}
      <TituloPantalla
        titulo={seccion('recepciones').titulo}
        sub="Lo que entra de proveedor: repasa lo que ha leído la app y confirma para crear los lotes."
      />
      <p style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
        Aquí llegan <strong>los albaranes que fotografías cuando recibes mercancía</strong> y también{' '}
        <strong>los tickets de la compra de Mercadona</strong> (el ticket no trae lote ni
        caducidad: los escribes al repasar). Repasas lo que ha leído la app, corriges lo que haga
        falta y confirmas: al confirmar se crean los lotes de cada ingrediente.{' '}
        {borradores.length > 0 ? (
          <strong style={{ color: ESTADO.atencion }}>
            Tienes {borradores.length} {borradores.length === 1 ? 'albarán esperando' : 'albaranes esperando'} tu revisión.
          </strong>
        ) : (
          <strong style={{ color: ESTADO.exito }}>No tienes ninguno pendiente de revisar.</strong>
        )}{' '}
        Lo que se produce cada día no está aquí: eso son los{' '}
        <Link to="/cierres" style={{ color: BRAND.primario, fontWeight: 600 }}>
          {N('cierres')}
        </Link>
        .{' '}
        <Link to="/ayuda#recepciones" style={{ color: BRAND.primario, fontWeight: 600 }}>
          Cómo funciona esto
        </Link>
      </p>
      {aviso && (
        <p style={{ ...cardStyle, color: ESTADO.exito, borderColor: mezcla(ESTADO.exito, 33), padding: '0.7rem 1rem' }}>
          {aviso}
        </p>
      )}
      {/* Errores sin albarán abierto (catálogo que no carga): sobre la lista. */}
      {error && !sel && <ErrorMsg>{error}</ErrorMsg>}

      {/* Captura desde la web: hasta ahora la foto solo entraba por Telegram.
          Crea un borrador; nada se guarda hasta que se confirma abajo. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '0 1rem' }}>
        <SubirFoto
          tipo="albaran"
          titulo="Albarán de proveedor"
          etiqueta="Subir foto del albarán"
          ayuda="Haz una foto del albarán (o elige una imagen o un PDF). La app lo lee y te lo deja abajo para que lo repases: no se guarda nada hasta que confirmes."
          onSubido={alSubirAlbaran}
        />
        <SubirFoto
          tipo="ticket_mercadona"
          titulo="Compra en Mercadona"
          etiqueta="Subir ticket de Mercadona"
          ayuda="Haz una foto del ticket completo, entero y derecho. El ticket no lleva lote ni caducidad: se piden al repasar. No se guarda nada hasta que confirmes."
          onSubido={alSubirAlbaran}
        />
      </div>

      {!sel ? (
        <ListaAlbaranes
          borradores={borradores}
          confirmadas={confirmadas}
          proveedores={proveedores}
          seleccionadoId={null}
          onAbrir={(r) => void abrir(r)}
          tieneBot={marca.tieneBot}
        />
      ) : (
        <div className="entradas-detalle">
          {/* size por defecto ('m', 44px): "s" (36px) es solo para dentro de
              una fila de Tabla, per Button.tsx — este botón no lo está. */}
          <Button variant="texto" onClick={() => setSel(null)}>
            {I.Flecha({ s: 14 })} Volver a la lista
          </Button>

          <div className={`entradas-detalle__grid${!fotoUrl && fotos.length === 0 ? ' entradas-detalle__grid--sin-foto' : ''}`}>
            <div className="entradas-detalle__foto">
              {fotoUrl && <Adjunto url={fotoUrl} alt="Documento del albarán" className="recepcion-foto entradas-foto-img" />}
              {fotos.map((f, i) => (
                <figure key={f.id} className="entradas-figura">
                  <figcaption className="entradas-figura__pie">
                    {f.tipo === 'ticket'
                      ? 'Ticket de la compra'
                      : `Etiqueta ${fotos.filter((x) => x.tipo === 'etiqueta').indexOf(f) + 1} de ${fotos.filter((x) => x.tipo === 'etiqueta').length}`}
                  </figcaption>
                  {f.url ? (
                    <Adjunto
                      url={f.url}
                      alt={f.tipo === 'ticket' ? 'Foto del ticket' : `Foto de la etiqueta ${i + 1}`}
                      className="recepcion-foto entradas-foto-img"
                    />
                  ) : (
                    <NotaVacia>Esta foto no se ha podido abrir.</NotaVacia>
                  )}
                </figure>
              ))}
              {!fotoUrl && fotos.length === 0 && <NotaVacia>Sin foto.</NotaVacia>}
            </div>

            <div className="entradas-detalle__contenido">
              <Cabecera
                titulo={tituloDetalle}
                subtitulo={fechaDMY(sel.fecha)}
                accion={
                  <Badge color={soloLectura ? ESTADO.exito : ESTADO.info}>
                    {soloLectura ? 'confirmada' : leyendo ? 'leyendo…' : 'borrador'}
                  </Badge>
                }
              />
              {error && <ErrorMsg>{error}</ErrorMsg>}
              {soloLectura && (
                <p style={{ ...cardStyle, padding: '0.7rem 1rem', margin: '0 0 1rem', borderColor: mezcla(ESTADO.info, 33) }}>
                  <strong>Albarán ya confirmado.</strong> No se puede reeditar. Puedes <strong>quitar un producto</strong>{' '}
                  que en realidad no llegó, o <strong>anular el albarán entero</strong> si se metió por error. En los
                  dos casos se te pedirá el motivo y queda registrado: no se borra nada. Si un lote de este albarán ya
                  se abrió o ya se usó en producción, no se puede quitar — eso es una corrección, no una retirada.
                </p>
              )}

              <div className="entradas-campos-cabecera">
                <div className="entradas-campos-cabecera__campo">
                  <Field label="Proveedor">
                    <Select value={proveedorId} onChange={setProveedorId} opciones={opcionesProveedor} disabled={soloLectura || leyendo} />
                  </Field>
                </div>
                {proveedorTexto && !soloLectura && (
                  <Button variant="secundario" onClick={() => void sugerirProveedor()}>
                    {I.Buscar({ s: 15 })} «{proveedorTexto}»
                  </Button>
                )}
                {!soloLectura && (
                  <Button variant="secundario" disabled={ocupado} onClick={() => void crearProveedor()}>
                    + crear proveedor
                  </Button>
                )}
                <div className="entradas-campos-cabecera__campo">
                  <Field label="Fecha de recepción de la mercancía">
                    <FechaInput value={fecha || null} onChange={(iso) => setFecha(iso ?? '')} disabled={soloLectura || leyendo} calendario />
                  </Field>
                </div>
                <label className="entradas-checkbox">
                  <input type="checkbox" checked={checkSg} disabled={soloLectura || leyendo} onChange={(e) => setCheckSg(e.target.checked)} />
                  Etiquetado sin gluten verificado
                </label>
                <div className="entradas-campos-cabecera__campo">
                  <Field label="Temperatura a la recepción">
                    <Select
                      value={tempEstado}
                      onChange={(v) => setTempEstado(v as Recepcion['temperatura_estado'])}
                      opciones={opcionesTemperatura}
                      disabled={soloLectura || leyendo}
                    />
                  </Field>
                </div>
                {tempEstado === 'registrada' && (
                  <div className="entradas-campos-cabecera__campo">
                    <Field label="Rango">
                      <input
                        className="input-nativo"
                        value={tempRango}
                        disabled={soloLectura || leyendo}
                        onChange={(e) => setTempRango(e.target.value)}
                        placeholder="p. ej. ≤4°, 4-7°"
                      />
                    </Field>
                  </div>
                )}
              </div>

              <div className="entradas-lineas">
                {leyendo && (
                  <div className="lectura-en-curso" role="status">
                    <span className="lectura-en-curso__punto" aria-hidden="true" />
                    <div>
                      <strong>Leyendo el albarán…</strong>
                      <p>
                        Suele tardar unos {SEGUNDOS_LECTURA_TIPICOS} segundos. No hace falta esperar aquí: puedes
                        subir el siguiente, y los productos aparecerán solos en este borrador.
                      </p>
                    </div>
                  </div>
                )}
                {leyendo && [0, 1, 2].map((i) => <div key={i} className="lectura-esqueleto" aria-hidden="true" />)}
                {/* Petición de Elena (VYNIA-GESTION-PEDIDOS-1J): el aviso va en
                    el campo de cada línea, pero con varios productos el campo
                    de abajo no se ve sin bajar. Este resumen lo dice arriba y
                    NO bloquea confirmar: una caducidad anterior a la entrada
                    casi siempre es una errata de mes o año, pero puede ser un
                    fresco que llegó pasado, y eso lo decide ella. */}
                {(() => {
                  const conAviso = lineas.filter((l) => avisoCaducidadAntesDeEntrada(l.caducidad, fecha) !== null);
                  if (conAviso.length === 0) return null;
                  return (
                    <div className="aviso-caducidad-entrada" role="status">
                      <strong>
                        {conAviso.length === 1
                          ? '1 producto caduca antes de la fecha de entrada'
                          : `${conAviso.length} productos caducan antes de la fecha de entrada`}
                      </strong>{' '}
                      (entró el {fechaDMY(fecha)}). Comprueba el mes y el año de{' '}
                      {conAviso
                        .slice(0, 3)
                        .map((l) => l.descripcion_original || 'un producto sin descripción')
                        .join(', ')}
                      {conAviso.length > 3 && ` y ${conAviso.length - 3} más`}.
                    </div>
                  );
                })()}
                {lineas.map((l, idx) => (
                  <LineaAlbaran
                    key={l.id}
                    linea={l}
                    soloLectura={soloLectura}
                    ocupado={ocupado}
                    ingredientes={ingredientes}
                    esUltimaRestante={lineas.length <= 1}
                    avisoCaducidad={avisoCaducidadAntesDeEntrada(l.caducidad, fecha)}
                    onEditar={(campo, valor) => editarLinea(idx, campo, valor)}
                    onSugerirIngrediente={() => void sugerirIngrediente(idx)}
                    onElegirCandidato={(c) => elegirCandidato(idx, c)}
                    onCrearIngrediente={() => crearIngrediente(idx)}
                    onQuitar={() => quitarLinea(idx)}
                  />
                ))}
                {lineas.length === 0 &&
                  !leyendo &&
                  (() => {
                    const textoVacio = soloLectura
                      ? undefined
                      : lecturaSel === 'interrumpida'
                        ? 'La lectura de esta foto no llegó a terminar. Añade los productos a mano con «+ Añadir producto», mirando la foto, o descarta este borrador y vuelve a subirla.'
                      : sel.extraccion_bruta?.extraccion?.ilegible
                        ? (() => {
                            // VYNIA-GESTION-PEDIDOS-1F: antes aquí salía el nombre del
                            // enum entre paréntesis («… de este documento
                            // (tipo_incorrecto)»), que no es de nadie, y el consejo era
                            // el mismo para todos los motivos. `tipo_incorrecto` es un
                            // caso distinto: la app SÍ leyó el documento y lo que dice es
                            // que ese papel no es un albarán — por eso se cuenta aparte,
                            // con la frase del propio modelo si la dejó.
                            // El consejo manda al ticket de Mercadona porque desde el #99
                            // esa caja existe en esta pantalla. Cuando se escribió este
                            // aviso NO existía, y por eso decía «añádelos a mano»: si
                            // alguna vez se retira esa caja, hay que volver a cambiarlo.
                            const motivo = sel.extraccion_bruta?.extraccion?.motivo_ilegible ?? '';
                            const explicacion = explicacionRechazo(sel.extraccion_bruta);
                            if (motivo === 'tipo_incorrecto') {
                              return [
                                MOTIVO_ILEGIBLE.tipo_incorrecto,
                                explicacion ? `La app ha leído esto: «${explicacion}».` : '',
                                'Si has fotografiado el papel equivocado, descarta este borrador y sube el albarán.',
                                'Y si es un ticket de la compra de Mercadona, descarta esto y súbelo arriba, en «Compra en Mercadona»: así la app lo lee como lo que es.',
                              ]
                                .filter(Boolean)
                                .join(' ');
                            }
                            const cabecera =
                              MOTIVO_ILEGIBLE[motivo] ??
                              'La app no ha podido leer ningún producto de este documento.';
                            return `${cabecera} Añade los productos a mano con «+ Añadir producto», mirando la foto, o descarta este borrador y vuelve a subirla.`;
                          })()
                        : 'La app no ha leído ningún producto de este documento. Añádelos a mano con «+ Añadir producto», mirando la foto.';
                    return (
                      <Vacio
                        titulo={soloLectura ? 'Este albarán no tiene productos.' : 'Sin productos todavía'}
                        {...(textoVacio !== undefined ? { texto: textoVacio } : {})}
                      />
                    );
                  })()}
              </div>

              {!soloLectura && !leyendo && (
                <div className="entradas-anadir">
                  <Button variant="secundario" disabled={ocupado} onClick={() => anadirLinea()}>
                    + Añadir producto
                  </Button>
                  <span className="entradas-anadir__ayuda">
                    Para un producto que la app no ha leído. Se guarda con «Guardar cambios» o al confirmar.
                  </span>
                </div>
              )}

              <p className="entradas-nota-confianza" style={{ display: soloLectura ? 'none' : undefined }}>
                Los campos en <span style={{ color: ESTADO.error, fontWeight: 700 }}>rojo</span> tienen confianza baja
                (&lt; 0.90) — revísalos contra la foto. La confirmación exige ingrediente, nº de lote y caducidad en
                cada línea.
                {sel.tipo_documento === 'ticket_mercadona' && (
                  <>
                    {' '}
                    <strong>
                      El ticket dice qué compraste, pero no trae lote ni caducidad: cópialos de la etiqueta de cada
                      producto (la tienes en las fotos de la izquierda o en el propio envase).
                    </strong>
                  </>
                )}
              </p>
            </div>
          </div>

          <BarraAcciones
            soloLectura={soloLectura}
            ocupado={ocupado || leyendo}
            onGuardar={() => void guardar()}
            onConfirmar={() => void confirmar()}
            onDescartar={() => void descartar()}
            onAnular={() => anular()}
          />
        </div>
      )}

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
            {pedir.casilla && (
              <label className="pedir-modal__casilla">
                <input type="checkbox" checked={pedirMarcado} onChange={(e) => setPedirMarcado(e.target.checked)} />
                <span>{pedir.casilla}</span>
              </label>
            )}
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
