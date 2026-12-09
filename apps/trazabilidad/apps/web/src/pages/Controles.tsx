// Controles diarios del plan APPCC — temperaturas + cloro del agua.
//
// Petición de Elena (VYNIA-GESTION-PEDIDOS-W): «una pestaña en la que pueda
// incluir por día las temperaturas de la nevera y el arcón y también pueda
// incluir el cloro del agua. Algo sencillo». Esta pantalla es literalmente eso:
// una fecha, cuatro casillas y un botón.
//
// Dos cosas que parecen detalles y no lo son:
//   · Lo que no se midió se deja EN BLANCO y no se guarda. La app no rellena
//     huecos (restricción #4). Un hueco es un hueco, y el inspector lo verá.
//   · Un valor fuera de lo normal se guarda igual, con un aviso al lado. La
//     app anota lo que marca el termómetro, no lo que debería marcar: un arcón
//     a -8° es justo el registro que importa.
// Y una vez guardado no se pisa: se corrige, con motivo, y quedan las dos
// versiones (restricción #2, append-only en BD).
//
// Fase 4 (rediseño v2): el histórico de 90 días era una tarjeta por día
// repetida en columna única (muy largo). Se aplana a filas (una por control
// medido) agrupadas por semana y se pintan con <Tabla> — ver el informe de
// esta fase para por qué Tabla y no ListaAgrupada. Cero cambios de lógica de
// datos: mismo `cargar()`, mismo `vigentes()`/`porDia()`, misma RPC.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { consulta, supabase } from '../lib/supabase';
import type { Database } from '../lib/database.types';
import { corregirAppcc, registrarAppcc, type ControlAppcc, type ExamenOrganoleptico } from '../lib/rpcs';
import { BRAND, ESTADO } from '../constants/brand';
import { seccion } from '../constants/secciones';
import { fechaDMY, fechaHoraDMY, fechaLargaDMY } from '../lib/fecha';
import { useMarca } from '../auth/MarcaProvider';
import { EXAMENES, errorDeToma, horaCorta, textoToma } from './controles/cloro';
import { PAGINA, ROTULO_NO_OFICIAL, fechasDelPeriodo, hoyMadrid, leerTodas, periodoDeClave, periodosDisponibles } from './controles/periodo';
import { cardStyle, h3Style, inputStyle, mutedTextStyle } from '../styles/shared';
import { Badge, Cargando, Card, ErrorMsg } from '../components/ui';
import { Button, Cabecera, Field, FechaInput, Hoja, Select, Tabla } from '../components/ui/index';
import type { TablaColumna } from '../components/ui/index';
import { I } from '../components/Icons';

type Registro = Pick<
  Database['public']['Tables']['registros_appcc']['Row'],
  'id' | 'fecha' | 'tipo' | 'valor' | 'observaciones' | 'registrado_en' | 'corrige_a' | 'motivo_correccion' | 'hora_toma' | 'examen_organoleptico'
>;

// Los cuatro controles del plan APPCC de Vynia. Elena pidió tres; la vitrina
// está en el plan (spec §«Registros APPCC actuales») y es opcional como el
// resto: si un día no se mide, se deja en blanco.
const CONTROLES: {
  tipo: ControlAppcc;
  nombre: string;
  unidad: string;
  ayuda: string;
  normal: [number, number]; // rango habitual: solo para AVISAR, nunca para bloquear
}[] = [
  { tipo: 'temperatura_nevera', nombre: 'Nevera', unidad: '°C', ayuda: '°C', normal: [0, 8] },
  { tipo: 'temperatura_arcon', nombre: 'Arcón congelador', unidad: '°C', ayuda: '°C', normal: [-30, -18] },
  { tipo: 'temperatura_vitrina', nombre: 'Vitrina', unidad: '°C', ayuda: '°C', normal: [0, 8] },
  { tipo: 'cloro_agua', nombre: 'Cloro del agua', unidad: 'ppm', ayuda: 'ppm', normal: [0.2, 1] },
];

const NOMBRE: Record<ControlAppcc, string> = {
  temperatura_nevera: 'Nevera',
  temperatura_arcon: 'Arcón congelador',
  temperatura_vitrina: 'Vitrina',
  cloro_agua: 'Cloro del agua',
};

const UNIDAD: Record<ControlAppcc, string> = {
  temperatura_nevera: '°C',
  temperatura_arcon: '°C',
  temperatura_vitrina: '°C',
  cloro_agua: 'ppm',
};

function fechaLarga(d: string): string {
  return fechaLargaDMY(d);
}

function fueraDeRango(tipo: ControlAppcc, valor: number): boolean {
  const c = CONTROLES.find((x) => x.tipo === tipo);
  return c ? valor < c.normal[0] || valor > c.normal[1] : false;
}

// Un apunte está VIGENTE si ninguna corrección apunta a él. La cadena vive en
// la propia tabla (`corrige_a`): en la BD no se pisa nada, así que la pantalla
// tiene que saber cuál es la última versión.
function vigentes(regs: Registro[]): Registro[] {
  const corregidos = new Set(regs.map((r) => r.corrige_a).filter((x): x is string => !!x));
  return regs.filter((r) => !corregidos.has(r.id));
}

type Dia = { fecha: string; controles: Map<ControlAppcc, Registro>; versiones: Map<string, Registro> };

function porDia(regs: Registro[]): Dia[] {
  const anteriores = new Map(regs.map((r) => [r.id, r]));
  const dias = new Map<string, Dia>();
  for (const r of vigentes(regs)) {
    let d = dias.get(r.fecha);
    if (!d) {
      d = { fecha: r.fecha, controles: new Map(), versiones: new Map() };
      dias.set(r.fecha, d);
    }
    d.controles.set(r.tipo, r);
    if (r.corrige_a) {
      const previo = anteriores.get(r.corrige_a);
      if (previo) d.versiones.set(r.id, previo);
    }
  }
  return [...dias.values()].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
}

// ---- Fase 4: aplanado a filas de <Tabla> + agrupación por semana ----
// Presentación encima de porDia()/vigentes(): ninguna fuente nueva, ningún
// filtro nuevo — solo reorganiza lo que ya devolvían para pintarlo como
// columnas (fecha/equipo/valor/estado) en vez de una tarjeta por día.

type FilaControl = {
  id: string;
  fecha: string;
  equipo: string;
  unidad: string;
  raro: boolean;
  registro: Registro;
  previo: Registro | undefined;
};

type Semana = { clave: number; etiqueta: string; filas: FilaControl[]; sinMedir: number };

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

// Días enteros desde época, calculados sobre los COMPONENTES de la fecha (no
// pasando por horario local): mismo motivo que fechaDMY en lib/fecha.ts, para
// que agrupar por semana no dependa del huso del navegador.
function diasDesdeEpoca(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86400000);
}
function partesDesdeEpoca(dias: number): { d: number; m: number } {
  const dt = new Date(dias * 86400000);
  return { d: dt.getUTCDate(), m: dt.getUTCMonth() };
}
// Lunes (ISO) de la semana que contiene `iso`.
function lunesDeSemana(iso: string): number {
  const dias = diasDesdeEpoca(iso);
  const diaSemana = new Date(dias * 86400000).getUTCDay(); // 0 = domingo
  const desdeLunes = diaSemana === 0 ? 6 : diaSemana - 1;
  return dias - desdeLunes;
}
function etiquetaSemana(lunesDias: number): string {
  const inicio = partesDesdeEpoca(lunesDias);
  const fin = partesDesdeEpoca(lunesDias + 6);
  return inicio.m === fin.m
    ? `Semana del ${inicio.d} al ${fin.d} de ${MESES[inicio.m]}`
    : `Semana del ${inicio.d} de ${MESES[inicio.m]} al ${fin.d} de ${MESES[fin.m]}`;
}

function agruparPorSemana(dias: Dia[]): Semana[] {
  const porSemana = new Map<number, Semana>();
  for (const d of dias) {
    const clave = lunesDeSemana(d.fecha);
    let s = porSemana.get(clave);
    if (!s) {
      s = { clave, etiqueta: etiquetaSemana(clave), filas: [], sinMedir: 0 };
      porSemana.set(clave, s);
    }
    s.sinMedir += CONTROLES.length - d.controles.size;
    for (const c of CONTROLES) {
      const r = d.controles.get(c.tipo);
      if (!r) continue; // sin medir: no genera fila, no se inventa
      s.filas.push({
        id: r.id,
        fecha: d.fecha,
        equipo: c.nombre,
        unidad: c.unidad,
        raro: fueraDeRango(c.tipo, Number(r.valor)),
        registro: r,
        previo: d.versiones.get(r.id),
      });
    }
  }
  return [...porSemana.values()].sort((a, b) => b.clave - a.clave); // más reciente primero
}

const COLUMNAS_CONTROL: TablaColumna[] = [
  { clave: 'fecha', titulo: 'Fecha', prioridad: 1, ancho: '100px' },
  { clave: 'equipo', titulo: 'Equipo', prioridad: 1 },
  { clave: 'valor', titulo: 'Valor', prioridad: 1, alinear: 'der' },
  { clave: 'estado', titulo: 'Estado', prioridad: 2 },
  { clave: 'observaciones', titulo: 'Observaciones', prioridad: 3 },
];

function celdaObservaciones(f: FilaControl): string {
  const partes: string[] = [];
  if (f.previo) partes.push(`corregido (antes: ${f.previo.valor} ${f.unidad}${f.registro.motivo_correccion ? ` · ${f.registro.motivo_correccion}` : ''})`);
  const toma = textoToma(f.registro.hora_toma, f.registro.examen_organoleptico);
  if (toma) partes.push(toma);
  if (f.registro.observaciones) partes.push(f.registro.observaciones);
  return partes.length ? partes.join(' — ') : '—';
}

function celdaControl(f: FilaControl, clave: string) {
  switch (clave) {
    case 'fecha':
      return fechaDMY(f.fecha);
    case 'equipo':
      return f.equipo;
    case 'valor':
      // data-fila-aviso: marca leída por la regla `.tabla tr:has(...)` de
      // global.css para teñir la FILA entera con --aviso-bg — Tabla no
      // expone un hook de estilo por fila (ver informe de esta fase: no es
      // un bug de components/ui/Tabla.tsx, es una capacidad que no tenía).
      return (
        <span data-fila-aviso={f.raro ? 'true' : undefined} style={f.raro ? { color: ESTADO.atencion, fontWeight: 700 } : undefined}>
          {f.registro.valor} {f.unidad}
        </span>
      );
    case 'estado':
      if (f.raro) return <Badge color={ESTADO.atencion}>fuera de rango</Badge>;
      if (f.previo) return <Badge color={ESTADO.info}>corregido</Badge>;
      return <span style={mutedTextStyle}>normal</span>;
    case 'observaciones':
      return <span style={mutedTextStyle}>{celdaObservaciones(f)}</span>;
    default:
      return null;
  }
}

export function Controles() {
  const marca = useMarca();
  const hoy = hoyMadrid();
  const [claveP, setClaveP] = useState('90d');
  const periodo = useMemo(() => periodoDeClave(claveP, hoy), [claveP, hoy]);
  const [regs, setRegs] = useState<Registro[] | null>(null);
  const [cargadoClave, setCargadoClave] = useState<string | null>(null);
  const [generado, setGenerado] = useState(() => new Date());
  const [fecha, setFecha] = useState(hoyMadrid());
  const [valores, setValores] = useState<Partial<Record<ControlAppcc, string>>>({});
  const [observaciones, setObservaciones] = useState('');
  // 046 — datos de la toma del agua (solo van con el cloro).
  const [horaToma, setHoraToma] = useState('');
  const [examen, setExamen] = useState<'' | ExamenOrganoleptico>('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [corrigiendo, setCorrigiendo] = useState<Registro | null>(null);

  const cargar = useCallback(async () => {
    try {
      // Por defecto 90 días (lo que cabe cómodo en un móvil); Elena puede
      // pedir los últimos 12 meses o un año natural completo. Paginado: un
      // año pasa del tope de 1000 filas de la API.
      const filas = await leerTodas<Registro>(async (despuesDe) => {
        let q = supabase
          .from('registros_appcc')
          .select('id, fecha, tipo, valor, observaciones, registrado_en, corrige_a, motivo_correccion, hora_toma, examen_organoleptico')
          .gte('fecha', periodo.desde)
          .lte('fecha', periodo.hasta)
          .order('id', { ascending: true })
          .limit(PAGINA);
        if (despuesDe) q = q.gt('id', despuesDe);
        const lote = await consulta('los controles diarios', q);
        return lote ?? [];
      });
      setRegs(filas);
      setCargadoClave(periodo.clave);
      setGenerado(new Date());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar los controles.');
      setRegs([]);
    }
  }, [periodo.clave, periodo.desde, periodo.hasta]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // porDia/agruparPorSemana recorren todo el periodo elegido: sin memo se
  // repetían en cada render (p. ej. al teclear en el formulario de arriba,
  // que vive en el mismo componente) para producir siempre el mismo
  // resultado mientras `regs` no cambie.
  const dias = useMemo(() => (regs ? porDia(regs) : []), [regs]);
  const delDia = dias.find((d) => d.fecha === fecha);
  const semanas = useMemo(() => agruparPorSemana(dias), [dias]);

  async function guardar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setAviso(null);

    const numeros: Partial<Record<ControlAppcc, number>> = {};
    for (const c of CONTROLES) {
      const bruto = (valores[c.tipo] ?? '').trim().replace(',', '.');
      if (bruto === '') continue; // en blanco = no se midió. No se inventa.
      const n = Number(bruto);
      if (!Number.isFinite(n)) {
        setError(`«${bruto}» no es un número (${c.nombre}). Escribe solo cifras, por ejemplo 4,5.`);
        return;
      }
      numeros[c.tipo] = n;
    }
    if (Object.keys(numeros).length === 0) {
      setError('Escribe al menos una medición antes de guardar.');
      return;
    }
    const errToma = errorDeToma({
      hayCloro: numeros.cloro_agua !== undefined,
      hora: horaToma,
      examen,
      observaciones,
    });
    if (errToma) {
      setError(errToma);
      return;
    }

    setGuardando(true);
    try {
      const r = await registrarAppcc(numeros, fecha, observaciones, {
        horaToma: horaToma.trim() || null,
        examen: examen || null,
      });
      setValores({});
      setObservaciones('');
      setHoraToma('');
      setExamen('');
      setAviso(
        `Guardado: ${r.registros.length} ${r.registros.length === 1 ? 'control' : 'controles'} del ${fechaLarga(fecha)}.`,
      );
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setGuardando(false);
    }
  }

  if (regs === null) return <Cargando texto="Cargando los controles…" />;

  return (
    <section>
      <div className="no-imprimir">
      <Cabecera
        titulo={seccion('controles').titulo}
        subtitulo="Temperaturas y cloro del agua: lo que no midas, déjalo en blanco."
      />
      <p style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
        Apunta cada día lo que marcan los termómetros y el cloro del agua. <strong>Lo que no
        midas, déjalo en blanco</strong>: la app no se inventa un número, y así se ve qué días
        faltan. Si un valor sale raro se guarda igual —es justo el que hay que registrar— y te lo
        marca en naranja.{' '}
        <Link to="/ayuda#controles" style={{ color: BRAND.primario, fontWeight: 600 }}>
          Cómo funciona esto
        </Link>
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

          {CONTROLES.map((c) => {
            const ya = delDia?.controles.get(c.tipo);
            const escrito = (valores[c.tipo] ?? '').trim().replace(',', '.');
            const n = escrito === '' ? null : Number(escrito);
            const raro = n !== null && Number.isFinite(n) && fueraDeRango(c.tipo, n);
            // exactOptionalPropertyTypes: `ayuda` de Field es `string`, no
            // `string | undefined` — se omite el prop entero (spread
            // condicional) en vez de pasarle `undefined` explícito.
            const ayudaTexto = raro
              ? `Fuera de lo normal (${c.normal[0]} a ${c.normal[1]} ${c.unidad}). Se guarda igual.`
              : ya
                ? `Ya anotado: ${ya.valor} ${c.unidad}`
                : undefined;
            return (
              <Field
                key={c.tipo}
                label={`${c.nombre} (${c.unidad})`}
                dudoso={raro}
                {...(ayudaTexto !== undefined ? { ayuda: ayudaTexto } : {})}
              >
                <input
                  type="text"
                  inputMode="decimal"
                  // Ya anotado: no se teclea encima. Se corrige abajo, con motivo.
                  disabled={!!ya}
                  placeholder={c.ayuda}
                  value={valores[c.tipo] ?? ''}
                  onChange={(e) => setValores((v) => ({ ...v, [c.tipo]: e.target.value }))}
                  style={{ ...inputStyle, ...(ya ? { background: 'var(--neutro-bg)' } : {}) }}
                />
              </Field>
            );
          })}

          {/* 046 — toma del agua: solo tienen sentido con el cloro. Si el cloro de
              este día ya está anotado, se completa corrigiéndolo (abajo). */}
          <Field
            label="Hora de la toma del agua"
            ayuda={delDia?.controles.get('cloro_agua') ? 'El cloro de este día ya está anotado: para añadir la hora, corrígelo abajo.' : 'Opcional · con el cloro'}
          >
            <input
              type="time"
              disabled={!!delDia?.controles.get('cloro_agua')}
              value={horaToma}
              onChange={(e) => setHoraToma(e.target.value)}
              style={inputStyle}
            />
          </Field>

          <Field
            label="Examen organoléptico del agua"
            ayuda={delDia?.controles.get('cloro_agua') ? 'Ya anotado el cloro: corrígelo abajo para añadirlo.' : 'Opcional · aspecto, olor y sabor'}
            {...(examen === 'no_conforme' ? { aviso: 'No conforme: cuenta qué pasa en Observaciones.' } : {})}
          >
            <Select
              value={examen}
              onChange={(v) => setExamen(v as '' | ExamenOrganoleptico)}
              disabled={!!delDia?.controles.get('cloro_agua')}
              opciones={[{ valor: '', etiqueta: 'Sin anotar' }, ...EXAMENES.map((x) => ({ valor: x.valor, etiqueta: x.etiqueta }))]}
            />
          </Field>

          <Field label="Observaciones" ayuda="Opcional">
            <input
              type="text"
              value={observaciones}
              placeholder="Opcional"
              onChange={(e) => setObservaciones(e.target.value)}
              style={inputStyle}
            />
          </Field>

          <Button type="submit" variant="primario" cargando={guardando} icono={<I.Check s={17} />}>
            {guardando ? 'Guardando…' : 'Guardar'}
          </Button>
        </form>
      </Card>

      <div className="no-imprimir" style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap', margin: '0 0 0.5rem' }}>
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
          disabled={cargadoClave !== claveP || dias.length === 0}
        >
          Imprimir o PDF
        </Button>
      </div>
      {cargadoClave !== claveP ? (
        <Cargando texto={`Cargando ${periodo.etiqueta.toLowerCase()}…`} />
      ) : semanas.length === 0 ? (
        <p style={{ ...mutedTextStyle, fontSize: '0.95rem', padding: '0.5rem 0' }}>
          Todavía no has anotado ningún control. Escribe arriba lo de hoy y aparecerá aquí.
        </p>
      ) : (
        semanas.map((s) => (
          <div key={s.clave} style={{ margin: '0 0 1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.6rem', flexWrap: 'wrap', margin: '0 0 0.5rem' }}>
              <strong style={{ fontSize: '0.95rem', color: BRAND.secundario, textTransform: 'capitalize' }}>{s.etiqueta}</strong>
              {s.sinMedir > 0 && (
                <span style={{ ...mutedTextStyle, color: ESTADO.atencion }}>
                  {s.sinMedir} {s.sinMedir === 1 ? 'control sin medir' : 'controles sin medir'}
                </span>
              )}
            </div>
            <Tabla
              columnas={COLUMNAS_CONTROL}
              filas={s.filas}
              clavePrimaria={(f) => f.id}
              renderCelda={celdaControl}
              filaAcciones={(f) => (
                <Button variant="texto" size="s" onClick={() => setCorrigiendo(f.registro)}>
                  Corregir
                </Button>
              )}
            />
          </div>
        ))
      )}

      </div>

      {cargadoClave === claveP && dias.length > 0 && (
        <div className="solo-imprimir">
          <InformeControles
            obrador={marca.nombre || 'Registro de controles'}
            periodo={periodo}
            dias={dias}
            generado={generado}
          />
        </div>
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

// Lo que sale por la impresora (VYNIA-GESTION-PEDIDOS-21): una fila por día, de
// más antiguo a más reciente, con las cuatro mediciones en columnas. Un hueco
// se imprime como «—», no como un cero ni un valor inventado. Una corrección
// imprime el valor vigente y deja el anterior con su motivo al lado.
//
// OJO: esto sale del registro VIVO a la hora indicada, no de un informe fijado
// (`informes_generados`). Por eso la cabecera dice cuándo se generó y qué
// periodo cubre; si hace falta un documento inmutable habrá que fijarlo.
function InformeControles({
  obrador,
  periodo,
  dias,
  generado,
}: {
  obrador: string;
  periodo: { etiqueta: string; desde: string; hasta: string };
  dias: Dia[];
  generado: Date;
}) {
  // Todos los días del periodo, con o sin registros: un día sin medir sale como
  // fila de «—», no desaparece (la cabecera promete que los huecos se ven).
  const porFecha = new Map(dias.map((d) => [d.fecha, d]));
  const orden: Dia[] = fechasDelPeriodo(periodo.desde, periodo.hasta).map(
    (f) => porFecha.get(f) ?? { fecha: f, controles: new Map(), versiones: new Map() },
  );
  const celda: React.CSSProperties = { border: '1px solid #999', padding: '2px 5px', fontSize: '0.8rem' };
  return (
    <div>
      <h2 style={{ margin: '0 0 0.2rem' }}>{obrador} · Registro de temperaturas y cloro del agua</h2>
      <p style={{ margin: '0 0 0.8rem', fontSize: '0.85rem' }}>
        Periodo: {fechaDMY(periodo.desde)} a {fechaDMY(periodo.hasta)} ({periodo.etiqueta}). Generado el{' '}
        {fechaHoraDMY(generado)}. Los huecos («—») son controles que no se midieron. Los valores fuera del
        rango habitual van marcados con «*»; una corrección conserva el valor anterior y su motivo.
      </p>
      <p style={{ margin: '0 0 0.8rem', fontSize: '0.85rem', fontWeight: 600 }}>{ROTULO_NO_OFICIAL}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={celda}>Fecha</th>
            {CONTROLES.map((c) => (
              <th key={c.tipo} style={celda}>{c.nombre} ({c.unidad})</th>
            ))}
            <th style={celda}>Observaciones</th>
          </tr>
        </thead>
        <tbody>
          {orden.map((d) => {
            const notas: string[] = [];
            for (const c of CONTROLES) {
              const r = d.controles.get(c.tipo);
              if (!r) continue;
              const previo = d.versiones.get(r.id);
              if (previo) notas.push(`${c.nombre} corregido (antes: ${previo.valor} ${c.unidad}${r.motivo_correccion ? ` · ${r.motivo_correccion}` : ''})`);
              const toma = textoToma(r.hora_toma, r.examen_organoleptico);
              if (toma) notas.push(`${c.nombre}: ${toma}`);
              if (r.observaciones) notas.push(`${c.nombre}: ${r.observaciones}`);
            }
            return (
              <tr key={d.fecha} style={{ breakInside: 'avoid' }}>
                <td style={celda}>{fechaDMY(d.fecha)}</td>
                {CONTROLES.map((c) => {
                  const r = d.controles.get(c.tipo);
                  return (
                    <td key={c.tipo} style={{ ...celda, textAlign: 'right' }}>
                      {r ? `${r.valor}${fueraDeRango(c.tipo, Number(r.valor)) ? ' *' : ''}` : '—'}
                    </td>
                  );
                })}
                <td style={celda}>{notas.join(' — ') || '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// La corrección no pisa el apunte: escribe otro enlazado, con motivo. Por eso
// el motivo es obligatorio aquí y no un «opcional» que nadie rellena: es lo que
// el inspector lee para entender por qué hay dos valores del mismo día.
//
// Fase 4: el overlay a mano (position:fixed + fondo mezclado) pasa a <Hoja/>
// — mismo motivo que Cierres/Recepciones/Recetas ya adoptaron en fases
// anteriores (ver components/ui/Hoja.tsx): atrapa el foco, cierra con Escape
// y con clic fuera, sin reescribir esa mecánica aquí. La lógica de guardado
// (corregirAppcc) no cambia una coma.
function ModalCorregir({
  registro,
  onCerrar,
  onHecho,
}: {
  registro: Registro;
  onCerrar: () => void;
  onHecho: (aviso: string) => Promise<void>;
}) {
  const [valor, setValor] = useState('');
  const [motivo, setMotivo] = useState('');
  const esCloro = registro.tipo === 'cloro_agua';
  const [hora, setHora] = useState(horaCorta(registro.hora_toma) ?? '');
  const [examen, setExamen] = useState<'' | ExamenOrganoleptico>(registro.examen_organoleptico ?? '');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const unidad = UNIDAD[registro.tipo];

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const n = Number(valor.trim().replace(',', '.'));
    if (valor.trim() === '' || !Number.isFinite(n)) {
      setError('Escribe el valor bueno, solo cifras (por ejemplo 4,5).');
      return;
    }
    if (motivo.trim() === '') {
      setError('Di por qué se corrige: queda escrito en el registro.');
      return;
    }
    if (esCloro) {
      const errToma = errorDeToma({
        hayCloro: true,
        hora,
        examen,
        observaciones: registro.observaciones ?? '',
      });
      if (errToma) {
        setError(errToma.replace('en Observaciones', 'en Observaciones (el apunte original no las tiene; avisa a Javi)'));
        return;
      }
    }
    setGuardando(true);
    try {
      await corregirAppcc(registro.id, n, motivo.trim(), esCloro ? { horaToma: hora.trim() || null, examen: examen || null } : undefined);
      await onHecho(
        `Corregido ${NOMBRE[registro.tipo]} del ${fechaLarga(registro.fecha)}: ${registro.valor} → ${n} ${unidad}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo corregir.');
      setGuardando(false);
    }
  }

  return (
    <Hoja abierta onCerrar={onCerrar} titulo={`Corregir ${NOMBRE[registro.tipo]} · ${fechaLarga(registro.fecha)}`}>
      <p style={mutedTextStyle}>
        Ahora pone <strong>{registro.valor} {unidad}</strong>. El apunte de antes no se borra: se
        guarda el nuevo al lado, con tu motivo, para que se vea qué pasó.
      </p>
      {error && <ErrorMsg>{error}</ErrorMsg>}
      <form onSubmit={(e) => void enviar(e)} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
        <Field label={`Valor bueno (${unidad})`}>
          <input
            type="text"
            inputMode="decimal"
            value={valor}
            onChange={(e) => setValor(e.target.value)}
            style={inputStyle}
            autoFocus
          />
        </Field>
        {esCloro && (
          <>
            <Field label="Hora de la toma del agua" ayuda="Opcional">
              <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} style={inputStyle} />
            </Field>
            <Field label="Examen organoléptico del agua" ayuda="Opcional · aspecto, olor y sabor">
              <Select
                value={examen}
                onChange={(v) => setExamen(v as '' | ExamenOrganoleptico)}
                opciones={[{ valor: '', etiqueta: 'Sin anotar' }, ...EXAMENES.map((x) => ({ valor: x.valor, etiqueta: x.etiqueta }))]}
              />
            </Field>
          </>
        )}
        <Field label="¿Por qué se corrige?">
          <input
            type="text"
            value={motivo}
            placeholder="Por ejemplo: me equivoqué al teclear"
            onChange={(e) => setMotivo(e.target.value)}
            style={inputStyle}
          />
        </Field>
        <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.2rem', flexWrap: 'wrap' }}>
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
