import { useCallback, useEffect, useState } from 'react';
import { consulta, supabase } from '../lib/supabase';
import {
  crearProduccionManual,
  descartarLineaPendiente,
  matchEntidad,
  type ResultadoMatch,
} from '../lib/rpcs';
import { BRAND, FUENTE } from '../constants/brand';
import { fechaDMY } from '../lib/fecha';
import { h3Style, mutedTextStyle } from '../styles/shared';
import { Card, ErrorMsg } from './ui';
import { Adjunto, Button, Hoja, Select, Tabla } from './ui/index';
import type { SelectOpcion, TablaColumna } from './ui/index';
import { I } from './Icons';

// «Líneas pendientes de días ya cerrados» (pantalla Cierres).
//
// Al confirmar un día, cada línea de la hoja que tiene producto y cantidad crea
// su producción. Las que NO (texto que no se pudo leer, producto sin resolver,
// cantidad ausente) quedan aquí, y el informe de ese día las cuenta como
// «producción sin registrar» hasta que alguien decide qué son:
//   · Dar de alta   → sí se produjo: producto + cantidad, crea el lote interno.
//   · Descartar     → no era producción (garabato, error de lectura, ya
//     registrada): motivo obligatorio. No se borra nada (migración 031): el
//     descarte queda anotado con quién, cuándo y por qué, y el informe lo
//     enseña como «descartada» en vez de como hueco.
// La app no decide sola cuál es cuál: junto a cada día enseña con qué comparar
// (la foto de la hoja, los pedidos y lo ya registrado) y, si se pide, a qué
// producto se parece el texto — como pista, nunca asignado.
//
// Rediseño v2 / fase 2 (Zona B): el único overlay real de este fichero — el
// diálogo de «¿por qué se descarta esta línea?», que llevaba
// rgba(27,28,57,0.35) a fuego — ahora es un <Hoja>. La lista de líneas
// pendientes de cada día (texto + producto a resolver + pedidos/sobrante +
// acciones) pasa de divs sueltos a <Tabla>: encaja bien porque cada línea
// tiene un puñado FIJO de campos tipados, igual que ya hacía la tabla de
// Recepciones antes de esta fase. La cabecera de cada día («Ver la hoja» +
// foto + referencia de pedidos/producido) sigue tal cual: es contenido rico
// por día que no cabe en el título de texto plano de un grupo de
// ListaAgrupada, así que no encajaba ahí. Ninguna lógica cambia: descartar,
// dar de alta y pedir pista llaman exactamente a las mismas funciones.

type Simple = { id: string; nombre: string };

type LineaPend = { texto_crudo?: string; producto_id?: string; motivo: string };

type DiaPend = {
  id: string;
  fecha: string;
  foto_path: string | null;
  // `indice` es la posición ORIGINAL en cierres_dia.lineas_pendientes: es lo que
  // identifica la línea en el servidor, aunque otras ya se hayan descartado.
  lineas: { indice: number; linea: LineaPend }[];
  descartadas: number;
};

type Referencia = {
  pedidos: { producto_crudo: string; cantidad: number }[];
  producido: { producto_id: string; cantidad: number; lote_interno: string }[];
};

type Resolucion = { producto_id: string; pedidos: string; sobrante: string };

const MOTIVOS_RAPIDOS = [
  'No es un producto: error de lectura de la foto',
  'Ya está registrada como otra producción',
  'Duplicada en la hoja',
  'No se produjo',
];

// El texto de la hoja trae flechas, signos y la cantidad pegada («<- Bollaol = 2»):
// para buscar parecidos por nombre solo interesan las letras.
function soloLetras(texto: string): string {
  return texto.replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function LineasPendientes({
  productos,
  refresco,
  onAviso,
}: {
  productos: Simple[];
  refresco: number; // súbelo para recargar (p. ej. tras cerrar un día)
  onAviso: (mensaje: string) => void;
}) {
  const [dias, setDias] = useState<DiaPend[] | null>(null);
  const [refs, setRefs] = useState<Record<string, Referencia>>({});
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [res, setRes] = useState<Record<string, Resolucion>>({});
  const [pistas, setPistas] = useState<Record<string, ResultadoMatch | 'buscando' | 'error'>>({});
  const [hojas, setHojas] = useState<Record<string, string>>({});
  const [descartando, setDescartando] = useState<{ dia: DiaPend; indice: number; texto: string } | null>(null);
  const [motivo, setMotivo] = useState('');

  const cargar = useCallback(async () => {
    try {
      const cierres = await consulta(
        'las líneas pendientes de días ya cerrados',
        supabase
          .from('cierres_dia')
          .select('id, fecha, foto_path, lineas_pendientes')
          .eq('estado', 'confirmado')
          .not('lineas_pendientes', 'is', null)
          .order('fecha', { ascending: false }),
      );
      const filas = (cierres ?? []) as unknown as {
        id: string;
        fecha: string;
        foto_path: string | null;
        lineas_pendientes: LineaPend[];
      }[];
      if (filas.length === 0) {
        setDias([]);
        setRefs({});
        setError(null);
        return;
      }
      const descartes = await consulta(
        'las líneas ya descartadas',
        supabase
          .from('cierre_lineas_descartadas')
          .select('cierre_id, indice')
          .in('cierre_id', filas.map((f) => f.id)),
      );
      const hechas = new Set((descartes ?? []).map((d) => `${d.cierre_id}:${d.indice}`));
      const lista: DiaPend[] = filas
        .map((f) => {
          const todas = f.lineas_pendientes.map((linea, indice) => ({ indice, linea }));
          const vivas = todas.filter((x) => !hechas.has(`${f.id}:${x.indice}`));
          return { id: f.id, fecha: f.fecha, foto_path: f.foto_path, lineas: vivas, descartadas: todas.length - vivas.length };
        })
        .filter((d) => d.lineas.length > 0 || d.descartadas > 0);
      const conPendientes = lista.filter((d) => d.lineas.length > 0);

      // Con qué comparar: lo que se pidió ese día y lo que ya se registró.
      const nuevas: Record<string, Referencia> = {};
      if (conPendientes.length > 0) {
        const fechas = [...new Set(conPendientes.map((d) => d.fecha))];
        const [pedidos, prods] = await Promise.all([
          consulta(
            'los pedidos de esos días',
            supabase
              .from('pedidos_ref')
              .select('fecha, producto_crudo, cantidad')
              .in('fecha', fechas)
              .is('anulado_en', null),
          ),
          consulta(
            'las producciones ya registradas de esos días',
            supabase
              .from('producciones')
              .select('fecha, producto_id, cantidad, lote_interno')
              .in('fecha', fechas)
              .is('corregida_por', null),
          ),
        ]);
        for (const f of fechas) {
          nuevas[f] = {
            pedidos: (pedidos ?? []).filter((p) => p.fecha === f),
            producido: (prods ?? []).filter((p) => p.fecha === f),
          };
        }
      }
      setDias(lista);
      setRefs(nuevas);
      setError(null);
    } catch (e) {
      // Sin esto la sección desaparecería y parecería que no queda nada pendiente.
      setError(`${e instanceof Error ? e.message : 'No se pudieron cargar las líneas pendientes.'} No se puede saber si quedan líneas por resolver.`);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar, refresco]);

  const nombreProducto = (id: string) => productos.find((p) => p.id === id)?.nombre ?? 'producto';
  const clave = (d: DiaPend, indice: number) => `${d.id}:${indice}`;
  const editar = (k: string, campo: keyof Resolucion, valor: string) =>
    setRes((prev) => ({ ...prev, [k]: { producto_id: '', pedidos: '', sobrante: '', ...prev[k], [campo]: valor } }));

  async function verHoja(d: DiaPend) {
    if (hojas[d.id]) {
      setHojas((prev) => {
        const { [d.id]: _quitada, ...resto } = prev;
        return resto;
      });
      return;
    }
    if (!d.foto_path) return;
    try {
      const firmada = await consulta(
        'la foto de la hoja',
        supabase.storage.from('fotos').createSignedUrl(d.foto_path, 3600),
      );
      if (firmada?.signedUrl) setHojas((prev) => ({ ...prev, [d.id]: firmada.signedUrl }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la foto de la hoja.');
    }
  }

  async function pedirPista(k: string, texto: string) {
    setPistas((prev) => ({ ...prev, [k]: 'buscando' }));
    try {
      const m = await matchEntidad('producto', soloLetras(texto));
      setPistas((prev) => ({ ...prev, [k]: m }));
    } catch {
      setPistas((prev) => ({ ...prev, [k]: 'error' }));
    }
  }

  async function darDeAlta(d: DiaPend, indice: number, linea: LineaPend) {
    const k = clave(d, indice);
    const r = res[k];
    const productoId = r?.producto_id || linea.producto_id || '';
    const pedidos = r?.pedidos ? Number(r.pedidos) : null;
    const sobrante = r?.sobrante ? Number(r.sobrante) : null;
    const cantidad = (pedidos ?? 0) + (sobrante ?? 0);
    if (!productoId) return setError('Elige el producto para resolver la línea.');
    if (cantidad <= 0) return setError('Indica pedidos y/o sobrante (producido > 0).');
    setOcupado(true);
    setError(null);
    let creada: { lote_interno: string } | null = null;
    try {
      creada = await crearProduccionManual(productoId, d.fecha, cantidad, pedidos, sobrante);
    } catch (e) {
      const m = e instanceof Error ? e.message : 'No se pudo crear la producción.';
      setError(
        m.startsWith('producto_duplicado')
          ? `${m} Si esta línea es esa misma producción ya registrada, descártala en vez de darla de alta.`
          : m,
      );
      setOcupado(false);
      return;
    }
    // La producción ya existe: la línea deja de ser un hueco. Se anota como
    // resuelta (misma tabla que un descarte, con el motivo explícito) para que
    // el informe del día deje de contarla como «sin registrar».
    try {
      await descartarLineaPendiente(
        d.id,
        indice,
        `Resuelta dando de alta la producción (lote ${creada.lote_interno}, ${cantidad} ud)`,
      );
      onAviso(`Producción creada: lote ${creada.lote_interno} (${cantidad} ud). La línea queda anotada como resuelta.`);
    } catch (e) {
      onAviso(
        `Producción creada: lote ${creada.lote_interno} (${cantidad} ud), pero la línea sigue en la lista (${e instanceof Error ? e.message : 'no se pudo anotar'}). Descártala con el motivo «ya dada de alta».`,
      );
    }
    await cargar();
    setOcupado(false);
  }

  async function confirmarDescarte() {
    if (!descartando) return;
    const m = motivo.trim();
    if (m.length < 3) return;
    const { dia, indice } = descartando;
    setOcupado(true);
    setError(null);
    try {
      const r = await descartarLineaPendiente(dia.id, indice, m);
      const fijado = r.informes_fijados.length > 0;
      onAviso(
        `Línea descartada. Queda anotado quién, cuándo y por qué${fijado ? `. Ojo: el informe del ${fechaDMY(dia.fecha)} ya estaba fijado; lo guardado no cambia. Si quieres que el papel refleje el descarte, vuelve a fijarlo en Informes.` : '.'}`,
      );
      setDescartando(null);
      setMotivo('');
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo descartar la línea.');
    } finally {
      setOcupado(false);
    }
  }

  if (error && !dias) return <ErrorMsg>{error}</ErrorMsg>;
  if (!dias) return null;
  const conLineas = dias.filter((d) => d.lineas.length > 0);
  const totalDescartadas = dias.reduce((n, d) => n + d.descartadas, 0);
  if (conLineas.length === 0) return null;

  const opcionesProducto: SelectOpcion[] = [
    { valor: '', etiqueta: '— producto —' },
    ...productos.map((p) => ({ valor: p.id, etiqueta: p.nombre })),
  ];
  const columnas: TablaColumna[] = [
    { clave: 'texto', titulo: 'Línea leída' },
    { clave: 'producto', titulo: 'Producto', ancho: '38%' },
    { clave: 'pedidos', titulo: 'Pedidos', alinear: 'der' },
    { clave: 'sobrante', titulo: 'Sobrante', alinear: 'der' },
  ];

  return (
    <>
      <Card style={{ marginBottom: '1rem' }}>
        <h3 style={h3Style}>Líneas pendientes de días ya cerrados</h3>
        <p style={mutedTextStyle}>
          <strong>¿Qué es esto?</strong> Al confirmar un día, la app crea la producción de cada línea de la hoja que tenía
          producto y cantidad. Estas líneas no: la foto no se leyó bien, o faltaba el producto o la cantidad. Mientras
          sigan aquí, el informe de ese día las cuenta como «producción sin registrar».
        </p>
        <p style={mutedTextStyle}>
          <strong>Qué puedes hacer con cada una:</strong> <strong>Dar de alta</strong> si de verdad se produjo (eliges el
          producto y la cantidad y se crea el lote interno de ese día), o <strong>Descartar</strong> si es un garabato, un
          error de lectura o algo que ya está registrado. Para descartar hay que escribir el motivo; no se borra nada:
          queda anotado y en el informe del día sale como «descartada», ya no como hueco. Para decidir, abre la hoja y
          compara con los pedidos y con lo ya registrado de ese día.
        </p>
        {error && <ErrorMsg>{error}</ErrorMsg>}
        {conLineas.map((d) => {
          const ref = refs[d.fecha];
          return (
            <div key={d.id} className="pendientes-dia">
              <div className="pendientes-dia__cabecera">
                <strong style={{ fontFamily: FUENTE.titulo, color: BRAND.secundario }}>Día {fechaDMY(d.fecha)}</strong>
                {d.foto_path && (
                  // Cabecera del día, no fila de Tabla: size por defecto (44px).
                  <Button variant="secundario" onClick={() => void verHoja(d)}>
                    {hojas[d.id] ? 'Ocultar la hoja' : 'Ver la hoja de ese día'}
                  </Button>
                )}
              </div>
              {hojas[d.id] && (
                <div style={{ marginTop: '0.5rem' }}>
                  <Adjunto
                    url={hojas[d.id] as string}
                    alt={`Hoja de fin de jornada del ${fechaDMY(d.fecha)}`}
                    style={{ maxWidth: '100%', maxHeight: 420, borderRadius: 6, border: `1px solid ${BRAND.muted}` }}
                  />
                </div>
              )}
              {ref && (
                <p style={{ ...mutedTextStyle, margin: '0.4rem 0 0', fontSize: '0.85rem' }}>
                  <strong>Pedidos de ese día:</strong>{' '}
                  {ref.pedidos.length > 0 ? ref.pedidos.map((p) => `${p.producto_crudo} ×${p.cantidad}`).join(' · ') : 'ninguno registrado'}
                  <br />
                  <strong>Ya registrado ese día:</strong>{' '}
                  {ref.producido.length > 0
                    ? ref.producido.map((p) => `${nombreProducto(p.producto_id)} ×${p.cantidad}`).join(' · ')
                    : 'ninguna producción'}
                </p>
              )}
              <div className="pendientes-dia__tabla">
                <Tabla
                  columnas={columnas}
                  filas={d.lineas}
                  clavePrimaria={(item) => clave(d, item.indice)}
                  renderCelda={(item, columna) => {
                    const k = clave(d, item.indice);
                    const r = res[k];
                    const pista = pistas[k];
                    if (columna === 'texto') {
                      return (
                        <>
                          «{item.linea.texto_crudo || '(sin texto)'}»
                          <br />
                          <em className="pendientes-motivo">
                            {item.linea.motivo === 'producto_sin_match' ? 'producto sin resolver' : 'cantidad sin resolver'}
                          </em>
                        </>
                      );
                    }
                    if (columna === 'producto') {
                      return (
                        <div className="pendientes-producto">
                          <Select
                            value={r?.producto_id ?? item.linea.producto_id ?? ''}
                            onChange={(v) => editar(k, 'producto_id', v)}
                            opciones={opcionesProducto}
                          />
                          <div className="pendientes-pista">
                            {pista === undefined && (
                              <button type="button" className="enlace-sutil" onClick={() => void pedirPista(k, item.linea.texto_crudo ?? '')}>
                                ¿A qué producto se parece?
                              </button>
                            )}
                            {pista === 'buscando' && 'Buscando…'}
                            {pista === 'error' && 'No se pudo consultar el catálogo.'}
                            {pista && typeof pista === 'object' && pista.resultado === 'nuevo' && (
                              <>No se parece a ningún producto del catálogo (pista, no decisión: la foto de la hoja manda).</>
                            )}
                            {pista && typeof pista === 'object' && pista.resultado === 'alias' && (
                              <>
                                Ese texto ya se había asociado a <strong>{pista.nombre}</strong>{' '}
                                <Button variant="secundario" size="s" onClick={() => editar(k, 'producto_id', pista.entidad_id)}>
                                  Elegirlo
                                </Button>
                              </>
                            )}
                            {pista && typeof pista === 'object' && pista.resultado === 'candidatos' && (
                              <>
                                Se parece a:{' '}
                                {pista.candidatos.slice(0, 3).map((c) => (
                                  <Button
                                    key={c.entidad_id}
                                    variant="secundario"
                                    size="s"
                                    onClick={() => editar(k, 'producto_id', c.entidad_id)}
                                  >
                                    {c.nombre} ({Math.round(c.score * 100)}%)
                                  </Button>
                                ))}
                                <span className="pendientes-pista__nota"> (solo una pista: no se asigna nada hasta que des de alta)</span>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    }
                    if (columna === 'pedidos') {
                      return (
                        <input
                          type="number"
                          min="0"
                          placeholder="pedidos"
                          className="input-nativo input-nativo--corto"
                          value={r?.pedidos ?? ''}
                          onChange={(e) => editar(k, 'pedidos', e.target.value)}
                        />
                      );
                    }
                    if (columna === 'sobrante') {
                      return (
                        <input
                          type="number"
                          min="0"
                          placeholder="sobrante"
                          className="input-nativo input-nativo--corto"
                          value={r?.sobrante ?? ''}
                          onChange={(e) => editar(k, 'sobrante', e.target.value)}
                        />
                      );
                    }
                    return null;
                  }}
                  filaAcciones={(item) => (
                    <div className="pendientes-acciones">
                      <Button variant="secundario" size="s" disabled={ocupado} onClick={() => void darDeAlta(d, item.indice, item.linea)}>
                        {I.Check({ s: 14 })} Dar de alta
                      </Button>
                      <Button
                        variant="texto"
                        size="s"
                        disabled={ocupado}
                        onClick={() => {
                          setError(null);
                          setMotivo('');
                          setDescartando({ dia: d, indice: item.indice, texto: item.linea.texto_crudo || '(sin texto)' });
                        }}
                      >
                        Descartar
                      </Button>
                    </div>
                  )}
                />
              </div>
            </div>
          );
        })}
        {totalDescartadas > 0 && (
          <p style={{ ...mutedTextStyle, marginTop: '0.9rem', fontSize: '0.82rem' }}>
            Además, {totalDescartadas} {totalDescartadas === 1 ? 'línea ya se ha descartado o resuelto' : 'líneas ya se han descartado o resuelto'} en
            estos días. Su motivo consta en el informe de cada día.
          </p>
        )}
      </Card>

      <Hoja
        abierta={!!descartando}
        onCerrar={() => setDescartando(null)}
        titulo={descartando ? `Descartar «${descartando.texto}» del día ${fechaDMY(descartando.dia.fecha)}` : ''}
      >
        {descartando && (
          <div className="pedir-modal">
            <p style={mutedTextStyle}>
              No se borra: queda anotado con tu nombre, la fecha y este motivo, y el informe de ese día lo enseñará como
              «descartada». Escribe por qué no es producción.
            </p>
            <div className="pendientes-motivos-rapidos">
              {MOTIVOS_RAPIDOS.map((m) => (
                <Button key={m} variant="secundario" onClick={() => setMotivo(m)}>
                  {m}
                </Button>
              ))}
            </div>
            <textarea
              autoFocus
              rows={3}
              className="input-nativo"
              placeholder="Motivo (obligatorio)"
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
            />
            {error && <ErrorMsg>{error}</ErrorMsg>}
            <div className="pedir-modal__acciones">
              <Button variant="secundario" onClick={() => setDescartando(null)}>
                Cancelar
              </Button>
              <Button variant="primario" disabled={motivo.trim().length < 3 || ocupado} onClick={() => void confirmarDescarte()}>
                Descartar la línea
              </Button>
            </div>
          </div>
        )}
      </Hoja>
    </>
  );
}
