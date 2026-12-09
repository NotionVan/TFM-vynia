// Sistema de iconos Vynia: cero emojis Unicode, solo SVG inline stroke-based.
// Cada icono es una función que recibe `s` (tamaño px) y `c` (color).
// Uso: I.Buscar({ s: 20, c: '#4F6867' })
import type { ReactElement } from 'react';

type IconProps = { s?: number; c?: string };

function svg(props: IconProps, children: ReactElement | ReactElement[]) {
  const { s = 20, c = 'currentColor' } = props;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, verticalAlign: 'middle', color: c === 'currentColor' ? undefined : c }}
    >
      {children}
    </svg>
  );
}

export const I = {
  Mas: (p: IconProps = {}) =>
    svg(p, [
      <circle key="a" cx="5" cy="12" r="1.5" />,
      <circle key="b" cx="12" cy="12" r="1.5" />,
      <circle key="c" cx="19" cy="12" r="1.5" />,
    ]),
  Horno: (p: IconProps = {}) =>
    svg(p, [
      <rect key="a" x="3" y="4" width="18" height="16" rx="2" />,
      <path key="b" d="M3 9h18M8 14h8" />,
    ]),
  Hoja: (p: IconProps = {}) =>
    svg(p, [
      <rect key="a" x="5" y="3" width="14" height="18" rx="2" />,
      <path key="b" d="M9 8h6M9 12h6M9 16h3" />,
    ]),
  Flecha: (p: IconProps = {}) => svg(p, <path d="m9 6 6 6-6 6" />),
  Inicio: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M3 10.5 12 3l9 7.5" />,
      <path key="b" d="M5 9.5V21h14V9.5" />,
      <path key="c" d="M9.5 21v-6h5v6" />,
    ]),
  Libro: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v17.5H6.5A2.5 2.5 0 0 0 4 22Z" />,
      <path key="b" d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />,
    ]),
  Caja: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M21 8.2 12 3 3 8.2v7.6L12 21l9-5.2Z" />,
      <path key="b" d="M3 8.2 12 13l9-4.8" />,
      <path key="c" d="M12 13v8" />,
    ]),
  Documento: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M6 2h9l4 4v16H6Z" />,
      <path key="b" d="M15 2v4h4" />,
      <path key="c" d="M9 12h7M9 16h7" />,
    ]),
  Camara: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M4 8h3l1.6-2.4h6.8L17 8h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />,
      <circle key="b" cx="12" cy="13.5" r="3.6" />,
    ]),
  Salir: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M14 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h8" />,
      <path key="b" d="M10 12h11m0 0-3.5-3.5M21 12l-3.5 3.5" />,
    ]),
  Buscar: (p: IconProps = {}) =>
    svg(p, [<circle key="a" cx="10.5" cy="10.5" r="6.5" />, <path key="b" d="m20.5 20.5-5-5" />]),
  Imprimir: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M7 8V3h10v5" />,
      <path key="b" d="M5 8h14a2 2 0 0 1 2 2v6h-4v5H7v-5H3v-6a2 2 0 0 1 2-2Z" />,
      <path key="c" d="M7 16h10" />,
    ]),
  Copo: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M12 2v20M4 6l16 12M20 6 4 18" />,
      <path key="b" d="M12 2 9.5 4.5M12 2l2.5 2.5M12 22l-2.5-2.5m2.5 2.5 2.5-2.5" />,
    ]),
  Alerta: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M12 3 2.5 20h19Z" />,
      <path key="b" d="M12 9.5V14" />,
      <path key="c" d="M12 17.2v.1" />,
    ]),
  Candado: (p: IconProps = {}) =>
    svg(p, [
      <rect key="a" x="5" y="11" width="14" height="10" rx="2" />,
      <path key="b" d="M8 11V7a4 4 0 0 1 8 0v4" />,
    ]),
  Check: (p: IconProps = {}) => svg(p, <path d="m4.5 12.5 5 5 10-11" />),
  Calendario: (p: IconProps = {}) =>
    svg(p, [
      <rect key="a" x="3" y="5" width="18" height="17" rx="2" />,
      <path key="b" d="M8 2.5V7M16 2.5V7M3 10.5h18" />,
    ]),
  Termometro: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M10 4a2 2 0 0 1 4 0v9.5a4.5 4.5 0 1 1-4 0Z" />,
      <path key="b" d="M12 9v7" />,
    ]),
  Recargar: (p: IconProps = {}) =>
    svg(p, [
      <path key="a" d="M20 11a8 8 0 1 0-.9 4.5" />,
      <path key="b" d="M20 4.5V11h-6.5" />,
    ]),
  Ayuda: (p: IconProps = {}) =>
    svg(p, [
      <circle key="a" cx="12" cy="12" r="9" />,
      <path key="b" d="M9.5 9.2a2.6 2.6 0 1 1 3.4 2.5c-.6.2-.9.7-.9 1.3v.5" />,
      <path key="c" d="M12 17h.01" />,
    ]),
  // Añadido en la fase 1 del rediseño v2 para el botón de cerrar de Hoja.
  Cerrar: (p: IconProps = {}) => svg(p, <path d="M6 6l12 12M18 6 6 18" />),
} as const;
