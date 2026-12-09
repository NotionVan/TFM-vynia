// Informe del día (T60-lite sobre la RPC informe_dia, T31): vista viva con
// producciones + árbol, líneas FALTA del cierre, recepciones, aperturas y
// resumen de huecos; badge de divergencia contra el último fijado.
//
// R2c (revisión de Elena, 9-ago-2026): lo que se imprime para sanidad es el
// SNAPSHOT FIJADO (informes_generados: payload + versión + hash), no la vista
// viva. Un papel que no corresponde a un registro inmutable no es un registro.
// Por eso IMPRIMIR está desactivado hasta que el día esté fijado, y el bloque
// que sale por la impresora se pinta desde el payload guardado.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BadgeFalta } from '../components/ArbolTrazabilidad';
import { consulta, ErrorConsulta, supabase } from '../lib/supabase';
import { trasEscritura, useConsulta } from '../lib/consulta';
import {
  corregirPedidoRef,
  dejarDeDescartarNombre,
  descartarPedidosPorNombre,
  FaltaMigracion,
  fijarInforme,
  informeDia,
  resolverPedidosPorNombre,
  type ArbolProduccion,
  type InformeDia,
  type NodoFaltante,
  type NodoLote,
} from '../lib/rpcs';
import { BRAND, ESTADO } from '../constants/brand';
import { seccion } from '../constants/secciones';
import { fechaDMY, fechaHoraDMY } from '../lib/fecha';
import {
  btnPrimarioStyle,
  btnSecundarioStyle,
  cardStyle,
  h3Style,
  inputStyle,
  labelStyle,
  mutedTextStyle,
} from '../styles/shared';
import { Badge, Card, Cargando, ErrorMsg, TituloPantalla, Vacio } from '../components/ui';
import { Tabla, type TablaColumna } from '../components/ui/index';
import { I } from '../components/Icons';
import { useMarca } from '../auth/MarcaProvider';

function hoyLocal(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
}

function fechaEs(iso: string): string {
  return fechaDMY(iso);
}

// Texto de obrador para el estado (motor) de una recepción: no se enseña el
// código interno tal cual.
const ESTADO_RECEPCION_TEXTO: Record<string, string> = {
  confirmada: 'confirmada',
  borrador: 'en borrador',
};
function textoEstadoRecepcion(estado: string): string {
  return ESTADO_RECEPCION_TEXTO[estado] ?? estado;
}

function avisoCardStyle(color: string) {
  return {
    ...cardStyle,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '0.65rem 1rem',
    color,
    border: `1px solid ${color}40`,
  };
}

// El snapshot guardado en informes_generados: el payload es el mismo informe
// menos `metadatos` (ver fn_informe_payload en la migración 20260707180000).
type Fijado = {
  version: number;
  hash: string;
  fijado_en: string;
  payload: Omit<InformeDia, 'metadatos'>;
};

// ---------------------------------------------------------------------------
// Fase 5 — el informe como documento (una sola hoja). Pantalla e impresión ya
// NO son dos árboles JSX independientes que podían divergir (el problema real
// de esta fase): ambos montan <InformeDocumento> con la MISMA capa de
// construcción (aplanar a filas + <Tabla> de components/ui/). Lo único que
// sigue siendo distinto entre los dos montajes es la CABECERA de datos —vivo
// (informe) vs fijado (fijado.payload), R2c: el papel imprime el snapshot
// fijado, nunca la vista viva— porque esa diferencia es una regla de negocio
// preexistente (el aviso de divergencia de más abajo existe justo para eso),
// no un estilo que se pueda fusionar sin tocar datos.
// ---------------------------------------------------------------------------

const MOTIVO_FALTA_TEXTO: Record<NodoFaltante['motivo'], string> = {
  sin_receta: 'Sin receta asignada',
  receta_no_validada: 'Receta sin validar',
  sin_lote: 'Sin lote abierto ese día',
  requiere_override: 'Dos lotes convivieron: falta declarar cuál se usó',
  sin_elaboracion: 'Sin elaboración registrada antes de ese día',
  linea_sin_resolver: 'Línea de receta sin resolver',
  produccion_sin_registrar: 'Producción sin registrar',
};

type FilaIngrediente = {
  id: string;
  ingrediente: string;
  esCabeceraElaboracion?: boolean;
  loteTexto?: string;
  badges?: { texto: string; color: string }[];
  proveedor?: string | null;
  agotadoEl?: string | null;
  caducidad?: string | null;
  falta?: { motivo: string; candidatos?: string };
};

function filaDeLote(nodo: NodoLote, elaboracion?: string): FilaIngrediente {
  const badges: FilaIngrediente['badges'] = [];
  if (nodo.origen === 'override') badges.push({ texto: 'declarado a mano', color: ESTADO.info });
  if (nodo.fuera_de_vigencia) badges.push({ texto: 'fuera de vigencia', color: ESTADO.atencion });
  return {
    id: nodo.lote_id,
    ingrediente: elaboracion ? `${nodo.ingrediente} (elab. ${elaboracion})` : nodo.ingrediente,
    loteTexto: nodo.n_lote,
    badges,
    proveedor: nodo.recepcion?.proveedor ?? null,
    agotadoEl: nodo.fecha_agotamiento,
    caducidad: nodo.caducidad,
  };
}

function filaDeFaltante(nodo: NodoFaltante, elaboracion?: string, indice = 0): FilaIngrediente {
  const base = nodo.ingrediente ?? nodo.receta ?? 'Ingrediente sin identificar';
  const candidatos =
    nodo.candidatos && nodo.candidatos.length > 0
      ? nodo.candidatos.map((c) => c.n_lote).join(' · ')
      : undefined;
  return {
    id: `falta-${indice}-${base}-${nodo.motivo}-${elaboracion ?? ''}`,
    ingrediente: elaboracion ? `${base} (elab. ${elaboracion})` : base,
    falta: {
      motivo: MOTIVO_FALTA_TEXTO[nodo.motivo] ?? nodo.motivo,
      ...(candidatos !== undefined ? { candidatos } : {}),
    },
  };
}

// Aplana el árbol de una producción a filas de <Tabla>. El tipo real
// (ArbolProduccion['arbol'] en lib/rpcs.ts) tiene como mucho dos niveles —
// NodoElaboracion.hijos es (NodoLote | NodoFaltante)[], nunca otro
// NodoElaboracion— así que no hace falta recursión genérica.
function filasDeArbol(raiz: ArbolProduccion['arbol']): FilaIngrediente[] {
  if (raiz.tipo === 'faltante') return [filaDeFaltante(raiz)];
  const filas: FilaIngrediente[] = [];
  raiz.hijos.forEach((nodo, i) => {
    if (nodo.tipo === 'lote') filas.push(filaDeLote(nodo));
    else if (nodo.tipo === 'faltante') filas.push(filaDeFaltante(nodo, undefined, i));
    else {
      filas.push({
        id: `elab-cabecera-${nodo.elaboracion_id}`,
        ingrediente: `Elaboración: ${nodo.receta}`,
        esCabeceraElaboracion: true,
        loteTexto: nodo.lote_interno,
        caducidad: nodo.fecha,
      });
      nodo.hijos.forEach((h, j) => {
        filas.push(h.tipo === 'lote' ? filaDeLote(h, nodo.receta) : filaDeFaltante(h, nodo.receta, j));
      });
    }
  });
  return filas;
}

const COLUMNAS_INGREDIENTES: TablaColumna[] = [
  { clave: 'ingrediente', titulo: 'Ingrediente', prioridad: 1 },
  { clave: 'proveedor', titulo: 'Proveedor', prioridad: 2 },
  { clave: 'lote', titulo: 'Lote', prioridad: 1 },
  { clave: 'caducidad', titulo: 'Caducidad', prioridad: 1 },
];

function celdaIngrediente(f: FilaIngrediente, clave: string): ReactNode {
  switch (clave) {
    case 'ingrediente':
      if (f.esCabeceraElaboracion) return <strong>{f.ingrediente}</strong>;
      return f.falta ? (
        <>
          <BadgeFalta /> {f.ingrediente}
        </>
      ) : (
        f.ingrediente
      );
    case 'proveedor':
      if (f.esCabeceraElaboracion) return '';
      if (f.falta) return f.falta.candidatos ? <span style={mutedTextStyle}>candidatos: {f.falta.candidatos}</span> : '—';
      return f.proveedor ?? <span style={mutedTextStyle}>sin asignar</span>;
    case 'lote':
      if (f.falta) return <span style={{ color: ESTADO.error }}>{f.falta.motivo}</span>;
      return (
        <>
          {f.loteTexto ? <code>{f.loteTexto}</code> : '—'}{' '}
          {f.badges?.map((b) => (
            <Badge key={b.texto} color={b.color}>
              {b.texto}
            </Badge>
          ))}
        </>
      );
    case 'caducidad':
      if (f.falta) return '—';
      return (
        <>
          {f.caducidad ? fechaDMY(f.caducidad) : '—'}
          {f.agotadoEl && <div style={mutedTextStyle}>agotado {fechaDMY(f.agotadoEl)}</div>}
        </>
      );
    default:
      return null;
  }
}

function BloqueProduccion({ arbol }: { arbol: ArbolProduccion }) {
  const { produccion, huecos } = arbol;
  const filas = filasDeArbol(arbol.arbol);
  return (
    <div className="produccion-bloque">
      <div className="produccion-bloque__cabecera">
        <strong>{produccion.producto}</strong>
        <span style={mutedTextStyle}>
          <code>{produccion.lote_interno}</code> · {produccion.cantidad} uds
        </span>
        {huecos.length > 0 && <BadgeFalta texto={`${huecos.length} hueco${huecos.length > 1 ? 's' : ''}`} />}
      </div>
      <Tabla
        columnas={COLUMNAS_INGREDIENTES}
        filas={filas}
        clavePrimaria={(f) => f.id}
        renderCelda={celdaIngrediente}
      />
    </div>
  );
}

type FilaLineaRecepcion = { id: string; ingrediente: string; lote: string | null; caducidad: string | null };

const COLUMNAS_RECEPCION: TablaColumna[] = [
  { clave: 'ingrediente', titulo: 'Ingrediente', prioridad: 1 },
  { clave: 'lote', titulo: 'Lote', prioridad: 1 },
  { clave: 'caducidad', titulo: 'Caducidad', prioridad: 2 },
];

function celdaRecepcion(f: FilaLineaRecepcion, clave: string): ReactNode {
  switch (clave) {
    case 'ingrediente':
      return f.ingrediente;
    case 'lote':
      return f.lote ? <code>{f.lote}</code> : '—';
    case 'caducidad':
      return f.caducidad ? fechaDMY(f.caducidad) : '—';
    default:
      return null;
  }
}

function BloqueRecepcion({ recepcion }: { recepcion: InformeDia['recepciones'][number] }) {
  const filas: FilaLineaRecepcion[] = recepcion.lineas.map((l, i) => ({
    id: `${recepcion.recepcion_id}-${i}`,
    ingrediente: l.ingrediente ?? l.descripcion,
    lote: l.n_lote,
    caducidad: l.caducidad,
  }));
  return (
    <div className="produccion-bloque">
      <div className="produccion-bloque__cabecera">
        <strong>{recepcion.proveedor ?? 'Proveedor sin asignar'}</strong>
        <Badge color={recepcion.estado === 'confirmada' ? ESTADO.exito : ESTADO.neutro}>
          {textoEstadoRecepcion(recepcion.estado)}
        </Badge>
        {(recepcion.check_etiquetado_sg === false || recepcion.etiquetado_incidencia) && (
          <Badge color={ESTADO.incidencia} icono={I.Alerta({ s: 13, c: ESTADO.incidencia })}>
            incidencia etiquetado SG
          </Badge>
        )}
        {recepcion.temperatura_estado === 'pendiente' && (
          <Badge color={ESTADO.atencion} icono={I.Termometro({ s: 13, c: ESTADO.atencion })}>
            temperatura pendiente
          </Badge>
        )}
        {recepcion.temperatura_rango && <Badge color={ESTADO.info}>{recepcion.temperatura_rango}</Badge>}
      </div>
      <Tabla columnas={COLUMNAS_RECEPCION} filas={filas} clavePrimaria={(f) => f.id} renderCelda={celdaRecepcion} />
    </div>
  );
}

type FilaApertura = {
  id: string;
  ingrediente: string;
  lote: string;
  accion: 'abierto' | 'agotado';
  registrado: string;
  autor: string | null;
};

const COLUMNAS_APERTURAS: TablaColumna[] = [
  { clave: 'ingrediente', titulo: 'Ingrediente', prioridad: 1 },
  { clave: 'lote', titulo: 'Lote', prioridad: 1 },
  { clave: 'accion', titulo: 'Acción', prioridad: 1 },
  { clave: 'registrado', titulo: 'Registrado', prioridad: 2 },
];

function celdaApertura(f: FilaApertura, clave: string): ReactNode {
  switch (clave) {
    case 'ingrediente':
      return f.ingrediente;
    case 'lote':
      return <code>{f.lote}</code>;
    case 'accion':
      return (
        <Badge color={f.accion === 'abierto' ? ESTADO.exito : ESTADO.neutro}>
          {f.accion === 'abierto' ? 'abierto' : 'agotado'}
        </Badge>
      );
    case 'registrado':
      return (
        <>
          {fechaHoraDMY(f.registrado)}
          {f.autor && <div style={mutedTextStyle}>{f.autor}</div>}
        </>
      );
    default:
      return null;
  }
}

// Huecos, al final, como lista con el color de aviso (--aviso) que ya usa el
// resto de la app (avisoCardStyle). Reúne el resumen agregado + las dos
// listas de excepciones (producciones sin registrar, líneas descartadas):
// antes vivían como tarjetas sueltas dentro de «Producciones»; son huecos o
// avisos igual que el resumen, así que ahora se leen juntos.
function SeccionHuecos({ informe }: { informe: Omit<InformeDia, 'metadatos'> }) {
  const r = informe.resumen_huecos;
  return (
    <div className="huecos-lista">
      <ul>
        <li>
          Huecos de trazabilidad (motor): <strong>{r.motor.length}</strong>
        </li>
        <li>
          Producciones sin registrar: <strong>{r.produccion_sin_registrar}</strong>
        </li>
        <li>
          Temperaturas pendientes: <strong>{r.captura.temperaturas_pendientes}</strong> · Recepciones en
          borrador: <strong>{r.captura.recepciones_borrador}</strong> · Cierre del día:{' '}
          <strong>{r.captura.cierre_confirmado ? 'confirmado' : 'sin confirmar'}</strong>
        </li>
        {informe.producciones_sin_registrar.map((l, i) => (
          <li key={`sr-${i}`}>
            <BadgeFalta /> «{l.texto_crudo}» — línea de la hoja confirmada sin producción computable
            (cantidad o producto sin resolver).
          </li>
        ))}
        {informe.lineas_descartadas?.map((l, i) => (
          <li key={`desc-${i}`}>
            <Badge color={ESTADO.neutro}>descartada</Badge> «{l.texto_crudo}» — línea de la hoja que no se
            dio por producción. Motivo: <em>{l.motivo_descarte}</em>
            {l.descartada_por ? ` (${l.descartada_por}, ${fechaDMY(l.descartada_en)})` : ''}.
          </li>
        ))}
      </ul>
    </div>
  );
}

// Pedidos del sync de Notion cuyo texto no casa con ningún producto del
// catálogo, + el catálogo de productos (para el desplegable de asignar) + los
// nombres marcados como «no es un producto» (032). Antes vivían dentro del
// componente; suben a ámbito de módulo para que la clave de caché (abajo)
// pueda apoyarse en una función de carga fuera de React.
type PedidoPendiente = { id: string; fecha: string; producto_crudo: string; cantidad: number };
type NombreDescartado = { id: string; texto_original: string; motivo: string; creado_en: string };

// Clave de caché (lib/consulta.ts) de los pendientes de Informes (pedidos sin
// identificar + catálogo + nombres descartados). El informe del día en sí
// (cargar(fecha), más abajo) NO es una lista/catálogo — es el detalle del día
// elegido — y sigue leyendo siempre en fresco.
const CLAVE_PENDIENTES_INFORMES = 'informes:pendientes';

type PendientesInformes = {
  pedidosPend: PedidoPendiente[];
  productos: { id: string; nombre: string }[];
  descartados: NombreDescartado[];
};

async function cargarPendientesInformes(): Promise<PendientesInformes> {
  // pedidos + catálogo: si esto falla, se corta aquí (simplificación respecto
  // al código anterior, que igualmente intentaba «descartados» aunque este
  // primer bloque fallara — un caso raro de doble fallo de red que no merece
  // la complejidad de un resultado parcial en un hook que devuelve todo o
  // lanza).
  const [pp, prods] = await Promise.all([
    consulta(
      'los pedidos sin identificar',
      supabase
        .from('pedidos_ref')
        .select('id, fecha, producto_crudo, cantidad')
        .is('producto_id', null)
        .is('anulado_en', null)
        .order('fecha', { ascending: false }),
    ),
    consulta(
      'el catálogo de productos',
      supabase.from('productos').select('id, nombre').eq('activo', true).order('nombre'),
    ),
  ]);
  // Los nombres marcados como «no es un producto» (032). Mientras la
  // migración no esté aplicada la tabla no existe: entonces esta lista
  // simplemente no sale — es una sección nueva, no un dato que falte de una
  // pantalla que ya existía. Cualquier otro fallo sí se cuenta (se traga
  // igual, como antes: esta sección nunca bloquea a las demás).
  let descartados: NombreDescartado[] = [];
  try {
    const nd = await consulta(
      'los nombres que se anulan solos',
      supabase
        .from('pedidos_nombres_descartados')
        .select('id, texto_original, motivo, creado_en')
        .is('retirado_en', null)
        .order('creado_en', { ascending: false }),
    );
    descartados = (nd as unknown as NombreDescartado[]) ?? [];
  } catch {
    descartados = [];
  }
  return {
    pedidosPend: (pp as unknown as PedidoPendiente[]) ?? [],
    productos: (prods as { id: string; nombre: string }[]) ?? [],
    descartados,
  };
}

type InfoFijado = { version: number; hash: string; fijadoEn: string };

// Cabecera del documento: la única pieza que varía de verdad entre pantalla
// (vivo) e impresión (fijado) — porque la información que enseña es distinta
// por diseño (R2c), no por estilo. Misma función en los dos montajes.
function CabeceraDocumento({
  obrador,
  esVynia,
  fecha,
  fijado,
  hoy,
}: {
  obrador: string;
  esVynia: boolean;
  fecha: string;
  fijado: InfoFijado | null;
  hoy: boolean;
}) {
  return (
    <header className="hoja-informe__cabecera">
      <div>
        <p className="hoja-informe__obrador">{obrador || 'Informe de trazabilidad'}</p>
        <p style={{ ...mutedTextStyle, margin: '2px 0 0' }}>
          {fechaEs(fecha)} · Informe de trazabilidad{esVynia ? ' · obrador' : ''}
        </p>
      </div>
      <div className="hoja-informe__meta">
        {fijado ? (
          <>
            <Badge color={ESTADO.exito}>Fijado v{fijado.version}</Badge>
            <span>fijado el {fechaHoraDMY(fijado.fijadoEn)}</span>
            <span>referencia {fijado.hash.slice(0, 12)}</span>
          </>
        ) : (
          <>
            <Badge color={ESTADO.neutro}>Provisional</Badge>
            <span>{hoy ? 'vista de hoy' : 'vista de un día anterior'}</span>
          </>
        )}
      </div>
    </header>
  );
}

// El documento en sí: una sola hoja, MISMO árbol para pantalla e impresión
// (condicionado solo por CSS @media print en .hoja-informe — ver global.css).
function InformeDocumento({
  obrador,
  esVynia,
  fecha,
  hoy,
  fijado,
  informe,
}: {
  obrador: string;
  esVynia: boolean;
  fecha: string;
  hoy: boolean;
  fijado: InfoFijado | null;
  informe: Omit<InformeDia, 'metadatos'>;
}) {
  return (
    <div className="hoja-informe">
      <CabeceraDocumento obrador={obrador} esVynia={esVynia} fecha={fecha} fijado={fijado} hoy={hoy} />

      <section className="hoja-informe__seccion">
        <h3 className="hoja-informe__seccion-titulo">Producciones ({informe.producciones.length})</h3>
        {informe.producciones.length === 0 ? (
          <Vacio>Sin producciones registradas este día.</Vacio>
        ) : (
          informe.producciones.map((p) => <BloqueProduccion key={p.produccion.id} arbol={p} />)
        )}
      </section>

      <section className="hoja-informe__seccion">
        <h3 className="hoja-informe__seccion-titulo">Recepciones del día ({informe.recepciones.length})</h3>
        {informe.recepciones.length === 0 ? (
          <Vacio>Sin recepciones este día.</Vacio>
        ) : (
          informe.recepciones.map((r) => <BloqueRecepcion key={r.recepcion_id} recepcion={r} />)
        )}
      </section>

      {informe.aperturas_lote.length > 0 && (
        <section className="hoja-informe__seccion">
          <h3 className="hoja-informe__seccion-titulo">Aperturas y agotamientos de lote</h3>
          <Tabla
            columnas={COLUMNAS_APERTURAS}
            filas={informe.aperturas_lote.map((a, i) => ({
              id: `${a.lote.lote_id}-${i}`,
              ingrediente: a.lote.ingrediente,
              lote: a.lote.n_lote,
              accion: a.accion,
              registrado: a.momento_registro,
              autor: a.autor,
            }))}
            clavePrimaria={(f) => f.id}
            renderCelda={celdaApertura}
          />
        </section>
      )}

      <section className="hoja-informe__seccion">
        <h3 className="hoja-informe__seccion-titulo">Huecos</h3>
        <SeccionHuecos informe={informe} />
      </section>

      {fijado && (
        <p style={{ ...mutedTextStyle, marginTop: '1.25rem', color: BRAND.secundario }}>
          Documento generado desde el registro guardado con referencia {fijado.hash.slice(0, 12)}. Cualquier
          corrección posterior queda registrada aparte y no modifica este informe.
        </p>
      )}
    </div>
  );
}

export function Informes() {
  const marca = useMarca();
  const [fecha, setFecha] = useState(hoyLocal());
  const [informe, setInforme] = useState<InformeDia | null>(null);
  const [fijado, setFijado] = useState<Fijado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fijando, setFijando] = useState(false);
  const [avisoFijado, setAvisoFijado] = useState<string | null>(null);

  // Último snapshot fijado del día (R2c): es lo que se imprime.
  const cargarFijado = useCallback(async (f: string) => {
    // Lanza a propósito: si esta lectura fallaba en silencio, `fijado` quedaba
    // a null y la pantalla afirmaba «este día todavía no está fijado» sobre un
    // día que sí lo estaba — una mentira sobre el registro legal, y encima con
    // IMPRIMIR desactivado sin motivo real.
    const data = await consulta(
      'el informe fijado de este día',
      supabase
        .from('informes_generados')
        .select('version, hash, fijado_en, payload')
        .eq('fecha', f)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle(),
    );
    setFijado((data as unknown as Fijado) ?? null);
  }, []);

  const cargar = useCallback(
    async (f: string) => {
      setInforme(null);
      setFijado(null);
      setError(null);
      setAvisoFijado(null);
      try {
        const [vivo] = await Promise.all([informeDia(f), cargarFijado(f)]);
        setInforme(vivo);
      } catch (e) {
        // Los dos fallos de este bloque no son el mismo y no pueden decir lo
        // mismo: uno es no poder calcular la vista viva; el otro es no saber
        // si el día está fijado, y ahí lo que no se puede hacer es imprimir.
        setError(
          e instanceof ErrorConsulta
            ? `${e.message} No se sabe si este día está fijado: no imprimas hasta comprobarlo.`
            : 'No se pudo generar el informe. Inténtalo de nuevo en unos segundos.',
        );
      }
    },
    [cargarFijado],
  );

  useEffect(() => {
    void cargar(fecha);
  }, [fecha, cargar]);

  async function fijar() {
    if (!informe) return;
    const confirmado = window.confirm(
      `Vas a fijar el informe del ${fechaEs(fecha)}. ` +
        'El snapshot queda guardado para siempre (las correcciones posteriores se mostrarán como divergencia). ¿Seguro?',
    );
    if (!confirmado) return;
    setFijando(true);
    try {
      const r = await fijarInforme(fecha);
      setAvisoFijado(`Informe fijado (versión ${r.version}). Ya puedes imprimirlo.`);
      await cargar(fecha);
    } catch {
      setError('No se pudo fijar el informe. Inténtalo de nuevo.');
    } finally {
      setFijando(false);
    }
  }

  const m = informe?.metadatos;

  // Caché stale-while-revalidate de los pendientes (mismo patrón que las
  // demás listas): pinta al instante lo que ya se había cargado, revalida al
  // montar. `cargarPendientes()` (usada tras cada escritura) invalida y
  // vuelve a pedir, sin depender del flag `cargando` del hook.
  const { datos: pendientesPayload, error: errorPendientes, recargar: recargarPendientes } = useConsulta(
    CLAVE_PENDIENTES_INFORMES,
    cargarPendientesInformes,
  );
  const [pedidosPend, setPedidosPend] = useState<PedidoPendiente[]>(() => pendientesPayload?.pedidosPend ?? []);
  const [productos, setProductos] = useState<{ id: string; nombre: string }[]>(
    () => pendientesPayload?.productos ?? [],
  );
  const [descartados, setDescartados] = useState<NombreDescartado[]>(() => pendientesPayload?.descartados ?? []);
  const [asignando, setAsignando] = useState<string | null>(null);
  const [productoElegido, setProductoElegido] = useState('');
  const [avisoPedidos, setAvisoPedidos] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  // Sincroniza el estado local por IDENTIDAD de `pendientesPayload` (revisión
  // de calidad-seguridad del PR, 24-sep-2026, 🔴): el guard «solo la primera
  // vez» no aplicaba revalidaciones posteriores. Seguro resincronizar
  // siempre: `productoElegido`/`asignando` son estado propio (no derivado de
  // `pedidosPend`) — si el grupo que se estaba resolviendo desaparece de la
  // lista (otra pestaña ya lo resolvió), su desplegable deja de pintarse,
  // que es lo correcto.
  const ultimoPayloadSincronizado = useRef<typeof pendientesPayload>(undefined);
  useEffect(() => {
    if (!pendientesPayload || pendientesPayload === ultimoPayloadSincronizado.current) return;
    ultimoPayloadSincronizado.current = pendientesPayload;
    setPedidosPend(pendientesPayload.pedidosPend);
    setProductos(pendientesPayload.productos);
    setDescartados(pendientesPayload.descartados);
  }, [pendientesPayload]);

  // Único camino de lectura tras escribir: `trasEscritura()` + `recargar()`
  // del hook. Las RPC que ya llaman aquí (resolverPedidosPorNombre,
  // descartarPedidosPorNombre, dejarDeDescartarNombre, corregirPedidoRef) YA
  // invalidan la caché ellas solas (lib/rpcs.ts, `escritura()`/
  // `escrituraNueva()`); la llamada de aquí es la que fuerza a ESTA pantalla
  // a recogerlo ya, no a esperar a que algo más la revalide.
  const cargarPendientes = useCallback(() => {
    trasEscritura();
    recargarPendientes();
  }, [recargarPendientes]);

  // Un grupo = un nombre tal y como lo casa el sync: minúsculas y sin tildes
  // (public.fn_normalizar). Un espacio de más SÍ hace otro nombre, aquí y
  // allí: agrupar con una regla más laxa que la del sync prometería
  // «se recordará» sobre un texto que luego no casa.
  function normaliza(texto: string): string {
    return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  type Grupo = {
    clave: string;
    texto: string;
    pedidos: PedidoPendiente[];
    unidades: number;
    desde: string;
    hasta: string;
  };

  // Sin memo se recorría toda la lista de pedidos en CADA render (p. ej. al
  // teclear en el `<select>` de asignar producto, que vive en este mismo
  // árbol) para producir siempre el mismo resultado mientras no cambien los
  // pedidos.
  const grupos: Grupo[] = useMemo(() => {
    const mapa = new Map<string, Grupo>();
    for (const p of pedidosPend) {
      const clave = normaliza(p.producto_crudo);
      const g = mapa.get(clave);
      if (!g) {
        mapa.set(clave, {
          clave,
          texto: p.producto_crudo,
          pedidos: [p],
          unidades: p.cantidad,
          desde: p.fecha,
          hasta: p.fecha,
        });
      } else {
        g.pedidos.push(p);
        g.unidades += p.cantidad;
        if (p.fecha < g.desde) g.desde = p.fecha;
        if (p.fecha > g.hasta) g.hasta = p.fecha;
      }
    }
    return [...mapa.values()].sort((a, b) => b.pedidos.length - a.pedidos.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pedidosPend]);

  const MOTIVO_ANULAR = 'Pedido genérico sin producto real (p. ej. marcador)';

  // Plan B mientras la migración 032 no esté aplicada: hacer lo de siempre,
  // pedido a pedido, y decir por qué no se ha recordado el nombre.
  async function corregirUnoAUno(grupo: Grupo, productoId: string | null, anular: boolean) {
    for (const p of grupo.pedidos) {
      await corregirPedidoRef(p.id, productoId, anular ? true : null, anular ? MOTIVO_ANULAR : undefined);
    }
    setAvisoPedidos(
      `Hecho en estos ${grupo.pedidos.length} pedido(s), pero el nombre NO se ha recordado: falta aplicar la actualización de la base de datos. Avisa a Javi; hasta entonces, los próximos pedidos con este nombre volverán a aparecer aquí.`,
    );
  }

  async function asignarGrupo(grupo: Grupo, productoId: string) {
    setTrabajando(true);
    setAvisoPedidos(null);
    try {
      try {
        const r = await resolverPedidosPorNombre(grupo.texto, productoId);
        setAvisoPedidos(
          `«${grupo.texto}» queda recordado como ${r.producto}: ${r.resueltos} pedido(s) resueltos, y los próximos se identificarán solos.`,
        );
      } catch (e) {
        if (e instanceof FaltaMigracion) {
          await corregirUnoAUno(grupo, productoId, false);
        } else if (e instanceof Error && e.message.startsWith('motivo_obligatorio')) {
          // Alguno es de un día con informe fijado: decisión humana explícita.
          const motivo = window.prompt(
            `${e.message}\n\nEscribe el motivo (queda guardado en el registro):`,
            '',
          );
          if (!motivo || !motivo.trim()) {
            setAvisoPedidos('No se ha hecho nada: hace falta un motivo para tocar un día con informe fijado.');
            return;
          }
          const r = await resolverPedidosPorNombre(grupo.texto, productoId, motivo.trim());
          setAvisoPedidos(
            `«${grupo.texto}» queda recordado como ${r.producto}: ${r.resueltos} pedido(s) resueltos. Hay días con informe fijado (${r.fechas_fijadas.map(fechaEs).join(', ')}): el papel fijado no cambia, pero la vista viva de esos días ya no coincidirá con él.`,
          );
        } else {
          throw e;
        }
      }
      await cargarPendientes();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo corregir el pedido.');
    } finally {
      setTrabajando(false);
      setAsignando(null);
      setProductoElegido('');
    }
  }

  async function anularGrupo(grupo: Grupo) {
    const confirmado = window.confirm(
      `Vas a anular ${grupo.pedidos.length} pedido(s) con el nombre «${grupo.texto}».\n\n` +
        'Además se recordará el nombre: los que lleguen después con ese mismo nombre entrarán ya anulados ' +
        '(si no, el siguiente sync los devolvería aquí). Podrás deshacerlo desde «Nombres que se anulan solos».\n\n¿Seguro?',
    );
    if (!confirmado) return;
    setTrabajando(true);
    setAvisoPedidos(null);
    try {
      try {
        const r = await descartarPedidosPorNombre(grupo.texto, MOTIVO_ANULAR, true);
        setAvisoPedidos(
          `«${grupo.texto}»: ${r.anulados} pedido(s) anulados. A partir de ahora los que lleguen con ese nombre entran anulados.`,
        );
      } catch (e) {
        if (e instanceof FaltaMigracion) await corregirUnoAUno(grupo, null, true);
        else throw e;
      }
      await cargarPendientes();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo anular el pedido.');
    } finally {
      setTrabajando(false);
      setAsignando(null);
      setProductoElegido('');
    }
  }

  async function dejarDeAnular(d: NombreDescartado) {
    setTrabajando(true);
    setAvisoPedidos(null);
    try {
      await dejarDeDescartarNombre(d.id);
      setAvisoPedidos(
        `«${d.texto_original}» vuelve a preguntarse: los pedidos NUEVOS con ese nombre aparecerán otra vez aquí. Los que ya se anularon siguen anulados.`,
      );
      await cargarPendientes();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo quitar el nombre.');
    } finally {
      setTrabajando(false);
    }
  }

  return (
    <>
      <div className="no-imprimir">
        <TituloPantalla
          titulo={seccion('informes').titulo}
          sub="Lo que enseñarías a una inspección: qué entró, qué se hizo y con qué lotes."
        />

        {/* R2b — qué es esta pantalla, dicho en la propia pantalla. */}
        <p style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
          Este es <strong>el parte de un día concreto</strong>: qué se produjo y con qué lotes, qué
          entró de proveedor, qué envases se abrieron y qué quedó sin registrar. Es lo que se le
          enseña al inspector. Cuando el día esté completo, pulsa <strong>Fijar informe</strong>:
          eso lo guarda tal cual, con fecha y firma, y a partir de ahí ya se puede imprimir.{' '}
          <Link to="/ayuda#informes" style={{ color: BRAND.primario, fontWeight: 600 }}>
            Cómo funciona esto
          </Link>
        </p>

        {/* R2a — el selector de fecha iba sin etiqueta y se encogía hasta
            desaparecer en móvil (tres hijos flex sin base mínima). Ahora tiene
            nombre visible y no encoge. */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            gap: '0.75rem 1rem',
            flexWrap: 'wrap',
            marginBottom: '1rem',
          }}
        >
          <label style={{ ...labelStyle, flex: '0 0 auto' }}>
            Día del informe
            <input
              type="date"
              style={{ ...inputStyle, flex: '0 0 auto', minWidth: '9.5rem' }}
              value={fecha}
              max={hoyLocal()}
              onChange={(e) => setFecha(e.target.value)}
              aria-label="Día del informe"
            />
          </label>
          {/* Misma condición que antes (!fijado): solo cambia la presentación,
              de aviso naranja permanente a chip gris. */}
          {!fijado && <Badge color={ESTADO.neutro}>Provisional · se fija al cerrar el día</Badge>}
          <span style={{ marginLeft: 'auto' }} />
          <button
            type="button"
            className="icon-pop btn-shine"
            style={btnPrimarioStyle}
            onClick={() => window.print()}
            disabled={!fijado}
            title={
              fijado
                ? `Imprime el informe fijado (versión ${fijado.version})`
                : 'Primero hay que fijar el informe de este día'
            }
          >
            {I.Imprimir({ s: 17 })}
            Imprimir o PDF
          </button>
          <button
            type="button"
            className="btn-sec"
            style={btnSecundarioStyle}
            onClick={() => void fijar()}
            disabled={!informe || fijando}
          >
            {I.Candado({ s: 16 })}
            {fijando ? 'Fijando…' : 'Fijar informe'}
          </button>
        </div>

        {/* Fuera de las dos secciones a propósito: al resolver el último nombre,
            la lista desaparece — y con ella desaparecería el aviso de lo que
            se acaba de hacer. */}
        {avisoPedidos && <p style={avisoCardStyle(ESTADO.exito)}>{avisoPedidos}</p>}

        {grupos.length > 0 && (
          <section style={{ margin: '0.75rem 0' }}>
            <h3 style={h3Style}>
              Pedidos sin identificar ({pedidosPend.length} en {grupos.length} nombre
              {grupos.length === 1 ? '' : 's'})
            </h3>
            <p style={{ ...mutedTextStyle, margin: '0 0 0.6rem' }}>
              <strong>De todos los días, no solo del que estás viendo.</strong> Estos pedidos
              llegaron de Notion con un nombre que no reconocemos. Están agrupados por nombre:
              dinos <strong>una vez</strong> a qué producto del catálogo corresponde cada nombre y se
              arreglan todos los de ese nombre a la vez — y los que lleguen después se identifican
              solos. Si no es un producto de verdad (por ejemplo, un marcador tipo «Mini tarta»),
              anúlalo. Mientras estén así, no cuentan en el contraste del cierre.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {grupos.map((g) => (
                <Card key={g.clave} style={{ padding: '0.7rem 1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <strong>«{g.texto}»</strong>
                    <span style={mutedTextStyle}>
                      {g.pedidos.length} pedido{g.pedidos.length === 1 ? '' : 's'} ·{' '}
                      {g.desde === g.hasta
                        ? fechaEs(g.desde)
                        : `del ${fechaEs(g.desde)} al ${fechaEs(g.hasta)}`}{' '}
                      · {g.unidades} unidades en total
                    </span>
                    {asignando === g.clave ? (
                      <>
                        <select
                          style={{ ...inputStyle, padding: '0.35rem 0.5rem' }}
                          value={productoElegido}
                          onChange={(e) => setProductoElegido(e.target.value)}
                        >
                          <option value="">— elige producto —</option>
                          {productos.map((pr) => (
                            <option key={pr.id} value={pr.id}>
                              {pr.nombre}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn-shine"
                          style={{ ...btnPrimarioStyle, padding: '0.35rem 0.8rem' }}
                          disabled={!productoElegido || trabajando}
                          onClick={() => void asignarGrupo(g, productoElegido)}
                        >
                          {trabajando ? 'GUARDANDO…' : 'Asignar'}
                        </button>
                        <button
                          type="button"
                          style={{ ...btnSecundarioStyle, padding: '0.35rem 0.8rem' }}
                          onClick={() => setAsignando(null)}
                        >
                          Cancelar
                        </button>
                        {productoElegido && (
                          <span style={{ ...mutedTextStyle, flexBasis: '100%' }}>
                            Se recordará «{g.texto}» →{' '}
                            <strong>{productos.find((pr) => pr.id === productoElegido)?.nombre}</strong> y se
                            resolverán <strong>{g.pedidos.length}</strong> pedido
                            {g.pedidos.length === 1 ? '' : 's'}. Los próximos con ese nombre se
                            identificarán solos.
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem' }}
                          onClick={() => {
                            setAsignando(g.clave);
                            setProductoElegido('');
                          }}
                        >
                          Es este producto
                        </button>
                        <button
                          type="button"
                          disabled={trabajando}
                          style={{
                            ...btnSecundarioStyle,
                            padding: '0.3rem 0.7rem',
                            fontSize: '0.82rem',
                            color: ESTADO.error,
                            borderColor: `${ESTADO.error}66`,
                          }}
                          onClick={() => void anularGrupo(g)}
                        >
                          No es un producto (anular)
                        </button>
                      </>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </section>
        )}

        {descartados.length > 0 && (
          <section style={{ margin: '0.75rem 0' }}>
            <h3 style={h3Style}>Nombres que se anulan solos ({descartados.length})</h3>
            <p style={{ ...mutedTextStyle, margin: '0 0 0.6rem' }}>
              Nombres que alguien marcó como «no es un producto». Los pedidos que lleguen con estos
              nombres entran ya anulados y no aparecen arriba. Si alguno era un producto de verdad,
              quítalo de aquí: los pedidos NUEVOS con ese nombre volverán a preguntarse (los ya
              anulados siguen anulados).
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              {descartados.map((d) => (
                <Card key={d.id} style={{ padding: '0.6rem 1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <strong>«{d.texto_original}»</strong>
                    <span style={mutedTextStyle}>
                      desde el {fechaEs(d.creado_en.slice(0, 10))} · {d.motivo}
                    </span>
                    <button
                      type="button"
                      disabled={trabajando}
                      style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem' }}
                      onClick={() => void dejarDeAnular(d)}
                    >
                      Dejar de anular
                    </button>
                  </div>
                </Card>
              ))}
            </div>
          </section>
        )}


        {error && <ErrorMsg>{error}</ErrorMsg>}
        {!error && errorPendientes && !pendientesPayload && (
          <ErrorMsg>
            No se pudieron cargar los pedidos sin identificar. No se puede saber si quedan pedidos
            por resolver.
          </ErrorMsg>
        )}
        {avisoFijado && (
          <p style={avisoCardStyle(ESTADO.exito)}>
            {I.Check({ s: 18, c: ESTADO.exito })}
            {avisoFijado}
          </p>
        )}
        {!informe && !error && <Cargando texto="Generando informe…" />}

        {informe && m && (
          <>
            {m.fijado && (
              <p
                style={avisoCardStyle(m.difiere_del_fijado ? ESTADO.atencion : ESTADO.exito)}
              >
                {m.difiere_del_fijado
                  ? I.Alerta({ s: 18, c: ESTADO.atencion })
                  : I.Candado({ s: 18, c: ESTADO.exito })}
                {m.difiere_del_fijado
                  ? `Lo que ves ahora no coincide con el informe que se fijó el ${fechaEs(m.fijado_en!.slice(0, 10))} (v${m.version_fijada}). Se imprimirá el fijado; el original no se toca. Si quieres que el papel recoja los cambios, vuelve a fijar.`
                  : `Fijado el ${fechaEs(m.fijado_en!.slice(0, 10))} (v${m.version_fijada}) · sin cambios desde entonces.`}
              </p>
            )}
            {/* Fase 5 — el informe como documento: MISMO componente que el
                montaje de impresión de más abajo (InformeDocumento), aquí
                alimentado con la vista viva. */}
            <InformeDocumento
              obrador={marca.nombre || 'Informe'}
              esVynia={false}
              fecha={fecha}
              hoy={fecha === hoyLocal()}
              fijado={null}
              informe={informe}
            />
          </>
        )}
      </div>

      {/* R2c — lo que sale por la impresora: el snapshot fijado, con su versión
          y su hash, para que el papel sea rastreable hasta el registro. MISMO
          componente InformeDocumento que la vista viva de arriba — solo cambia
          qué datos recibe (fijado.payload, no informe), nunca su estructura. */}
      {fijado && (
        <div className="solo-imprimir">
          <InformeDocumento
            obrador={marca.nombre || 'Informe'}
            esVynia={!!marca.esVynia}
            fecha={fecha}
            hoy={false}
            fijado={{ version: fijado.version, hash: fijado.hash, fijadoEn: fijado.fijado_en }}
            informe={fijado.payload}
          />
        </div>
      )}
    </>
  );
}
