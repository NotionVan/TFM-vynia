// Cabecera de pantalla: título grande (--t-titulo-size/--t-titulo-lh, 34/40
// en móvil, 40/46 en escritorio — global.css), subtítulo, acción y un enlace
// "volver" opcional. En escritorio la acción va a la derecha del título; en
// móvil (<720px) va debajo, a ancho completo.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { I } from '../Icons';

export type CabeceraProps = {
  titulo: string;
  subtitulo?: string;
  accion?: ReactNode;
  volver?: { to: string; texto?: string };
};

export function Cabecera({ titulo, subtitulo, accion, volver }: CabeceraProps) {
  return (
    <header className="cabecera-pantalla">
      {volver ? (
        <Link to={volver.to} className="cabecera-pantalla__volver">
          <span className="cabecera-pantalla__volver-icono" aria-hidden="true">
            <I.Flecha s={16} />
          </span>
          {volver.texto ?? 'Volver'}
        </Link>
      ) : null}
      <div className="cabecera-pantalla__fila">
        <div className="cabecera-pantalla__texto">
          <h1 className="cabecera-pantalla__titulo">{titulo}</h1>
          {subtitulo ? <p className="cabecera-pantalla__subtitulo">{subtitulo}</p> : null}
        </div>
        {accion ? <div className="cabecera-pantalla__accion">{accion}</div> : null}
      </div>
    </header>
  );
}
