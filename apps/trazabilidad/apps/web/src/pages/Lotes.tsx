import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
// `consulta` ya es el estado del buscador de esta pantalla; la lectura que
// lanza en vez de caer a vacío entra con otro nombre.
import { consulta as consultaBd, supabase } from '../lib/supabase';
import { trasEscritura, useConsulta } from '../lib/consulta';
import { ArbolTrazabilidad, BadgeFalta } from '../components/ArbolTrazabilidad';
import {
  abrirLote,
  buscarLote,
  corregirCaducidadLote,
  corregirFechasLote,
  informeDia,
  type ArbolProduccion,
  type InformeDia,
  type NodoArbol,
  type NodoLote,
  type ImpactoCorreccionLote,
  type ResultadoBusquedaLote,
} from '../lib/rpcs';
import { BRAND, ESTADO } from '../constants/brand';
import { seccion } from '../constants/secciones';
import { HojaApertura, estadoDeLasFechas, type LoteAbrible } from './lotes/HojaApertura';
import { HojaCorregirApertura } from './lotes/HojaCorregirApertura';
import { fechaDMY } from '../lib/fecha';
import { mensajeApertura } from './lotes/errores';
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
import { Button } from '../components/ui/index';
import { I } from '../components/Icons';
import { useMarca } from '../auth/MarcaProvider';
import { ListaLotes } from './lotes/ListaLotes';
import {
  idsLotesAnulados,
  idsLotesNoAbribles,
  ingredientesQueCasan,
  recorteLotes,
  textoApertura,
  TOPE_LOTES_POR_INGREDIENTE,
  type ContextoFechas,
  type FilaVigencia,
  type IngredienteSimple,
  type Lote,
  type LoteCorregible,
  avisoFechasCorregidas,
} from './lotes/tipos';

function fecha(d: string | null): string {
  return fechaDMY(d);
}

const h4Style = { ...h3Style, margin: '1rem 0 0.4rem', fontSize: '1rem' };
const h5Style = { ...h3Style, margin: '0.75rem 0 0.25rem', fontSize: '0.9rem' };

// T80: expansión inversa de un lote — qué tocó (recepción de origen,
// elaboraciones que lo registraron, producciones que lo consumieron).
// Es lo que se enseña al inspector en una retirada.
function Resultado({
  r,
  onAbrir,
  onCorregirApertura,
  noAbribles,
  anulados,
}: {
  r: ResultadoBusquedaLote;
  onAbrir?: (l: LoteAbrible) => void;
  onCorregirApertura?: (l: LoteCorregible) => void;
  /** Ids de lotes corregidos o anulados: se ven, pero no se ofrece abrirlos. */
  noAbribles?: Set<string>;
  /** Ids de lotes con la línea del albarán anulada: se rotulan como ANULADOS. */
  anulados?: Set<string>;
}) {
  if (r.tipo === 'produccion') {
    return (
      <div>
        <h4 style={h4Style}>Lote interno de producción</h4>
        <ArbolTrazabilidad arbol={r.detalle} />
      </div>
    );
  }
  if (r.tipo === 'elaboracion') {
    const d = r.detalle;
    return (
      <div>
        <h4 style={h4Style}>Lote interno de elaboración</h4>
        <Card style={{ margin: '0.6rem 0' }}>
          <header style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <strong>{d.receta}</strong> · <code>{d.lote_interno}</code> · {fecha(d.fecha)}
          </header>
          <ul className="arbol">
            {d.lotes.map((l, i) =>
              l.tipo === 'lote' ? (
                <li key={i} className="nodo">
                  <strong>{l.ingrediente}</strong> · lote <code>{l.n_lote}</code>
                  <div style={mutedTextStyle}>
                    caduca {fecha(l.caducidad)} · {textoApertura(l.fecha_apertura, l.fecha_agotamiento)}
                  </div>
                </li>
              ) : (
                <li key={i} className="nodo" style={{ color: ESTADO.error }}>
                  <BadgeFalta /> {l.ingrediente} · sin lote
                </li>
              ),
            )}
          </ul>
        </Card>
      </div>
    );
  }
  const d = r.detalle;
  return (
    <div>
      <h4 style={h4Style}>Lote de proveedor</h4>
      <Card style={{ margin: '0.6rem 0' }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <strong>{d.ingrediente}</strong> · lote <code>{d.n_lote}</code>
        </header>
        {/* Hasta hoy esta ficha era de solo lectura: Elena encontraba el lote
            por su número y no tenía forma de abrirlo sin volver al listado —
            donde además podía no estar (VYNIA-GESTION-PEDIDOS-153894762). El
            estado sale de las dos fechas: la búsqueda no trae la columna. */}
        {onAbrir &&
          !noAbribles?.has(d.lote_id) &&
          estadoDeLasFechas(d.fecha_apertura, d.fecha_agotamiento) === 'cerrado' && (
          <div className="no-imprimir" style={{ marginTop: '0.5rem' }}>
            <Button
              variant="primario"
              size="s"
              onClick={() =>
                onAbrir({
                  id: d.lote_id,
                  n_lote: d.n_lote,
                  ingrediente: d.ingrediente,
                  caducidad: d.caducidad,
                })
              }
            >
              Marcar apertura
            </Button>
          </div>
        )}
        {onCorregirApertura && !noAbribles?.has(d.lote_id) && (
          <div className="no-imprimir" style={{ marginTop: '0.5rem' }}>
            <Button
              variant="texto"
              size="s"
              onClick={() => onCorregirApertura({ id: d.lote_id, n_lote: d.n_lote, ingrediente: d.ingrediente })}
            >
              Corregir apertura
            </Button>
          </div>
        )}
        <div style={{ ...mutedTextStyle, marginTop: '0.25rem' }}>
          caduca {fecha(d.caducidad)} · {textoApertura(d.fecha_apertura, d.fecha_agotamiento, anulados?.has(d.lote_id))}
          {d.recepcion && (
            <>
              {' '}
              · recibido el {fecha(d.recepcion.fecha)} de{' '}
              <strong>{d.recepcion.proveedor ?? 'proveedor sin asignar'}</strong>
            </>
          )}
        </div>
        {d.elaboraciones.length > 0 && (
          <>
            <h5 style={h5Style}>Elaboraciones que lo registraron</h5>
            <ul className="plana" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              {d.elaboraciones.map((e) => (
                <li key={e.elaboracion_id}>
                  {e.receta} · <code>{e.lote_interno}</code> · {fecha(e.fecha)}
                </li>
              ))}
            </ul>
          </>
        )}
        <h5 style={h5Style}>Producciones que lo consumieron</h5>
        {d.producciones.length === 0 ? (
          <Vacio>Ninguna producción consta haberlo consumido.</Vacio>
        ) : (
          <ul className="plana" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            {d.producciones.map((p) => (
              <li key={p.produccion_id}>
                <strong>{p.producto}</strong> · <code>{p.lote_interno}</code> · {fecha(p.fecha)}{' '}
                <Badge color={p.via === 'intermedia' ? ESTADO.seguimiento : ESTADO.info}>
                  {p.via === 'intermedia'
                    ? 'vía elaboración'
                    : p.origen === 'override'
                      ? 'declarado a mano'
                      : 'por defecto'}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function loteACorregible(l: Lote): LoteCorregible {
  return { id: l.id, n_lote: l.n_lote, ingrediente: l.ingredientes?.nombre ?? 'Ingrediente desconocido' };
}

// Hoy en Europe/Madrid como YYYY-MM-DD (para el valor por defecto del input).
function hoyLocal(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Madrid' });
}

// R1 — «qué se hizo ese día». Elena no pregunta por la fecha del albarán ni
// por la de apertura del envase: pregunta por el día en que ELLA produjo, que
// es `producciones.fecha`. Esa es justo la fecha por la que indexa informe_dia,
// así que la búsqueda por día se apoya en esa RPC en vez de filtrar `lotes`
// por `creado_en` (que parecería funcionar y respondería a otra pregunta).

// Recorre el árbol de una producción y junta los lotes de ingrediente que
// entraron en ella, incluidos los que llegan vía elaboración intermedia.
function lotesDelArbol(p: ArbolProduccion): NodoLote[] {
  const vistos = new Map<string, NodoLote>();
  const visita = (n: NodoArbol) => {
    if (n.tipo === 'lote') vistos.set(n.lote_id, n);
    else if (n.tipo === 'elaboracion') n.hijos.forEach(visita);
  };
  if (p.arbol.tipo === 'receta') p.arbol.hijos.forEach(visita);
  return [...vistos.values()];
}

function DiaResultado({ dia, informe }: { dia: string; informe: InformeDia }) {
  const marca = useMarca();
  const lotes = new Map<string, NodoLote>();
  informe.producciones.forEach((p) => lotesDelArbol(p).forEach((l) => lotes.set(l.lote_id, l)));
  const nada =
    informe.producciones.length === 0 &&
    informe.producciones_sin_registrar.length === 0 &&
    informe.recepciones.length === 0;

  return (
    <section>
      <h3 style={h3Style}>Lo que se hizo el {fechaDMY(dia)}</h3>

      {nada ? (
        <Vacio>
          Ese día no consta ninguna producción ni recepción en esta app.
          {marca.tieneHistorico && (
            <>
              {' '}
              <Link to="/historico" style={{ color: BRAND.primario, fontWeight: 600 }}>
                Búscalo en el histórico de Nutrigestión
              </Link>{' '}
              si es anterior a que empezáramos a registrar aquí.
            </>
          )}
        </Vacio>
      ) : (
        <>
          {informe.producciones.length > 0 && (
            <>
              <h4 style={h4Style}>Se produjo ({informe.producciones.length})</h4>
              {informe.producciones.map((p, i) => (
                <ArbolTrazabilidad key={p.produccion.id} arbol={p} indice={i} />
              ))}
            </>
          )}

          {informe.producciones_sin_registrar.map((l, i) => (
            <Card key={i} acento={ESTADO.error} style={{ margin: '0.6rem 0' }}>
              <BadgeFalta /> «{l.texto_crudo}» — línea de la hoja sin producción computable.
            </Card>
          ))}

          {lotes.size > 0 && (
            <>
              <h4 style={h4Style}>Lotes de ingrediente que entraron en lo de ese día ({lotes.size})</h4>
              <ul className="plana" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {[...lotes.values()].map((l) => (
                  <li key={l.lote_id}>
                    <strong>{l.ingrediente}</strong> · lote <code>{l.n_lote}</code> · caduca{' '}
                    {fecha(l.caducidad)}
                  </li>
                ))}
              </ul>
            </>
          )}

          {informe.recepciones.length > 0 && (
            <>
              <h4 style={h4Style}>Entró de proveedor ({informe.recepciones.length})</h4>
              <ul className="plana" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {informe.recepciones.map((r) => (
                  <li key={r.recepcion_id}>
                    <strong>{r.proveedor ?? 'Proveedor sin asignar'}</strong> · {r.lineas.length}{' '}
                    línea(s) <Badge color={r.estado === 'confirmada' ? ESTADO.exito : ESTADO.neutro}>{r.estado}</Badge>
                  </li>
                ))}
              </ul>
            </>
          )}

          <p className="no-imprimir" style={{ marginTop: '0.9rem' }}>
            <Link to="/informes" style={{ color: BRAND.primario, fontWeight: 600 }}>
              Ver el informe completo de ese día →
            </Link>
          </p>
        </>
      )}
    </section>
  );
}

// Clave de caché (lib/consulta.ts) de la lista de lotes. Búsquedas (por
// texto o por día) y el detalle de un lote encontrado siguen sin caché.
const CLAVE_LOTES = 'lotes:lista';

// Tope de la lista. Era 100 y escondía lo que Elena viene a hacer aquí:
// medido el 15-oct-2026 contra producción había 245 lotes vivos, 145 fuera
// del corte y 117 de esos SIN ABRIR — o sea, la mayoría de los envases
// pendientes no se veían (VYNIA-GESTION-PEDIDOS-153894762). 500 cubre hoy
// con margen; lo que no se repite es que el recorte sea MUDO: cuando la
// lista llega al tope, la pantalla lo dice y manda al buscador.
const LIMITE_LOTES = 500;

async function cargarLotesOrdenados(): Promise<Lote[]> {
  const data = await consultaBd(
    'los lotes',
    supabase
      .from('lotes')
      .select(
        'id, n_lote, estado, caducidad, fecha_apertura, ingredientes ( nombre ), ' +
          'recepcion_lineas!inner ( id, anulada_en, recepciones ( fecha, proveedores ( nombre ) ) )',
      )
      .is('corregido_por', null)
      // 030: un lote cuyo producto se quitó del albarán (o cuyo albarán se
      // anuló) no es existencias de nada — y la BD ya no deja abrirlo.
      .is('recepcion_lineas.anulada_en', null)
      // Si algún día el tope vuelve a quedarse corto, que lo que sobreviva
      // sea lo que aún está por abrir, no lo más nuevo: `estado` ordena
      // 'abierto' < 'agotado' < 'cerrado', así que se pide descendente para
      // que los cerrados (los que ella busca) entren primero.
      .order('estado', { ascending: false })
      .order('creado_en', { ascending: false })
      .limit(LIMITE_LOTES),
  );
  // Reporte de Elena: ella viene aquí a marcar la apertura de un envase
  // concreto, y los buscaba en una lista ordenada por fecha de alta — o sea,
  // por un orden que ella no conoce. Alfabético por ingrediente, y dentro
  // del mismo ingrediente primero el que antes caduca (que es el que toca
  // abrir). La consulta trae hasta LIMITE_LOTES (500), ordenados por estado
  // descendente para que, si el recorte llega, los que queden fuera sean los
  // ya abiertos o agotados y no los envases sin abrir (estado `cerrado`); el
  // orden de aquí es de pantalla, no de recorte.
  return [...((data as unknown as Lote[]) ?? [])].sort((a, b) => {
    const na = a.ingredientes?.nombre ?? '';
    const nb = b.ingredientes?.nombre ?? '';
    const porNombre = na.localeCompare(nb, 'es', { sensitivity: 'base' });
    if (porNombre !== 0) return porNombre;
    const ca = a.caducidad ?? '';
    const cb = b.caducidad ?? '';
    if (ca !== cb) return ca.localeCompare(cb);
    return (a.n_lote ?? '').localeCompare(b.n_lote ?? '', 'es', { sensitivity: 'base' });
  });
}

// Cómo está ahora el lote que se va a corregir y si hay otro envase abierto de
// su ingrediente (el que fijaría el «Se agotó el» propuesto). Se lee al abrir
// la hoja y no se saca de la lista: la lista puede estar vieja, y el tope de
// 500 recorta justo los abiertos (ver cargarLotesOrdenados).
async function cargarContextoFechas(loteId: string): Promise<ContextoFechas> {
  const filas = await consultaBd(
    'el lote',
    supabase
      .from('lotes')
      .select('ingrediente_id, fecha_apertura, fecha_agotamiento')
      .eq('id', loteId)
      .limit(1),
  );
  const propio = (filas as unknown as {
    ingrediente_id: string;
    fecha_apertura: string | null;
    fecha_agotamiento: string | null;
  }[])[0];
  if (!propio) throw new Error('lote no encontrado');
  const otros = await consultaBd(
    'los otros lotes abiertos',
    supabase
      .from('lotes')
      .select('n_lote, fecha_apertura')
      .eq('ingrediente_id', propio.ingrediente_id)
      .eq('estado', 'abierto')
      .is('corregido_por', null)
      .neq('id', loteId)
      .limit(1),
  );
  const otro = (otros as unknown as { n_lote: string; fecha_apertura: string | null }[])[0];
  return {
    fecha_apertura: propio.fecha_apertura,
    fecha_agotamiento: propio.fecha_agotamiento,
    otroAbierto: otro && otro.fecha_apertura ? { n_lote: otro.n_lote, fecha_apertura: otro.fecha_apertura } : null,
  };
}

const CLAVE_INGREDIENTES = 'lotes:ingredientes';

// El catálogo de nombres, para poder buscar un lote por su ingrediente sin
// que los acentos manden (ver ingredientesQueCasan). Son 121 filas el
// 16-oct-2026: cabe entero y se cachea como las demás listas.
async function cargarIngredientes(): Promise<IngredienteSimple[]> {
  const data = await consultaBd(
    'los ingredientes',
    supabase.from('ingredientes').select('id, nombre').order('nombre'),
  );
  return (data as unknown as IngredienteSimple[]) ?? [];
}

// Lotes vigentes de un conjunto de ingredientes. Deliberadamente PLANA: la
// búsqueda por nº de lote devuelve el árbol entero de cada resultado
// (trazabilidad_lote → fn_producciones_que_consumen), y eso medido el
// 16-oct-2026 contra producción cuesta 549 ms para los 29 lotes que casan
// «harina» — una búsqueda por ingrediente puede casar 204, y nadie necesita
// el árbol de 204 lotes a la vez. Aquí se listan los lotes para verlos,
// abrirlos o corregirles la caducidad; para la trazabilidad completa de uno,
// se busca por su nº de lote, que es lo que ya hacía esta pantalla.
async function cargarLotesDeIngredientes(ids: string[]): Promise<Lote[]> {
  if (ids.length === 0) return [];
  const data = await consultaBd(
    'los lotes de ese ingrediente',
    supabase
      .from('lotes')
      .select(
        'id, n_lote, estado, caducidad, fecha_apertura, ingredientes ( nombre ), ' +
          'recepcion_lineas!inner ( id, anulada_en, recepciones ( fecha, proveedores ( nombre ) ) )',
      )
      .in('ingrediente_id', ids)
      .is('corregido_por', null)
      .is('recepcion_lineas.anulada_en', null)
      .order('caducidad', { ascending: true })
      .limit(TOPE_LOTES_POR_INGREDIENTE + 1),
  );
  return (data as unknown as Lote[]) ?? [];
}

// `trazabilidad_lote` devuelve también lotes corregidos o de un producto
// quitado del albarán (el inspector los necesita ver), pero no dice cuáles; se
// preguntan aparte por id. Si esta lectura falla, no se esconde nada: el botón
// se ofrece y la BD sigue rechazando la apertura (`lote_corregido`,
// `lote_anulado`), que mensajeApertura ya traduce.
async function lotesNoAbribles(
  resultados: ResultadoBusquedaLote[],
): Promise<{ noAbribles: Set<string>; anulados: Set<string> }> {
  const ids = resultados.flatMap((r) => (r.tipo === 'lote_proveedor' ? [r.detalle.lote_id] : []));
  const vacio = { noAbribles: new Set<string>(), anulados: new Set<string>() };
  if (ids.length === 0) return vacio;
  try {
    const filas = await consultaBd(
      'la vigencia de los lotes',
      supabase.from('lotes').select('id, corregido_por, recepcion_lineas ( anulada_en )').in('id', ids),
    );
    const f = (filas as unknown as FilaVigencia[]) ?? [];
    return { noAbribles: idsLotesNoAbribles(f), anulados: idsLotesAnulados(f) };
  } catch {
    return vacio;
  }
}

export function Lotes() {
  const marca = useMarca();
  // Caché stale-while-revalidate: mismo patrón que las demás listas.
  const { datos: lotesPayload, cargando: cargandoLotes, error: errorLotesCarga, recargar: recargarLotes } = useConsulta(
    CLAVE_LOTES,
    cargarLotesOrdenados,
  );
  const [lotes, setLotes] = useState<Lote[] | null>(() => lotesPayload ?? null);
  const [error, setError] = useState<string | null>(null);
  const [consulta, setConsulta] = useState('');
  const [buscando, setBuscando] = useState(false);
  const [resultados, setResultados] = useState<ResultadoBusquedaLote[] | null>(null);
  // Lotes de la búsqueda corregidos o anulados: no se ofrece «Marcar apertura».
  const [noAbribles, setNoAbribles] = useState<Set<string>>(() => new Set());
  const [anulados, setAnulados] = useState<Set<string>>(() => new Set());
  const [errorBusqueda, setErrorBusqueda] = useState<string | null>(null);

  // Búsqueda por día (R1), independiente de la de texto.
  const [dia, setDia] = useState('');
  const [diaConsultado, setDiaConsultado] = useState<string | null>(null);
  const [informeDelDia, setInformeDelDia] = useState<InformeDia | null>(null);
  const [buscandoDia, setBuscandoDia] = useState(false);

  // Apertura manual de envases (feedback de Elena): lote cerrado → «Abrir»
  // con la fecha real de apertura. Si otro lote del ingrediente estaba
  // abierto, abrir_lote lo agota en la misma transacción (relevo).
  const [abriendoId, setAbriendoId] = useState<string | null>(null);
  // Apertura desde un resultado de BÚSQUEDA, que no está en `lotes` y por eso
  // no cabía en `abriendoId` (VYNIA-GESTION-PEDIDOS-153894762). Mismo
  // formulario (HojaApertura) y mismo camino de escritura.
  const [abriendoBuscado, setAbriendoBuscado] = useState<LoteAbrible | null>(null);
  const [fechaApertura, setFechaApertura] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  // Corregir la caducidad de un lote ya registrado (petición de Elena).
  const [corrigiendoId, setCorrigiendoId] = useState<string | null>(null);
  // Con la búsqueda por ingrediente hay DOS listas en pantalla, y un mismo
  // lote puede salir en las dos. Sin esto, pulsar «Abrir» o «Corregir» en una
  // abría también la hoja de la otra, superpuestas.
  const [ambitoHoja, setAmbitoHoja] = useState<'lista' | 'ingrediente'>('lista');
  const [caducidadNueva, setCaducidadNueva] = useState('');
  const [motivoCorreccion, setMotivoCorreccion] = useState('');
  const [impacto, setImpacto] = useState<ImpactoCorreccionLote['impacto'] | null>(null);

  // «Corregir apertura»: un solo estado para los tres sitios desde donde se
  // pide (lista, lista por ingrediente, ficha de un resultado).
  const [corrigiendoApertura, setCorrigiendoApertura] = useState<LoteCorregible | null>(null);
  const corrigiendoAperturaRef = useRef<string | null>(null);
  const [contextoFechas, setContextoFechas] = useState<ContextoFechas | null>(null);
  const [errorContextoFechas, setErrorContextoFechas] = useState<string | null>(null);

  // Búsqueda por nombre de ingrediente, en el mismo campo que la de nº de lote.
  const { datos: ingredientes } = useConsulta(CLAVE_INGREDIENTES, cargarIngredientes);
  const [lotesPorIngrediente, setLotesPorIngrediente] = useState<Lote[] | null>(null);
  // Una búsqueda que falló no es una búsqueda vacía: sin esto, la pantalla
  // dice «nada con ese nº de lote ni con ese ingrediente» justo encima del
  // error que dice que no se pudo buscar, y se contradice.
  const [falloAlgunaBusqueda, setFalloAlgunaBusqueda] = useState(false);
  const [ingredientesCasados, setIngredientesCasados] = useState<string[]>([]);
  // El texto que produjo los resultados que hay en pantalla. No vale `consulta`
  // (el input vivo): si Elena lo edita sin pulsar Buscar, el refresco de
  // después de corregir traería otros lotes bajo el encabezado viejo.
  const [idsBuscados, setIdsBuscados] = useState<string[]>([]);

  // Sincroniza el estado local por IDENTIDAD de `lotesPayload` (revisión de
  // calidad-seguridad del PR, 24-sep-2026, 🔴): el guard «solo la primera
  // vez» dejaba sin aplicar cualquier revalidación posterior — p. ej. la que
  // dispara `recargar()` tras confirmar una recepción en otra pantalla (que
  // crea lotes) y volver aquí. Seguro resincronizar siempre: la única
  // edición inline (Marcar apertura) vive en `abriendoId`/`fechaApertura`,
  // estado separado que no se pisa al refrescar `lotes`.
  const ultimoPayloadSincronizado = useRef<typeof lotesPayload>(undefined);
  useEffect(() => {
    if (!lotesPayload || lotesPayload === ultimoPayloadSincronizado.current) return;
    ultimoPayloadSincronizado.current = lotesPayload;
    setLotes(lotesPayload);
  }, [lotesPayload]);

  // Único camino de lectura tras escribir: `trasEscritura()` + `recargar()`
  // del hook, sin fetch paralelo propio (mismo criterio que las demás
  // páginas). Sigue siendo `async` porque `confirmarApertura()` la espera
  // antes de seguir, aunque ya no haga una espera real de red: solo dispara
  // la revalidación del hook.
  async function cargar() {
    trasEscritura();
    recargarLotes();
  }

  // Acepta la forma mínima (LoteAbrible) y no un `Lote` entero: la apertura
  // tiene que salir también desde un resultado de búsqueda, que no está en la
  // lista cargada. Es el único camino que llama a abrir_lote.
  async function confirmarApertura(l: LoteAbrible) {
    setOcupado(true);
    setError(null);
    setAviso(null);
    // El impacto es de la corrección anterior: dejarlo pegado bajo el aviso
    // de ESTE lote se lee como si sus producciones fueran las de este.
    setImpacto(null);
    try {
      await abrirLote(l.id, fechaApertura || undefined);
      setAviso(`Lote ${l.n_lote} de ${l.ingrediente} abierto el ${fechaDMY(fechaApertura || hoyLocal())}.`);
      setAbriendoId(null);
      setAbriendoBuscado(null);
      await cargar();
      // El resultado de búsqueda que se ve en pantalla acaba de quedarse
      // viejo (seguiría diciendo «abierto —»): se vuelve a pedir. La búsqueda
      // no tiene caché, así que esto lee el estado nuevo.
      if (consulta.trim() !== '') await relanzarBusqueda();
    } catch (e) {
      setError(mensajeApertura(e));
    } finally {
      setOcupado(false);
    }
  }

  async function buscar(e: FormEvent) {
    e.preventDefault();
    await relanzarBusqueda();
  }

  // El cuerpo de la búsqueda, sin el evento: así puede relanzarse sola tras
  // abrir un envase desde un resultado, que si no se quedaría pintando el
  // estado anterior.
  async function relanzarBusqueda() {
    const texto = consulta.trim();
    if (!texto) {
      setResultados(null);
      setLotesPorIngrediente(null);
      setIngredientesCasados([]);
      setIdsBuscados([]);
      setErrorBusqueda(null);
      return;
    }
    setBuscando(true);
    setErrorBusqueda(null);
    setImpacto(null);
    setFalloAlgunaBusqueda(false);
    try {
      // Dos preguntas distintas sobre el mismo texto, y las dos valen: «de
      // dónde salió ESTE lote» (nº de lote → árbol completo) y «qué lotes
      // tengo de ESTO» (nombre de ingrediente → lista para abrir o corregir).
      // Van en paralelo porque son independientes; si una falla, la otra se
      // sigue enseñando en vez de dejar la pantalla vacía.
      // El catálogo puede no haber llegado aún (el hook revalida al montar),
      // y buscar contra una lista vacía habría devuelto «no hay nada» justo
      // al entrar y escribir — el peor momento para mentir. Si falta, se pide
      // ahora; si eso falla, la mitad por nº de lote sigue funcionando.
      const catalogo = ingredientes ?? (await cargarIngredientes().catch(() => []));
      const casados = ingredientesQueCasan(catalogo, texto);
      const [porLote, porIngrediente] = await Promise.allSettled([
        buscarLote(texto),
        cargarLotesDeIngredientes(casados.map((i) => i.id)),
      ]);
      setResultados(porLote.status === 'fulfilled' ? porLote.value : []);
      const vig = porLote.status === 'fulfilled' ? await lotesNoAbribles(porLote.value) : null;
      setNoAbribles(vig?.noAbribles ?? new Set());
      setAnulados(vig?.anulados ?? new Set());
      setLotesPorIngrediente(porIngrediente.status === 'fulfilled' ? porIngrediente.value : null);
      setIngredientesCasados(casados.map((i) => i.nombre));
      setIdsBuscados(casados.map((i) => i.id));
      if (porLote.status === 'rejected' && porIngrediente.status === 'rejected') {
        setErrorBusqueda('No se pudo buscar. Inténtalo de nuevo en unos segundos.');
        setResultados(null);
      } else if (porLote.status === 'rejected') {
        // Media búsqueda caída se dice: enseñar solo los lotes del ingrediente
        // sin avisar se lee como «ese nº de lote no existe».
        setFalloAlgunaBusqueda(true);
        setErrorBusqueda('No se pudo buscar por nº de lote; abajo van los lotes del ingrediente.');
      } else if (porIngrediente.status === 'rejected') {
        setFalloAlgunaBusqueda(true);
        setErrorBusqueda('No se pudieron buscar los lotes por ingrediente; arriba va lo del nº de lote.');
      }
    } catch {
      setErrorBusqueda('No se pudo buscar. Inténtalo de nuevo en unos segundos.');
      setResultados(null);
      setLotesPorIngrediente(null);
    } finally {
      setBuscando(false);
    }
  }

  function iniciarCorreccion(l: Lote, ambito: 'lista' | 'ingrediente') {
    setAviso(null);
    setError(null);
    setImpacto(null);
    setAmbitoHoja(ambito);
    // Solo un id vivo: hasta ahora el invariante lo sostenía el velo modal de
    // la Hoja, no el estado, y un lote que sale de la lista con la hoja
    // abierta la desmonta dejando el id puesto.
    setAbriendoId(null);
    setCorrigiendoId(l.id);
    // Arranca con la que hay puesta: Elena viene a cambiar el mes o el año,
    // no a teclear la fecha entera otra vez.
    setCaducidadNueva(l.caducidad ?? '');
    setMotivoCorreccion('');
  }

  async function iniciarCorregirApertura(l: LoteCorregible) {
    setAviso(null);
    setError(null);
    setImpacto(null);
    setAbriendoId(null);
    setAbriendoBuscado(null);
    setCorrigiendoId(null);
    setContextoFechas(null);
    setErrorContextoFechas(null);
    corrigiendoAperturaRef.current = l.id;
    setCorrigiendoApertura(l);
    try {
      const ctx = await cargarContextoFechas(l.id);
      // Si Elena ya la cerró o abrió otra mientras tanto, no se pisa.
      if (corrigiendoAperturaRef.current === l.id) setContextoFechas(ctx);
    } catch {
      setErrorContextoFechas('No se pudo leer el lote. Cierra esta hoja y vuelve a intentarlo.');
    }
  }

  async function guardarAperturaCorregida(l: LoteCorregible, apertura: string, agotamiento: string, motivo: string) {
    setOcupado(true);
    setError(null);
    setAviso(null);
    setImpacto(null);
    try {
      await corregirFechasLote(l.id, apertura || null, agotamiento || null, motivo);
      setAviso(avisoFechasCorregidas(l.n_lote, apertura, agotamiento));
      corrigiendoAperturaRef.current = null;
      setCorrigiendoApertura(null);
      setContextoFechas(null);
      await cargar();
      if (lotesPorIngrediente !== null && idsBuscados.length > 0) {
        setLotesPorIngrediente(await cargarLotesDeIngredientes(idsBuscados));
      }
      if (consulta.trim() !== '') await relanzarBusqueda();
    } catch (e) {
      // Igual que en la caducidad: la RPC pudo aplicarse y perderse la
      // respuesta, así que la caché se vacía también aquí.
      trasEscritura();
      recargarLotes();
      setError(mensajeApertura(e));
    } finally {
      setOcupado(false);
    }
  }

  async function confirmarCorreccion(l: Lote) {
    const lineaId = l.recepcion_lineas?.id;
    if (!lineaId) return;
    setOcupado(true);
    setError(null);
    setAviso(null);
    setImpacto(null);
    try {
      const r = await corregirCaducidadLote(lineaId, caducidadNueva, motivoCorreccion.trim());
      setAviso(
        `Caducidad del lote ${l.n_lote} corregida: ahora caduca el ${fechaDMY(caducidadNueva)}. ` +
          'La fecha anterior queda guardada en el histórico.',
      );
      // El lote corregido es OTRO (la RPC crea uno nuevo enlazado al viejo),
      // así que no se parchea la fila: se recarga todo lo que lo enseñaba.
      setImpacto(r.impacto ?? null);
      setCorrigiendoId(null);
      setMotivoCorreccion('');
      setCaducidadNueva('');
      await cargar();
      if (lotesPorIngrediente !== null && idsBuscados.length > 0) {
        setLotesPorIngrediente(await cargarLotesDeIngredientes(idsBuscados));
      }
    } catch (e) {
      // La RPC puede haberse aplicado y haberse perdido la respuesta: si la
      // caché no se vacía, la lista sigue enseñando la caducidad vieja al
      // volver a esta pantalla. Lo exige el CLAUDE.md, «también en el catch».
      trasEscritura();
      recargarLotes();
      // Mismo reparto que en confirmarApertura: el `codigo: prosa` crudo de la
      // RPC no se enseña tal cual (CONSEJO_APERTURA cubre los códigos que
      // comparten las RPCs de lotes).
      setError(mensajeApertura(e));
    } finally {
      setOcupado(false);
    }
  }

  async function buscarDia(e: FormEvent) {
    e.preventDefault();
    if (!dia) return;
    setBuscandoDia(true);
    setErrorBusqueda(null);
    setInformeDelDia(null);
    try {
      setInformeDelDia(await informeDia(dia));
      setDiaConsultado(dia);
    } catch {
      setErrorBusqueda('No se pudo consultar ese día. Inténtalo de nuevo en unos segundos.');
      setDiaConsultado(null);
    } finally {
      setBuscandoDia(false);
    }
  }

  return (
    <>
      <TituloPantalla titulo={seccion('lotes').titulo} sub="Busca por nº de lote o por ingrediente, o mira qué se hizo un día concreto." />

      <form
        className="no-imprimir"
        onSubmit={(e) => void buscar(e)}
        style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0.75rem 0 0.5rem' }}
      >
        <input
          type="search"
          style={{ ...inputStyle, flex: '1 1 16rem', minWidth: 0 }}
          value={consulta}
          onChange={(e) => setConsulta(e.target.value)}
          placeholder="Nº de lote o nombre de ingrediente"
          aria-label="Buscar lote"
        />
        <button type="submit" className="btn-shine" style={btnPrimarioStyle} disabled={buscando}>
          {I.Buscar({ s: 17 })}
          {buscando ? 'Buscando…' : 'Buscar'}
        </button>
      </form>

      {/* R1: buscar por día. Etiquetado con la pregunta que Elena hace de
          verdad («qué hice el 1 de junio»), no con el nombre de la columna. */}
      <form
        className="no-imprimir"
        onSubmit={(e) => void buscarDia(e)}
        style={{ ...cardStyle, display: 'flex', gap: '0.75rem 1rem', flexWrap: 'wrap', alignItems: 'flex-end', padding: '0.8rem 1rem', margin: '0 0 1rem' }}
      >
        <label style={{ ...labelStyle, flex: '0 1 auto' }}>
          ¿Qué se hizo un día concreto?
          <input
            type="date"
            style={{ ...inputStyle, minWidth: '9.5rem' }}
            value={dia}
            max={hoyLocal()}
            onChange={(e) => setDia(e.target.value)}
            aria-label="Día a consultar"
          />
        </label>
        <button type="submit" className="btn-sec" style={btnSecundarioStyle} disabled={!dia || buscandoDia}>
          {I.Calendario({ s: 17 })}
          {buscandoDia ? 'Buscando…' : 'Ver ese día'}
        </button>
        {diaConsultado && (
          <button
            type="button"
            className="btn-sec"
            style={{ ...btnSecundarioStyle, padding: '0.5rem 0.9rem' }}
            onClick={() => {
              setDiaConsultado(null);
              setInformeDelDia(null);
            }}
          >
            Quitar
          </button>
        )}
        {marca.tieneHistorico && (
          <span style={{ ...mutedTextStyle, flexBasis: '100%' }}>
            ¿Buscas algo anterior a esta app?{' '}
            <Link to="/historico" style={{ color: BRAND.primario, fontWeight: 600 }}>
              Histórico de Nutrigestión
            </Link>
          </span>
        )}
      </form>

      {errorBusqueda && <ErrorMsg>{errorBusqueda}</ErrorMsg>}
      {diaConsultado && informeDelDia && <DiaResultado dia={diaConsultado} informe={informeDelDia} />}
      {resultados !== null && (
        <section>
          {resultados.length === 0 &&
          (lotesPorIngrediente === null || lotesPorIngrediente.length === 0) &&
          !falloAlgunaBusqueda ? (
            <Vacio>
              Nada con ese nº de lote ni con ese ingrediente. La búsqueda ignora guiones, espacios,
              mayúsculas y acentos.
            </Vacio>
          ) : (
            <>
              {resultados.map((r, i) => (
                <Resultado
                  key={i}
                  r={r}
                  noAbribles={noAbribles}
                  anulados={anulados}
                  onCorregirApertura={(l) => void iniciarCorregirApertura(l)}
                  onAbrir={(l) => {
                    setAviso(null);
                    setError(null);
                    setAbriendoBuscado(l);
                    setFechaApertura(hoyLocal());
                  }}
                />
              ))}
              {resultados.length > 0 && (
                <button
                  type="button"
                  className="no-imprimir icon-pop btn-sec"
                  style={btnSecundarioStyle}
                  onClick={() => window.print()}
                >
                  {I.Imprimir({ s: 17 })}
                  Imprimir resultado
                </button>
              )}
            </>
          )}
        </section>
      )}

      {/* Lo que tengo de ESE ingrediente. Es la otra pregunta que trae el
          mismo campo de búsqueda (petición de Elena, Sentry 153893638), y
          viene accionable: desde aquí se abre el envase o se le corrige la
          caducidad, con las mismas filas de la lista de abajo. */}
      {lotesPorIngrediente !== null && lotesPorIngrediente.length > 0 && (
        <section className="no-imprimir">
          <h3 style={h3Style}>
            Lotes de {ingredientesCasados.length === 1 ? ingredientesCasados[0] : 'los ingredientes que coinciden'}
          </h3>
          <p style={{ ...mutedTextStyle, margin: '0 0 0.6rem' }}>
            {ingredientesCasados.length > 1 && <>Coinciden {ingredientesCasados.join(', ')}. </>}
            Ordenados por el que antes caduca.
            {recorteLotes(lotesPorIngrediente).hayMas && (
              <>
                {' '}
                <strong>
                  Hay más de {TOPE_LOTES_POR_INGREDIENTE}: se listan los {TOPE_LOTES_POR_INGREDIENTE} primeros.
                </strong>{' '}
                Afina el nombre para verlos todos.
              </>
            )}
          </p>
          <ListaLotes
            lotes={recorteLotes(lotesPorIngrediente).visibles}
            abriendoId={ambitoHoja === 'ingrediente' ? abriendoId : null}
            fechaApertura={fechaApertura}
            ocupado={ocupado}
            hoy={hoyLocal()}
            onIniciarApertura={(l) => {
              setAviso(null);
              setError(null);
              setAmbitoHoja('ingrediente');
              setCorrigiendoId(null);
              setAbriendoId(l.id);
              setFechaApertura(hoyLocal());
            }}
            onCambiarFechaApertura={(iso) => setFechaApertura(iso ?? '')}
            onCancelarApertura={() => setAbriendoId(null)}
            onConfirmarApertura={(l) =>
              void confirmarApertura({
                id: l.id,
                n_lote: l.n_lote,
                ingrediente: l.ingredientes?.nombre ?? 'ingrediente',
                caducidad: l.caducidad,
              })
            }
            corrigiendoId={ambitoHoja === 'ingrediente' ? corrigiendoId : null}
            caducidadNueva={caducidadNueva}
            motivoCorreccion={motivoCorreccion}
            onIniciarCorreccion={(l) => iniciarCorreccion(l, 'ingrediente')}
            onCambiarCaducidad={(iso) => setCaducidadNueva(iso ?? '')}
            onCambiarMotivo={setMotivoCorreccion}
            onCancelarCorreccion={() => setCorrigiendoId(null)}
            onConfirmarCorreccion={(l) => void confirmarCorreccion(l)}
            onCorregirApertura={(l) => void iniciarCorregirApertura(loteACorregible(l))}
          />
        </section>
      )}

      <HojaApertura
        lote={abriendoBuscado}
        fecha={fechaApertura}
        hoy={hoyLocal()}
        ocupado={ocupado}
        onCambiarFecha={(iso) => setFechaApertura(iso ?? '')}
        onCancelar={() => setAbriendoBuscado(null)}
        onConfirmar={(l) => void confirmarApertura(l)}
      />

      <HojaCorregirApertura
        lote={corrigiendoApertura}
        contexto={contextoFechas}
        errorContexto={errorContextoFechas}
        hoy={hoyLocal()}
        ocupado={ocupado}
        onCancelar={() => {
          corrigiendoAperturaRef.current = null;
          setCorrigiendoApertura(null);
        }}
        onGuardar={(l, a, g, m) => void guardarAperturaCorregida(l, a, g, m)}
      />

      {aviso && (
        <p style={{ color: ESTADO.exito, fontWeight: 600, margin: '0 0 0.75rem' }}>{aviso}</p>
      )}
      {/* Lo que ya había consumido el lote que se acaba de corregir. La RPC lo
          devuelve siempre y no se puede tragar: si ese lote entró en una
          producción, su informe lo enseña con la caducidad nueva. */}
      {impacto &&
        (impacto.producciones_afectadas.length > 0 ||
          impacto.elaboraciones_afectadas.length > 0 ||
          impacto.informes_fijados_afectados.length > 0) && (
          <Card acento={ESTADO.seguimiento} style={{ margin: '0 0 0.75rem' }}>
            {impacto.informes_fijados_afectados.length > 0 && (
              <p style={{ margin: '0 0 0.4rem' }}>
                <strong>
                  Ojo: {impacto.informes_fijados_afectados.length === 1 ? 'el informe' : 'los informes'} del{' '}
                  {impacto.informes_fijados_afectados.map((i) => fecha(i.fecha)).join(', ')} ya{' '}
                  {impacto.informes_fijados_afectados.length === 1 ? 'estaba fijado' : 'estaban fijados'}
                </strong>
                ; lo guardado no cambia. Si quieres que el papel refleje la caducidad corregida, vuelve a
                fijarlo en <Link to="/informes" style={{ color: BRAND.primario, fontWeight: 600 }}>Informes</Link>.
              </p>
            )}
            {(impacto.producciones_afectadas.length > 0 || impacto.elaboraciones_afectadas.length > 0) && (
              <>
                <strong>Ese lote ya se había usado:</strong>
                <ul
                  className="plana"
                  style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginTop: '0.4rem' }}
                >
                  {impacto.producciones_afectadas.map((p) => (
                    <li key={p.produccion_id}>
                      {p.producto} · <code>{p.lote_interno}</code> · {fecha(p.fecha)}
                    </li>
                  ))}
                  {impacto.elaboraciones_afectadas.map((e) => (
                    <li key={e.elaboracion_id}>
                      {e.receta} · <code>{e.lote_interno}</code> · {fecha(e.fecha)}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        )}
      {error && <ErrorMsg>{error}</ErrorMsg>}
      {errorLotesCarga && !lotes && !error && (
        <ErrorMsg>No se pudieron cargar los lotes. Inténtalo de nuevo en unos segundos.</ErrorMsg>
      )}
      {(cargandoLotes || !lotes) && !error && !errorLotesCarga && <Cargando texto="Cargando lotes…" />}
      {lotes && (
        <div className="no-imprimir">
          <h3 style={h3Style}>Lotes por ingrediente (A → Z)</h3>
          <p style={{ ...mutedTextStyle, margin: '0 0 0.6rem' }}>
            Ordenados por nombre de ingrediente y, dentro de cada uno, por el que antes caduca.
          </p>
          {lotes.length >= LIMITE_LOTES && (
            <p style={{ color: ESTADO.atencion, fontWeight: 600, margin: '0 0 0.6rem' }}>
              Hay más lotes de los que caben en esta lista ({LIMITE_LOTES}). Si no encuentras uno,
              búscalo arriba por su número de lote: desde ahí también puedes marcar la apertura.
            </p>
          )}
          {lotes.length === 0 ? (
            <Vacio>Sin lotes aún. Aparecerán aquí en cuanto se confirme la primera recepción.</Vacio>
          ) : (
            <ListaLotes
              lotes={lotes}
              abriendoId={ambitoHoja === 'lista' ? abriendoId : null}
              fechaApertura={fechaApertura}
              ocupado={ocupado}
              hoy={hoyLocal()}
              onIniciarApertura={(l) => {
                setAviso(null);
                setError(null);
                setAmbitoHoja('lista');
                setCorrigiendoId(null);
                setAbriendoId(l.id);
                setFechaApertura(hoyLocal());
              }}
              onCambiarFechaApertura={(iso) => setFechaApertura(iso ?? '')}
              onCancelarApertura={() => setAbriendoId(null)}
              onConfirmarApertura={(l) =>
                void confirmarApertura({
                  id: l.id,
                  n_lote: l.n_lote,
                  ingrediente: l.ingredientes?.nombre ?? 'ingrediente',
                  caducidad: l.caducidad,
                })
              }
              corrigiendoId={ambitoHoja === 'lista' ? corrigiendoId : null}
              caducidadNueva={caducidadNueva}
              motivoCorreccion={motivoCorreccion}
              onIniciarCorreccion={(l) => iniciarCorreccion(l, 'lista')}
              onCambiarCaducidad={(iso) => setCaducidadNueva(iso ?? '')}
              onCambiarMotivo={setMotivoCorreccion}
              onCancelarCorreccion={() => setCorrigiendoId(null)}
              onConfirmarCorreccion={(l) => void confirmarCorreccion(l)}
              onCorregirApertura={(l) => void iniciarCorregirApertura(loteACorregible(l))}
            />
          )}
        </div>
      )}
    </>
  );
}
