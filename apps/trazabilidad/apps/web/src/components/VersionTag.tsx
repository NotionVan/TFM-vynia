import type { CSSProperties } from 'react';
import { detalleVersion, VERSION_ETIQUETA } from '../constants/version';
import { FUENTE } from '../constants/brand';

// Muestra la versión actual de forma visible pero discreta. El `title` (hover /
// long-press) revela commit y fecha de build para soporte.
export function VersionTag({ style, color }: { style?: CSSProperties; color?: string }) {
  return (
    <span
      title={detalleVersion()}
      style={{
        fontFamily: FUENTE.titulo,
        fontWeight: 700,
        fontSize: '0.7rem',
        letterSpacing: '0.06em',
        color: color ?? 'rgba(255, 255, 255, 0.8)',
        whiteSpace: 'nowrap',
        // En cabeceras estrechas encoge con elipsis antes que desbordar la barra
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        ...style,
      }}
    >
      {VERSION_ETIQUETA}
    </span>
  );
}
