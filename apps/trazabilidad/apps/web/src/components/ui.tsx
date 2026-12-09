// Piezas pequeñas del lenguaje visual de Traza reutilizadas en todas las pantallas.
//
// ⚠️ Desde la fase 1 del rediseño v2 coexiste con el DIRECTORIO
// components/ui/ (Button, Field, Select, FechaInput, Tabla, Hoja,
// ListaAgrupada, Vacio, Cabecera). Un import sin extensión de
// '../components/ui' resuelve a ESTE fichero (ui.tsx), no al directorio —
// así que el código nuevo debe importar explícitamente desde
// '../components/ui/index'. No se ha renombrado ninguno de los dos: hacerlo
// aquí tocaría el import de TODAS las pantallas que usan este fichero, y
// esta fase no toca pantallas. Queda para una fase futura cuando ui.tsx
// pierda sus importadores (ver @deprecated en styles/shared.ts).
import type { CSSProperties, ReactNode } from 'react';
import { useMarca } from '../auth/MarcaProvider';
import { badgeStyle, barraEstado, cardStyle, errorStyle, mutedTextStyle } from '../styles/shared';

// Loader de marca (nada de spinners genéricos)
export function Cargando({ texto }: { texto: string }) {
  const marca = useMarca();
  return (
    <div className="loader-vynia" role="status">
      <img className="luma-img" src={marca.loader} alt="" width={56} height={56} />
      <span style={{ fontSize: '0.9rem' }}>{texto}</span>
    </div>
  );
}

export function ErrorMsg({ children }: { children: ReactNode }) {
  return <p style={errorStyle}>{children}</p>;
}

export function Vacio({ children }: { children: ReactNode }) {
  return <p style={{ ...mutedTextStyle, fontSize: '0.95rem', padding: '0.5rem 0' }}>{children}</p>;
}

export function Badge({
  color,
  icono,
  children,
}: {
  color: string;
  icono?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span style={badgeStyle(color)}>
      {icono}
      {children}
    </span>
  );
}

// Título de pantalla: grande y con aire (34/40 px) + una línea de apoyo
export function TituloPantalla({ titulo, sub }: { titulo: ReactNode; sub?: ReactNode }) {
  return (
    <header className="no-imprimir">
      <h1 className="tit-pantalla">{titulo}</h1>
      {sub ? <p className="sub-pantalla">{sub}</p> : <div style={{ height: '1rem' }} />}
    </header>
  );
}

// Tarjeta sólida con barra de acento opcional y entrada staggered por índice
export function Card({
  acento,
  indice = 0,
  style,
  children,
}: {
  acento?: string | undefined;
  indice?: number;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <article
      className="anim-card glass-print"
      style={{ ...cardStyle, animationDelay: `${Math.min(indice, 12) * 60}ms`, ...style }}
    >
      {acento && <span style={barraEstado(acento)} />}
      {children}
    </article>
  );
}
