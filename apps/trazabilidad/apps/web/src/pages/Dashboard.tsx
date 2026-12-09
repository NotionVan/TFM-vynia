import { Link } from 'react-router-dom';
import { consulta, supabase } from '../lib/supabase';
import { useConsulta } from '../lib/consulta';
import { BRAND, ESTADO, FUENTE } from '../constants/brand';
import { N, seccion } from '../constants/secciones';
import { fechaHoraDMY, fechaLargaDMY } from '../lib/fecha';
import {
  btnPrimarioStyle,
  btnSecundarioStyle,
  cardDestacadaStyle,
  cardStyle,
  h2Style,
  h3Style,
  metricaStyle,
  mutedTextStyle,
} from '../styles/shared';
import { Card, Cargando, ErrorMsg } from '../components/ui';
import { Cabecera } from '../components/ui/index';
import { I } from '../components/Icons';
import { useMarca } from '../auth/MarcaProvider';

type Contadores = {
  ingredientes: number;
  proveedores: number;
  lotesActivos: number;
  recepcionesPendientes: number;
};

// Pendientes accionables del día (T62): lo que espera una acción humana, con
// enlace a la pestaña que lo resuelve. Consume las mismas señales que el
// resumen de huecos del informe (capa de captura), sin queries nuevas de motor.
type Pendientes = {
  temperaturasPendientes: number;
  cierresBorrador: number;
  cierreHoyConfirmado: boolean;
  recetasPorValidar: number;
  pedidosSinMapear: number;
  pdfsSinReceta: number;
  // Último run del sync de pedidos, o null si nunca ha corrido. Es la única
  // señal que tiene la web de que el contraste pedido↔producción sigue vivo:
  // hasta la 024 nadie la leía, y un sync muerto era invisible (hallazgo 1).
  syncUltimo: { inicio: string; estado: string | null; errores: { codigo?: string; mensaje?: string }[] | null } | null;
};

// A partir de cuántas horas sin run el sync se considera parado. El cron dispara
// a diario (04:30 UTC); 36 h absorbe un retraso sin acusar un día normal.
const HORAS_SYNC_PARADO = 36;

async function contar(consulta: PromiseLike<{ count: number | null; error: { message: string } | null }>) {
  const { count, error } = await consulta;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

function hoyLocal(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Madrid' });
}

type EstadoDashboard = { contadores: Contadores; pendientes: Pendientes };

// Las 11 consultas del Dashboard (10 contar() + 1 consulta()), sin cambios
// respecto a antes: solo se movió el cuerpo de un useEffect a una función que
// useConsulta puede cachear y revalidar. Cache-first al volver a «Hoy» tras
// visitar otra pestaña; sigue revalidando siempre al montar.
async function cargarDashboard(): Promise<EstadoDashboard> {
  const hoy = hoyLocal();
  const [
    ingredientes,
    proveedores,
    lotesActivos,
    recepcionesPendientes,
    temperaturasPendientes,
    cierresBorrador,
    cierresHoy,
    recetasPorValidar,
    pedidosSinMapear,
    pdfsSinReceta,
    syncUltimo,
  ] = await Promise.all([
    contar(supabase.from('ingredientes').select('id', { count: 'exact', head: true }).eq('activo', true)),
    contar(supabase.from('proveedores').select('id', { count: 'exact', head: true }).eq('activo', true)),
    contar(supabase.from('lotes').select('id', { count: 'exact', head: true }).eq('estado', 'abierto')),
    contar(supabase.from('recepciones').select('id', { count: 'exact', head: true }).eq('estado', 'borrador')),
    contar(supabase.from('recepciones').select('id', { count: 'exact', head: true }).eq('estado', 'confirmada').eq('temperatura_estado', 'pendiente')),
    contar(supabase.from('cierres_dia').select('id', { count: 'exact', head: true }).eq('estado', 'borrador')),
    contar(supabase.from('cierres_dia').select('id', { count: 'exact', head: true }).eq('estado', 'confirmado').eq('fecha', hoy)),
    contar(supabase.from('recetas').select('id', { count: 'exact', head: true }).is('validada_en', null).is('corregida_por', null).eq('activa', true)),
    contar(supabase.from('pedidos_ref').select('id', { count: 'exact', head: true }).is('producto_id', null).is('anulado_en', null)),
    contar(supabase.from('receta_pdfs').select('id', { count: 'exact', head: true }).eq('estado', 'extraido')),
    consulta(
      'el último sync de pedidos',
      supabase.from('sync_runs').select('inicio, estado, errores').order('inicio', { ascending: false }).limit(1).maybeSingle(),
    ),
  ]);
  return {
    contadores: { ingredientes, proveedores, lotesActivos, recepcionesPendientes },
    pendientes: {
      temperaturasPendientes,
      cierresBorrador,
      cierreHoyConfirmado: cierresHoy > 0,
      recetasPorValidar,
      pedidosSinMapear,
      pdfsSinReceta,
      syncUltimo: (syncUltimo as Pendientes['syncUltimo']) ?? null,
    },
  };
}

export function Dashboard() {
  const marca = useMarca();
  const { datos: estado, cargando, error } = useConsulta('dashboard', cargarDashboard);

  // Solo pantalla de error a pantalla completa si no hay NADA que enseñar
  // (fallo en la primera carga). Un fallo al revalidar en segundo plano con
  // datos ya en pantalla no debe hacer desaparecer lo que ya se veía bien.
  if (error && !estado) return <ErrorMsg>No se pudieron cargar los contadores. Comprueba tu conexión e inténtalo de nuevo.</ErrorMsg>;
  if (cargando || !estado) return <Cargando texto="Cargando contadores…" />;
  const { contadores: datos, pendientes } = estado;

  // Lista de pendientes accionables: solo aparecen los que piden acción.
  const acciones: { texto: string; a: string; icono: (typeof I)[keyof typeof I] }[] = [];
  // R3: los dos objetos que Elena confundía se nombran por lo que son —
  // albarán de proveedor (entra) vs hoja de fin de jornada (se produce).
  if (datos.recepcionesPendientes > 0)
    acciones.push({ texto: `${datos.recepcionesPendientes} albarán(es) de proveedor esperando tu revisión`, a: '/recepciones', icono: I.Documento });
  if (pendientes.temperaturasPendientes > 0)
    acciones.push({ texto: `${pendientes.temperaturasPendientes} temperatura(s) de recepción pendiente(s)`, a: '/recepciones', icono: I.Termometro });
  if (pendientes.cierresBorrador > 0)
    acciones.push({ texto: `${pendientes.cierresBorrador} hoja(s) de fin de jornada esperando tu revisión`, a: '/cierres', icono: I.Calendario });
  if (!pendientes.cierreHoyConfirmado)
    acciones.push({ texto: `El cierre de hoy aún no está confirmado (sube la foto de la hoja en ${N('cierres')}, o ciérralo a mano si no la tienes)`, a: '/cierres', icono: I.Alerta });
  if (pendientes.pdfsSinReceta > 0)
    acciones.push({ texto: `${pendientes.pdfsSinReceta} PDF(s) de receta extraídos sin receta creada`, a: '/recetas', icono: I.Copo });
  if (pendientes.recetasPorValidar > 0)
    acciones.push({ texto: `${pendientes.recetasPorValidar} receta(s) en borrador por validar`, a: '/recetas', icono: I.Copo });
  if (marca.tieneSync && pendientes.pedidosSinMapear > 0)
    acciones.push({ texto: `${pendientes.pedidosSinMapear} pedido(s) sin identificar (llegaron de Notion con un nombre que no reconocemos)`, a: '/informes', icono: I.Buscar });

  // Sync de pedidos (024): un cron que no dispara se ve como días sin run; un
  // fallo de la fuente se ve como fila con estado 'error'. Nada de esto se veía.
  // Solo en el obrador que lo tiene montado: en otro, «no ha corrido nunca» sería
  // una alarma falsa (y nombraría a Notion delante de quien no lo usa).
  if (marca.tieneSync) {
    const s = pendientes.syncUltimo;
    if (!s) {
      acciones.push({ texto: 'El sync de pedidos de Notion no ha corrido nunca: el informe no tiene con qué contrastar', a: '/informes', icono: I.Alerta });
    } else {
      const horas = (Date.now() - new Date(s.inicio).getTime()) / 3_600_000;
      const cuando = fechaHoraDMY(s.inicio);
      if (horas > HORAS_SYNC_PARADO) {
        acciones.push({ texto: `El sync de pedidos lleva ${Math.floor(horas / 24)} día(s) sin correr (último: ${cuando}); avisa a Javi`, a: '/informes', icono: I.Alerta });
      } else if (s.estado === 'error') {
        const motivo = s.errores?.[0]?.codigo ?? 'motivo desconocido';
        acciones.push({ texto: `El último sync de pedidos (${cuando}) falló: ${motivo}; avisa a Javi`, a: '/informes', icono: I.Alerta });
      }
    }
  }

  const nPend = acciones.length;
  const cifras = [
    { etiqueta: 'Albaranes por revisar', valor: datos.recepcionesPendientes, a: '/recepciones' },
    { etiqueta: 'Lotes abiertos', valor: datos.lotesActivos, a: '/lotes' },
    { etiqueta: 'Temperaturas pendientes', valor: pendientes.temperaturasPendientes, a: '/recepciones' },
  ];

  return (
    <>
      <Cabecera
        titulo={seccion('hoy').titulo}
        subtitulo={`${fechaLargaDMY(hoyLocal()).replace(/^./, (c) => c.toUpperCase())} · ${
          nPend === 0 ? 'todo al día' : nPend === 1 ? '1 cosa te espera' : `${nPend} cosas te esperan`
        }`}
      />

      {/* Lo primero: capturar. Los dos botones llevan a la pantalla donde se sube cada foto. */}
      <section className="anim-card" style={{ ...cardDestacadaStyle, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '1rem' }}>
        <div style={{ flex: '1 1 280px' }}>
          <h2 style={{ ...h2Style, margin: 0, fontSize: 20 }}>¿Ha llegado algo o has terminado la jornada?</h2>
          <p style={{ ...mutedTextStyle, fontSize: 14.5, margin: '4px 0 0', maxWidth: '52ch' }}>
            Hazle una foto al albarán o a la hoja de producción. Traza la lee y te la deja lista para revisar.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 260px', justifyContent: 'flex-end' }}>
          <Link to="/recepciones" className="btn-shine" style={{ ...btnPrimarioStyle, textDecoration: 'none', flex: '1 1 auto' }}>
            {I.Camara({ s: 18 })}
            Foto de albarán
          </Link>
          <Link to="/cierres" className="btn-sec" style={{ ...btnSecundarioStyle, textDecoration: 'none', flex: '1 1 auto' }}>
            {I.Hoja({ s: 18 })}
            Foto de hoja
          </Link>
        </div>
      </section>

      <h3 style={h3Style}>Te toca</h3>
      {acciones.length === 0 ? (
        <p style={{ ...cardStyle, margin: 0, color: ESTADO.exito, display: 'flex', alignItems: 'center', gap: 8 }}>
          {I.Check({ s: 18 })} Todo al día: sin pendientes de captura ni revisión.
        </p>
      ) : (
        <ul className="plana lista-filas anim-card" style={{ ...cardStyle, padding: 0 }}>
          {acciones.map((a) => (
            <li key={a.texto}>
              <Link to={a.a} className="fila-accion">
                <span
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                    background: 'var(--aviso-bg)',
                    color: ESTADO.atencion,
                  }}
                >
                  {a.icono({ s: 20 })}
                </span>
                <span style={{ fontWeight: 600, fontSize: 15, lineHeight: 1.35 }}>{a.texto}</span>
                <span style={{ marginLeft: 'auto', color: BRAND.texto3 }}>{I.Flecha({ s: 18 })}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <h3 style={h3Style}>El día de un vistazo</h3>
      {/* El tope fijo de 280px (fase anterior) dejaba media fila vacía a
          1680px: con 3 tarjetas de 280px + gap no llega a llenar el ancho
          fluido de .contenido, y sobra un hueco grande a la derecha. 1fr sin
          tope las deja crecer y repartirse el ancho sobrante entre las que
          quepan, igual de 3-en-fila en los anchos de hoy. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        {cifras.map((c, i) => (
          <Link key={c.etiqueta} to={c.a} style={{ textDecoration: 'none', color: 'inherit' }}>
            <Card indice={i} style={{ padding: '1rem', height: '100%' }}>
              <span style={metricaStyle}>{c.valor}</span>
              <span
                style={{
                  display: 'block',
                  marginTop: 6,
                  fontFamily: FUENTE.titulo,
                  fontWeight: 600,
                  fontSize: 11,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: BRAND.texto2,
                }}
              >
                {c.etiqueta}
              </span>
            </Card>
          </Link>
        ))}
      </div>

      <p style={{ ...mutedTextStyle, marginTop: '1.5rem' }}>
        Catálogo: {datos.ingredientes} ingredientes · {datos.proveedores} proveedores. ¿Dudas?{' '}
        <Link to="/ayuda" style={{ color: BRAND.primario, fontWeight: 600 }}>
          Cómo se usa Traza
        </Link>{' '}
        — el circuito del día y qué se hace en cada pestaña.
      </p>

      {/* R0: el pasado anterior a esta app tiene que ser consultable — sanidad
          pregunta por él y hasta ahora no había dónde mirarlo. */}
      {marca.tieneHistorico && (
        <p style={{ ...mutedTextStyle, marginTop: '0.4rem' }}>
          ¿Buscas algo de antes de esta app?{' '}
          <Link to="/historico" style={{ color: BRAND.primario, fontWeight: 600 }}>
            Histórico de Nutrigestión
          </Link>{' '}
          — lo que se produjo, lo que entró y los registros diarios hasta julio de 2026.
        </p>
      )}
    </>
  );
}
