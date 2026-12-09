// Constantes de estilo compartidas (lenguaje visual de Traza, ver
// docs/lenguaje-visual.md): estilos inline que LEEN las variables CSS de
// styles/global.css. Superficie blanca SÓLIDA para el contenido; el cristal
// (blur) se reserva a lo que flota: cabecera y barra inferior.
//
// @deprecated (rediseño v2, fase 1) — las piezas nuevas viven en
// components/ui/ como componentes con clases CSS (global.css), no como
// estilos inline. Este fichero sigue siendo la fuente real para TODAS las
// pantallas actuales (nadie las ha migrado todavía) y no se retira hasta que
// pierda sus importadores — no lo dupliques ni le añadas piezas nuevas.
import type { CSSProperties } from 'react';
import { BRAND, FUENTE, mezcla } from '../constants/brand';

// Tarjeta base: blanca, borde fino, sombra casi imperceptible.
// NO lleva overflow:hidden (se quitó en la fase 1 del rediseño v2): recortaba
// por defecto todo lo que se saliera del borde redondeado, lo cual también
// afectaba a componentes nuevos (p.ej. Tabla, que necesita poder hacer scroll
// horizontal dentro de una Card). El único caso real que dependía de ese
// recorte era barraEstado() (la barra de acento de 3px, ver más abajo): se
// arregló en origen dándole su propio radio en vez de heredar el del padre.
export const cardStyle: CSSProperties = {
  position: 'relative',
  background: BRAND.superficie,
  border: `1px solid ${BRAND.lineaSuave}`,
  borderRadius: 16,
  boxShadow: 'var(--sombra-1)',
  padding: '1rem 1.25rem',
};

// Tarjeta destacada (la acción principal de una pantalla)
export const cardDestacadaStyle: CSSProperties = {
  ...cardStyle,
  borderRadius: 20,
  boxShadow: 'var(--sombra-2)',
  padding: '1.5rem',
};

// Barra de acento (3px) superior de tarjeta según estado. Lleva SU PROPIO
// radio en las esquinas superiores (igual al de cardStyle: 16px) en vez de
// depender de que el contenedor recorte — desde que cardStyle perdió el
// overflow:hidden (fase 1 del rediseño v2), sin esto la barra se saldría
// como un rectángulo de esquinas rectas por encima del borde curvo del Card.
// Usada hoy en Informes.tsx y Lotes.tsx (prop `acento` de <Card>).
export function barraEstado(color: string): CSSProperties {
  return {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
    background: color,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
  };
}

// Chip de estado: fondo pastel del propio color, sin borde
export function badgeStyle(color: string): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '3px 9px',
    borderRadius: 999,
    fontSize: 11.5,
    fontWeight: 700,
    fontFamily: FUENTE.titulo,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color,
    background: mezcla(color, 12, '#fff'),
    verticalAlign: 'middle',
    whiteSpace: 'nowrap',
  };
}

// Título de bloque dentro de una pantalla (el título de PANTALLA es
// <TituloPantalla> en components/ui.tsx)
export const h2Style: CSSProperties = {
  margin: '0.25rem 0 0.75rem',
  fontSize: 22,
  lineHeight: 1.2,
  fontFamily: FUENTE.titulo,
  fontWeight: 700,
  color: BRAND.secundario,
};

// Etiqueta de sección: 11 px, mayúsculas, espaciada, en color de marca
export const h3Style: CSSProperties = {
  margin: '1.75rem 0 0.6rem',
  fontSize: 11.5,
  fontFamily: FUENTE.titulo,
  fontWeight: 700,
  color: BRAND.primario,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
};

export const labelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  fontSize: 11.5,
  fontWeight: 700,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: BRAND.primario,
  fontFamily: FUENTE.titulo,
};

export const inputStyle: CSSProperties = {
  minHeight: 44,
  padding: '0.55rem 0.85rem',
  border: `1.5px solid ${mezcla(BRAND.muted, 55)}`,
  borderRadius: 12,
  fontSize: 'var(--f-control)', // 16px en táctil (iOS no hace zoom al enfocar), 14px en escritorio con ratón: global.css
  fontWeight: 400,
  letterSpacing: 0,
  textTransform: 'none',
  fontFamily: FUENTE.cuerpo,
  background: mezcla(BRAND.fondo, 40, '#fff'),
  color: BRAND.secundario,
  transition: 'border-color var(--mov), box-shadow var(--mov), background var(--mov)',
};

// Botón primario: color de marca plano. UNO por pantalla. (className="btn-shine"
// le da hover y gesto de pulsar; el brillo en bucle ya no existe.)
export const btnPrimarioStyle: CSSProperties = {
  position: 'relative',
  overflow: 'hidden',
  minHeight: 44,
  background: BRAND.primario,
  color: '#fff',
  border: '1.5px solid transparent',
  borderRadius: 12,
  padding: '0 18px',
  fontSize: 15,
  fontWeight: 700,
  fontFamily: FUENTE.titulo,
  letterSpacing: '0.02em',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  justifyContent: 'center',
  boxShadow: `0 2px 8px ${mezcla(BRAND.primario, 30)}`,
};

export const btnSecundarioStyle: CSSProperties = {
  minHeight: 44,
  background: BRAND.superficie,
  color: BRAND.primario,
  border: `1.5px solid ${BRAND.muted}`,
  borderRadius: 12,
  padding: '0 16px',
  fontSize: 15,
  fontWeight: 700,
  fontFamily: FUENTE.titulo,
  letterSpacing: '0.02em',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  justifyContent: 'center',
};

// Botón de texto (acciones terciarias o destructivas discretas)
export const btnTextoStyle: CSSProperties = {
  ...btnSecundarioStyle,
  background: 'transparent',
  border: '1.5px solid transparent',
  padding: '0 10px',
};

// Texto secundario (detalles, notas)
export const mutedTextStyle: CSSProperties = {
  color: BRAND.texto2,
  fontSize: 13.5,
};

// Números y métricas: siempre Roboto Condensed
export const metricaStyle: CSSProperties = {
  fontFamily: FUENTE.titulo,
  fontWeight: 800,
  fontSize: 28,
  color: BRAND.secundario,
  lineHeight: 1,
};

// Caja de error orientada a Elena
export const errorStyle: CSSProperties = {
  ...cardStyle,
  color: 'var(--error)',
  background: 'var(--error-bg)',
  borderColor: 'transparent',
  boxShadow: 'none',
  padding: '0.75rem 1rem',
};

// Caja de aviso suave (pastel naranja)
export const avisoStyle: CSSProperties = {
  ...cardStyle,
  color: BRAND.secundario,
  background: 'var(--aviso-bg)',
  borderColor: 'transparent',
  boxShadow: 'none',
  padding: '0.75rem 1rem',
};

// Cabecera de bloque (modales, login). Se llamaba «gradiente»: ahora es clara.
export const headerGradienteStyle: CSSProperties = {
  background: BRAND.accent,
  color: BRAND.secundario,
  borderRadius: 16,
  padding: '1rem 1.25rem',
  display: 'flex',
  alignItems: 'center',
  gap: 12,
};
