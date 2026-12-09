// Incidencias del obrador — avería, corte de luz o de agua, lo que sea que
// altere el día — con la hora a la que se resolvió y si afectó a la apertura.
//
// Petición de Elena (VYNIA-GESTION-PEDIDOS-23): «una pestaña para registrar las
// incidencias del obrador: fecha, descripción, hora de resolución y si afectó a
// la apertura». Ejemplo suyo: el 27-oct se fundió el fusible del cuadro general,
// se arregló a las 18:00 y ese día no se pudo abrir.
//
// Mismas reglas que los controles diarios (Controles.tsx):
//   · Una incidencia sin resolver se anota SIN hora, y se cierra después con
//     «Marcar resuelta». La app no inventa horas.
//   · Nada se borra ni se pisa: corregir escribe otra versión con motivo y las
//     dos quedan guardadas (restricción #2, append-only en BD).
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { consulta, supabase } from '../lib/supabase';
import type { Database } from '../lib/database.types';
import { corregirIncidencia, registrarIncidencia, resolverIncidencia } from '../lib/rpcs';
import { BRAND, ESTADO } from '../constants/brand';
import { seccion } from '../constants/secciones';
import { fechaDMY, fechaHoraDMY } from '../lib/fecha';
import { useMarca } from '../auth/MarcaProvider';
import { PAGINA, ROTULO_NO_OFICIAL, hoyMadrid, leerTodas, periodoDeClave, periodosDisponibles } from './controles/periodo';
import { horaCorta } from './controles/cloro';
import {
  errorDeIncidencia,
  ordenar,
  resumen,
  versionesPrevias,
  vigentes,
  type DatosIncidencia,
} from './incidencias/logica';
import { cardStyle, h3Style, inputStyle, mutedTextStyle } from '../styles/shared';
import { Badge, Cargando, Card, ErrorMsg } from '../components/ui';
import { Button, Cabecera, Field, FechaInput, Hoja, Select, Tabla } from '../components/ui/index';
import type { TablaColumna } from '../components/ui/index';
import { I } from '../components/Icons';

type Registro = Pick<
  Database['public']['Tables']['incidencias_obrador']['Row'],
  'id' | 'fecha' | 'descripcion' | 'hora_resolucion' | 'afecto_apertura' | 'registrado_en' | 'corrige_a' | 'motivo_correccion'
>;

const OPCIONES_APERTURA = [
  { valor: 'si', etiqueta: 'Sí, afectó a la apertura' },
  { valor: 'no', etiqueta: 'No, se abrió con normalidad' },
];

const COLUMNAS: TablaColumna[] = [
  { clave: 'fecha', titulo: 'Fecha', prioridad: 1, ancho: '100px' },
  { clave: 'descripcion', titulo: 'Qué pasó', prioridad: 1 },
  { clave: 'resolucion', titulo: 'Resolución', prioridad: 1 },
  { clave: 'apertura', titulo: 'Apertura', prioridad: 2 },
  { clave: 'notas', titulo: 'Historial', prioridad: 3 },
];

type Fila = { id: string; registro: Registro; previo: Registro | undefined };

export function Incidencias() {
  const marca = useMarca();
  const hoy = hoyMadrid();
  const [claveP, setClaveP] = useState('90d');
  const periodo = useMemo(() => periodoDeClave(claveP, hoy), [claveP, hoy]);
  const [regs, setRegs] = useState<Registro[] | null>(null);
  const [cargadoClave, setCargadoClave] = useState<string | null>(null);
  const [generado, setGenerado] = useState(() => new Date());
  const [fecha, setFecha] = useState(hoyMadrid());
  const [descripcion, setDescripcion] = useState('');
  const [hora, setHora] = useState('');
  const [afecto, setAfecto] = useState<'' | 'si' | 'no'>('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [resolviendo, setResolviendo] = useState<Registro | null>(null);
  const [corrigiendo, setCorrigiendo] = useState<Registro | null>(null);

  const cargar = useCallback(async () => {
    try {
      // Paginado con cursor por id: un año puede pasar del tope de 1000 filas.
      const filas = await leerTodas<Registro>(async (despuesDe) => {
        let q = supabase
          .from('incidencias_obrador')
          .select('id, fecha, descripcion, hora_resolucion, afecto_apertura, registrado_en, corrige_a, motivo_correccion')
          .gte('fecha', periodo.desde)
          .lte('fecha', periodo.hasta)
          .order('id', { ascending: true })
          .limit(PAGINA);
        if (despuesDe) q = q.gt('id', despuesDe);
        const lote = await consulta('las incidencias', q);
        return lote ?? [];
      });
      setRegs(filas);
      setCargadoClave(periodo.clave);
      setGenerado(new Date());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar las incidencias.');
      setRegs([]);
    }
  }, [periodo.clave, periodo.desde, periodo.hasta]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const vig = useMemo(() => (regs ? ordenar(vigentes(regs)) : []), [regs]);
  const previas = useMemo(() => (regs ? versionesPrevias(regs) : new Map<string, Registro>()), [regs]);
  const filas: Fila[] = useMemo(
    () => vig.map((r) => ({ id: r.id, registro: r, previo: previas.get(r.id) })),
    [vig, previas],
  );
  const res = useMemo(() => resumen(vig), [vig]);

  async function guardar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setAviso(null);
    const datos: DatosIncidencia = { descripcion, afecto, hora };
    const err = errorDeIncidencia(datos);
    if (err) {
      setError(err);
      return;
    }
    setGuardando(true);
    try {
      await registrarIncidencia({
        descripcion: descripcion.trim(),
        afectoApertura: afecto === 'si',
        fecha,
        horaResolucion: hora.trim() || null,
      });
      setDescripcion('');
      setHora('');
      setAfecto('');
      setAviso(
        hora.trim()
          ? `Incidencia del ${fechaDMY(fecha)} guardada, resuelta a las ${hora}.`
          : `Incidencia del ${fechaDMY(fecha)} guardada. Queda sin resolver hasta que le pongas la hora.`,
      );
      await cargar();
    } catch (er) {
      setError(er instanceof Error ? er.message : 'No se pudo guardar.');
    } finally {
      setGuardando(false);
    }
  }

  function celda(f: Fila, clave: string) {
    const r = f.registro;
    switch (clave) {
      case 'fecha':
        return fechaDMY(r.fecha);
      case 'descripcion':
        return <span style={{ whiteSpace: 'pre-wrap' }}>{r.descripcion}</span>;
      case 'resolucion':
        return r.hora_resolucion ? (
          <span>Resuelta a las {horaCorta(r.hora_resolucion)}</span>
        ) : (
          <Badge color={ESTADO.atencion}>sin resolver</Badge>
        );
      case 'apertura':
        return r.afecto_apertura ? (
          <Badge color={ESTADO.atencion}>afectó a la apertura</Badge>
        ) : (
          <span style={mutedTextStyle}>no afectó</span>
        );
      case 'notas':
        return (
          <span style={mutedTextStyle}>
            {f.previo
              ? `${r.motivo_correccion ?? 'corregida'}${f.previo.hora_resolucion === r.hora_resolucion && f.previo.descripcion === r.descripcion ? '' : ' (versión anterior guardada)'}`
              : '—'}
          </span>
        );
      default:
        return null;
    }
  }

  if (regs === null) return <Cargando texto="Cargando las incidencias…" />;

  return (
    <section>
      <div className="no-imprimir">
        <Cabecera
          titulo={seccion('incidencias').titulo}
          subtitulo="Averías, cortes y todo lo que altera el día: qué pasó, cuándo se resolvió y si afectó a la apertura."
        />
        <p style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
          Apunta aquí cualquier incidencia del obrador. Si todavía no está resuelta,{' '}
          <strong>deja la hora en blanco</strong> y ciérrala después con «Marcar resuelta». Nada
          se borra: si te equivocas, «Corregir» guarda la versión buena y deja la anterior con tu
          motivo.
        </p>

        {aviso && (
          <p style={{ ...cardStyle, color: ESTADO.exito, borderColor: `${ESTADO.exito}55`, padding: '0.7rem 1rem' }}>
            {aviso}
          </p>
        )}
        {error && <ErrorMsg>{error}</ErrorMsg>}

        <Card style={{ margin: '1rem 0' }}>
          <form onSubmit={(e) => void guardar(e)} className="controles-fila-rapida">
            <Field label="Día">
              <FechaInput value={fecha} onChange={(iso) => setFecha(iso ?? hoyMadrid())} max={hoyMadrid()} />
            </Field>
            <Field label="Qué pasó" ayuda="Por ejemplo: se fundió el fusible del cuadro general">
              <textarea
                value={descripcion}
                rows={3}
                maxLength={2000}
                onChange={(e) => setDescripcion(e.target.value)}
                style={{ ...inputStyle, resize: 'vertical', minHeight: '5rem' }}
              />
            </Field>
            <Field label="Hora de resolución" ayuda="Déjala en blanco si sigue sin resolver">
              <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} style={inputStyle} />
            </Field>
            <Field label="¿Afectó a la apertura?">
              <Select
                value={afecto}
                onChange={(v) => setAfecto(v as '' | 'si' | 'no')}
                opciones={OPCIONES_APERTURA}
                placeholder="Elige sí o no"
              />
            </Field>
            <Button type="submit" variant="primario" cargando={guardando} icono={<I.Check s={17} />}>
              {guardando ? 'Guardando…' : 'Guardar'}
            </Button>
          </form>
        </Card>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap', margin: '0 0 0.5rem' }}>
          <h3 style={{ ...h3Style, margin: 0 }}>Histórico</h3>
          <select
            aria-label="Periodo del histórico"
            value={claveP}
            onChange={(e) => setClaveP(e.target.value)}
            style={{ ...inputStyle, width: 'auto' }}
          >
            {periodosDisponibles(hoy).map((p) => (
              <option key={p.clave} value={p.clave}>{p.etiqueta}</option>
            ))}
          </select>
          <span style={{ marginLeft: 'auto' }} />
          <Button
            variant="secundario"
            icono={I.Imprimir({ s: 17 })}
            onClick={() => window.print()}
            disabled={cargadoClave !== claveP || filas.length === 0}
          >
            Imprimir o PDF
          </Button>
        </div>

        {cargadoClave !== claveP ? (
          <Cargando texto={`Cargando ${periodo.etiqueta.toLowerCase()}…`} />
        ) : filas.length === 0 ? (
          <p style={{ ...mutedTextStyle, fontSize: '0.95rem', padding: '0.5rem 0' }}>
            No hay incidencias en este periodo. Cuando pase algo, apúntalo arriba.
          </p>
        ) : (
          <>
            <p style={{ ...mutedTextStyle, margin: '0 0 0.5rem' }}>
              <strong style={{ color: BRAND.secundario }}>{res.total}</strong>{' '}
              {res.total === 1 ? 'incidencia' : 'incidencias'} · {res.afectaronApertura} afectaron a la apertura ·{' '}
              <span style={res.sinResolver > 0 ? { color: ESTADO.atencion, fontWeight: 600 } : undefined}>
                {res.sinResolver} sin resolver
              </span>
            </p>
            <Tabla
              columnas={COLUMNAS}
              filas={filas}
              clavePrimaria={(f) => f.id}
              renderCelda={celda}
              filaAcciones={(f) => (
                <span style={{ display: 'inline-flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                  {!f.registro.hora_resolucion && (
                    <Button variant="secundario" size="s" onClick={() => setResolviendo(f.registro)}>
                      Marcar resuelta
                    </Button>
                  )}
                  <Button variant="texto" size="s" onClick={() => setCorrigiendo(f.registro)}>
                    Corregir
                  </Button>
                </span>
              )}
            />
          </>
        )}
      </div>

      {cargadoClave === claveP && filas.length > 0 && (
        <div className="solo-imprimir">
          <InformeIncidencias
            obrador={marca.nombre || 'Registro de incidencias'}
            periodo={periodo}
            filas={filas}
            generado={generado}
          />
        </div>
      )}

      {resolviendo && (
        <ModalResolver
          registro={resolviendo}
          onCerrar={() => setResolviendo(null)}
          onHecho={async (texto) => {
            setResolviendo(null);
            setAviso(texto);
            await cargar();
          }}
        />
      )}
      {corrigiendo && (
        <ModalCorregir
          registro={corrigiendo}
          onCerrar={() => setCorrigiendo(null)}
          onHecho={async (texto) => {
            setCorrigiendo(null);
            setAviso(texto);
            await cargar();
          }}
        />
      )}
    </section>
  );
}

// Lo que sale por la impresora: una fila por incidencia, de antigua a reciente.
// Sale del registro VIVO (como el de temperaturas), no de un informe fijado:
// por eso lleva el rótulo y la fecha de generación.
function InformeIncidencias({
  obrador,
  periodo,
  filas,
  generado,
}: {
  obrador: string;
  periodo: { etiqueta: string; desde: string; hasta: string };
  filas: Fila[];
  generado: Date;
}) {
  const celda: React.CSSProperties = { border: '1px solid #999', padding: '2px 5px', fontSize: '0.8rem', verticalAlign: 'top' };
  const orden = [...filas].reverse();
  return (
    <div>
      <h2 style={{ margin: '0 0 0.2rem' }}>{obrador} · Registro de incidencias del obrador</h2>
      <p style={{ margin: '0 0 0.8rem', fontSize: '0.85rem' }}>
        Periodo: {fechaDMY(periodo.desde)} a {fechaDMY(periodo.hasta)} ({periodo.etiqueta}). Generado el{' '}
        {fechaHoraDMY(generado)}. Una corrección conserva la versión anterior y su motivo.
      </p>
      <p style={{ margin: '0 0 0.8rem', fontSize: '0.85rem', fontWeight: 600 }}>{ROTULO_NO_OFICIAL}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={celda}>Fecha</th>
            <th style={celda}>Qué pasó</th>
            <th style={celda}>Hora de resolución</th>
            <th style={celda}>¿Afectó a la apertura?</th>
            <th style={celda}>Historial</th>
          </tr>
        </thead>
        <tbody>
          {orden.map((f) => (
            <tr key={f.id} style={{ breakInside: 'avoid' }}>
              <td style={celda}>{fechaDMY(f.registro.fecha)}</td>
              <td style={{ ...celda, whiteSpace: 'pre-wrap' }}>{f.registro.descripcion}</td>
              <td style={celda}>{f.registro.hora_resolucion ? horaCorta(f.registro.hora_resolucion) : 'sin resolver'}</td>
              <td style={celda}>{f.registro.afecto_apertura ? 'Sí' : 'No'}</td>
              <td style={celda}>
                {f.previo
                  ? `${f.registro.motivo_correccion ?? 'corregida'} (antes: ${f.previo.hora_resolucion ? horaCorta(f.previo.hora_resolucion) : 'sin resolver'}, ${f.previo.afecto_apertura ? 'afectó' : 'no afectó'})`
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ModalResolver({
  registro,
  onCerrar,
  onHecho,
}: {
  registro: Registro;
  onCerrar: () => void;
  onHecho: (aviso: string) => Promise<void>;
}) {
  const [hora, setHora] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{2}:\d{2}$/.test(hora.trim())) {
      setError('Escribe la hora a la que se resolvió, por ejemplo 18:00.');
      return;
    }
    setGuardando(true);
    try {
      await resolverIncidencia(registro.id, hora.trim());
      await onHecho(`Incidencia del ${fechaDMY(registro.fecha)} marcada como resuelta a las ${hora.trim()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
      setGuardando(false);
    }
  }

  return (
    <Hoja abierta onCerrar={onCerrar} titulo={`Marcar resuelta · ${fechaDMY(registro.fecha)}`}>
      <p style={{ ...mutedTextStyle, whiteSpace: 'pre-wrap' }}>{registro.descripcion}</p>
      {error && <ErrorMsg>{error}</ErrorMsg>}
      <form onSubmit={(e) => void enviar(e)} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
        <Field label="Hora de resolución">
          <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} style={inputStyle} autoFocus />
        </Field>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <Button type="submit" variant="primario" cargando={guardando}>
            {guardando ? 'Guardando…' : 'Guardar'}
          </Button>
          <Button type="button" variant="secundario" onClick={onCerrar} disabled={guardando}>
            Cancelar
          </Button>
        </div>
      </form>
    </Hoja>
  );
}

// Corregir NO pisa nada: escribe una versión nueva enlazada a la anterior, con
// motivo obligatorio (es lo que lee el inspector para entender los dos textos).
function ModalCorregir({
  registro,
  onCerrar,
  onHecho,
}: {
  registro: Registro;
  onCerrar: () => void;
  onHecho: (aviso: string) => Promise<void>;
}) {
  const [descripcion, setDescripcion] = useState(registro.descripcion);
  const [hora, setHora] = useState(horaCorta(registro.hora_resolucion) ?? '');
  const [afecto, setAfecto] = useState<'' | 'si' | 'no'>(registro.afecto_apertura ? 'si' : 'no');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const err = errorDeIncidencia({ descripcion, afecto, hora });
    if (err) {
      setError(err);
      return;
    }
    if (motivo.trim() === '') {
      setError('Di por qué se corrige: queda escrito en el registro.');
      return;
    }
    setGuardando(true);
    try {
      await corregirIncidencia(
        registro.id,
        { descripcion: descripcion.trim(), horaResolucion: hora.trim() || null, afectoApertura: afecto === 'si' },
        motivo.trim(),
      );
      await onHecho(`Incidencia del ${fechaDMY(registro.fecha)} corregida.`);
    } catch (er) {
      setError(er instanceof Error ? er.message : 'No se pudo corregir.');
      setGuardando(false);
    }
  }

  return (
    <Hoja abierta onCerrar={onCerrar} titulo={`Corregir incidencia · ${fechaDMY(registro.fecha)}`}>
      <p style={mutedTextStyle}>
        La versión de antes no se borra: se guarda la nueva al lado, con tu motivo.
      </p>
      {error && <ErrorMsg>{error}</ErrorMsg>}
      <form onSubmit={(e) => void enviar(e)} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
        <Field label="Qué pasó">
          <textarea
            value={descripcion}
            rows={3}
            maxLength={2000}
            onChange={(e) => setDescripcion(e.target.value)}
            style={{ ...inputStyle, resize: 'vertical', minHeight: '5rem' }}
          />
        </Field>
        <Field label="Hora de resolución" ayuda="En blanco = sin resolver">
          <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} style={inputStyle} />
        </Field>
        <Field label="¿Afectó a la apertura?">
          <Select value={afecto} onChange={(v) => setAfecto(v as '' | 'si' | 'no')} opciones={OPCIONES_APERTURA} />
        </Field>
        <Field label="¿Por qué se corrige?">
          <input
            type="text"
            value={motivo}
            placeholder="Por ejemplo: la hora real fue las 18:20"
            onChange={(e) => setMotivo(e.target.value)}
            style={inputStyle}
          />
        </Field>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <Button type="submit" variant="primario" cargando={guardando}>
            {guardando ? 'Guardando…' : 'Guardar la corrección'}
          </Button>
          <Button type="button" variant="secundario" onClick={onCerrar} disabled={guardando}>
            Cancelar
          </Button>
        </div>
      </form>
    </Hoja>
  );
}
