// Un documento subido (foto del albarán, hoja de jornada, ticket…) que puede
// ser una imagen O un PDF: SubirFoto acepta `image/*,application/pdf`. Antes
// las tres pantallas que lo enseñan (Entradas, Producción, líneas pendientes)
// lo pintaban siempre con <img>, y un PDF salía como imagen rota — con Storage
// respondiendo 200 y el <img> a 0×0 (visto en el albarán del obrador demo).
//
// El tipo se decide por la extensión de la ruta de Storage (la URL firmada la
// conserva: …/albaran/<uuid>.pdf?token=…); no hace falta pedir cabeceras.
// El PDF va en un <iframe> como ya hace Recetas.tsx, más un enlace para
// abrirlo entero: Safari en iPhone solo pinta la primera página del iframe.
import type { CSSProperties } from 'react';

export type AdjuntoProps = {
  url: string;
  /** Texto alternativo de la imagen y título del visor de PDF. */
  alt: string;
  /** Clases de la <img> (p. ej. «recepcion-foto entradas-foto-img»). */
  className?: string;
  style?: CSSProperties;
};

export function esPdf(url: string): boolean {
  try {
    return new URL(url, window.location.href).pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return /\.pdf(\?|#|$)/i.test(url);
  }
}

export function Adjunto({ url, alt, className, style }: AdjuntoProps) {
  if (esPdf(url)) {
    return (
      <div className="adjunto-pdf">
        <iframe className="adjunto-pdf__visor" src={url} title={alt} />
        <a className="adjunto-pdf__abrir" href={url} target="_blank" rel="noopener noreferrer">
          Abrir el PDF en otra pestaña
        </a>
      </div>
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      <img src={url} alt={alt} className={className} style={style} />
    </a>
  );
}
