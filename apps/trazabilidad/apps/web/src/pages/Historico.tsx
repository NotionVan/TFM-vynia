// R0 — Histórico de Nutrigestión (solo lectura).
//
// Elena necesita responder a sanidad por lo que se hizo ANTES de esta app.
// Ese pasado vive en los exports del sistema anterior y NO se carga en las
// tablas de trazabilidad: son registros de otro sistema, y meterlos en tablas
// append-only los haría indistinguibles de los propios (decisión de Javi,
// 9-ago-2026). Aquí se sirven tal cual, etiquetados como lo que son, con
// búsqueda por fecha y descarga en CSV.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { consulta, supabase } from '../lib/supabase';
import { BRAND, ESTADO } from '../constants/brand';
import { fechaDMY } from '../lib/fecha';
import {
  btnPrimarioStyle,
  btnSecundarioStyle,
  cardStyle,
  inputStyle,
  labelStyle,
  mutedTextStyle,
} from '../styles/shared';
import { Cargando, ErrorMsg, TituloPantalla, Vacio } from '../components/ui';
import { I } from '../components/Icons';

type Produccion = {
  producto: string;
  lote: string | null;
  fecha: string | null;
  cantidad: number | null;
  unidad: string | null;
  restantes: number | null;
};
type Entrada = {
  producto: string;
  n_lote: string | null;
  proveedor: string | null;
  marca: string | null;
  cantidad: string | null;
  fecha: string | null;
  caducidad: string | null;
  apertura: string | null;
  fin: string | null;
  estado: string | null;
  factura: string | null;
};
type Registro = {
  fecha: string | null;
  equipo: string | null;
  realizado: string | null;
  tarea: string | null;
  respuesta: string | null;
};

type Historico = {
  origen: string;
  aviso: string;
  produccion: Produccion[];
  entradas: Entrada[];
  registros: Registro[];
};

type Seccion = 'produccion' | 'entradas' | 'registros';

const SECCIONES: { id: Seccion; nombre: string; ayuda: string }[] = [
  { id: 'produccion', nombre: 'Lo que se produjo', ayuda: 'Cada producto elaborado, con su lote y el día en que se hizo.' },
  { id: 'entradas', nombre: 'Lo que entró', ayuda: 'Materia prima recibida: proveedor, lote, caducidad y cuándo se abrió.' },
  { id: 'registros', nombre: 'Registros diarios', ayuda: 'Temperaturas y tareas de control del día a día.' },
];

// Columnas por sección: [cabecera, cómo sacar el valor de la fila].
const COLUMNAS: Record<Seccion, [string, (f: never) => string][]> = {
  produccion: [
    ['Fecha', (f: Produccion) => fechaEs(f.fecha)],
    ['Producto', (f: Produccion) => f.producto],
    ['Lote', (f: Produccion) => f.lote ?? '—'],
    ['Cantidad', (f: Produccion) => (f.cantidad == null ? '—' : `${f.cantidad} ${f.unidad ?? ''}`.trim())],
  ],
  entradas: [
    ['Entrada', (f: Entrada) => fechaEs(f.fecha)],
    ['Producto', (f: Entrada) => f.producto],
    ['Proveedor', (f: Entrada) => f.proveedor ?? '—'],
    ['Nº lote', (f: Entrada) => f.n_lote ?? '—'],
    ['Cantidad', (f: Entrada) => f.cantidad ?? '—'],
    ['Caducidad', (f: Entrada) => fechaEs(f.caducidad)],
    ['Apertura', (f: Entrada) => fechaEs(f.apertura)],
    ['Estado', (f: Entrada) => f.estado ?? '—'],
    ['Nº factura', (f: Entrada) => f.factura ?? '—'],
  ],
  registros: [
    ['Fecha', (f: Registro) => fechaEs(f.fecha)],
    ['Equipo', (f: Registro) => f.equipo ?? '—'],
    ['Tarea', (f: Registro) => f.tarea ?? '—'],
    ['Respuesta', (f: Registro) => f.respuesta ?? '—'],
    ['Quién', (f: Registro) => f.realizado ?? '—'],
  ],
} as Record<Seccion, [string, (f: never) => string][]>;

function fechaEs(iso: string | null): string {
  return fechaDMY(iso);
}

// Una fila entra si su texto contiene la búsqueda y su fecha cae en el rango.
function filtrar<T extends { fecha: string | null }>(filas: T[], texto: string, desde: string, hasta: string): T[] {
  const q = texto.trim().toLowerCase();
  return filas.filter((f) => {
    if (desde && (!f.fecha || f.fecha < desde)) return false;
    if (hasta && (!f.fecha || f.fecha > hasta)) return false;
    if (!q) return true;
    return Object.values(f).some((v) => v != null && String(v).toLowerCase().includes(q));
  });
}

function descargarCsv(nombre: string, cabeceras: string[], filas: string[][]) {
  const escapa = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const csv = [cabeceras, ...filas].map((f) => f.map(escapa).join(';')).join('\r\n');
  // BOM para que Excel en español abra bien los acentos.
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  a.click();
  URL.revokeObjectURL(url);
}

export function Historico() {
  const [datos, setDatos] = useState<Historico | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seccion, setSeccion] = useState<Seccion>('produccion');
  const [texto, setTexto] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');

  useEffect(() => {
    let cancelado = false;
    void (async () => {
      try {
        // 025: el export dejaba de viajar en el build de Vercel, donde estaba
        // sin sesión en /historico-nutrigestion.json. Ahora vive en el bucket
        // privado `historico` bajo {tenant_id}/ y se descarga con la sesión
        // de quien ha entrado (RLS por prefijo, igual que las fotos).
        const tenants = await consulta('tu obrador', supabase.from('tenants').select('id').limit(1));
        const tenantId = tenants?.[0]?.id;
        if (!tenantId) throw new Error('la sesión no resuelve ningún obrador');
        const fichero = await consulta(
          'el histórico de Nutrigestión',
          supabase.storage.from('historico').download(`${tenantId}/nutrigestion.json`),
        );
        if (!fichero) throw new Error('el histórico no está cargado');
        const d = JSON.parse(await fichero.text()) as Historico;
        if (!cancelado) setDatos(d);
      } catch {
        if (!cancelado)
          setError(
            'No se pudo cargar el histórico. Comprueba que has entrado con tu usuario y recarga; si sigue igual, avisa a Javi.',
          );
      }
    })();
    return () => {
      cancelado = true;
    };
  }, []);

  const filas = useMemo(() => {
    if (!datos) return [];
    return filtrar(datos[seccion] as { fecha: string | null }[], texto, desde, hasta);
  }, [datos, seccion, texto, desde, hasta]);

  if (error) return <ErrorMsg>{error}</ErrorMsg>;
  if (!datos) return <Cargando texto="Cargando histórico…" />;

  const meta = SECCIONES.find((s) => s.id === seccion)!;
  const columnas = COLUMNAS[seccion];
  const hayFiltro = Boolean(texto.trim() || desde || hasta);

  return (
    <>
      <TituloPantalla
        titulo="Histórico de Nutrigestión"
        sub="Todo lo registrado en el sistema anterior, hasta el 7 de julio de 2026."
      />

      <p className="glass-print" style={{ ...cardStyle, padding: '0.8rem 1.1rem', margin: '0 0 1rem' }}>
        Aquí está <strong>todo lo registrado en el sistema anterior</strong>, hasta el 7 de julio de
        2026: lo que se produjo, lo que entró de proveedor y los registros diarios. Se guarda tal cual
        se exportó de Nutrigestión, sin mezclarlo con los registros de esta app, para que quede claro
        ante una inspección qué viene de cada sitio. Puedes buscar por fecha y descargarlo en CSV.
      </p>

      <div className="no-imprimir" style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.9rem' }}>
        {SECCIONES.map((s) => {
          const activa = s.id === seccion;
          return (
            <button
              key={s.id}
              type="button"
              className={activa ? 'btn-shine' : 'btn-sec'}
              onClick={() => setSeccion(s.id)}
              style={{
                ...(activa ? btnPrimarioStyle : btnSecundarioStyle),
                padding: '0.45rem 0.9rem',
                fontSize: '0.88rem',
              }}
            >
              {s.nombre} ({datos[s.id].length})
            </button>
          );
        })}
      </div>

      <p style={{ ...mutedTextStyle, margin: '0 0 0.8rem' }}>{meta.ayuda}</p>

      <div
        className="no-imprimir"
        style={{ display: 'flex', gap: '0.75rem 1rem', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '1rem' }}
      >
        <label style={{ ...labelStyle, flex: '1 1 14rem', minWidth: '10rem' }}>
          Buscar
          <input
            type="search"
            style={inputStyle}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            placeholder="Producto, lote, proveedor…"
          />
        </label>
        <label style={labelStyle}>
          Desde
          <input type="date" style={inputStyle} value={desde} onChange={(e) => setDesde(e.target.value)} />
        </label>
        <label style={labelStyle}>
          Hasta
          <input type="date" style={inputStyle} value={hasta} onChange={(e) => setHasta(e.target.value)} />
        </label>
        {hayFiltro && (
          <button
            type="button"
            className="btn-sec"
            style={{ ...btnSecundarioStyle, padding: '0.5rem 0.9rem' }}
            onClick={() => {
              setTexto('');
              setDesde('');
              setHasta('');
            }}
          >
            Quitar filtros
          </button>
        )}
        <button
          type="button"
          className="icon-pop btn-shine"
          style={{ ...btnPrimarioStyle, padding: '0.5rem 0.9rem' }}
          disabled={filas.length === 0}
          onClick={() =>
            descargarCsv(
              `historico-nutrigestion-${seccion}.csv`,
              columnas.map(([c]) => c),
              filas.map((f) => columnas.map(([, v]) => v(f as never))),
            )
          }
        >
          {I.Documento({ s: 16 })}
          Descargar CSV
        </button>
      </div>

      <p style={{ ...mutedTextStyle, margin: '0 0 0.5rem' }}>
        {filas.length} {filas.length === 1 ? 'registro' : 'registros'}
        {hayFiltro && ` de ${datos[seccion].length}`}
      </p>

      {filas.length === 0 ? (
        <Vacio>
          Nada en el histórico con esos filtros. Prueba a ampliar las fechas o a borrar la búsqueda.
        </Vacio>
      ) : (
        <div className="glass-print" style={{ ...cardStyle, padding: 0 }}>
          <table className="tabla-fichas" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr>
                {columnas.map(([c]) => (
                  <th
                    key={c}
                    style={{
                      textAlign: 'left',
                      padding: '0.6rem 0.8rem',
                      borderBottom: `1px solid ${BRAND.muted}`,
                      color: BRAND.secundario,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filas.slice(0, 400).map((f, i) => (
                <tr key={i}>
                  {columnas.map(([c, valor]) => (
                    <td
                      key={c}
                      data-etiqueta={c}
                      style={{
                        padding: '0.5rem 0.8rem',
                        borderBottom: '1px solid var(--linea-suave)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {valor(f as never)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {filas.length > 400 && (
        <p style={{ ...mutedTextStyle, marginTop: '0.6rem', color: ESTADO.atencion }}>
          Se muestran los primeros 400 de {filas.length}. Afina las fechas, o descarga el CSV: lleva
          los {filas.length} completos.
        </p>
      )}

      <p className="no-imprimir" style={{ marginTop: '1.5rem' }}>
        <Link to="/lotes" style={{ color: BRAND.primario, fontWeight: 600 }}>
          ← Volver a los lotes de esta app
        </Link>
      </p>
    </>
  );
}
