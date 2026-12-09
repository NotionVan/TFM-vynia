// Estado vacío con icono/título/texto/acción opcionales. Sustituye, para las
// piezas nuevas, al <Vacio> de components/ui.tsx (que solo pinta un párrafo
// de texto muted) — ese sigue intacto y en uso por las pantallas actuales.
import type { ReactNode } from 'react';

export type VacioProps = {
  titulo: string;
  texto?: string;
  accion?: ReactNode;
  icono?: ReactNode;
};

export function Vacio({ titulo, texto, accion, icono }: VacioProps) {
  return (
    <div className="vacio-estado">
      {icono ? (
        <div className="vacio-estado__icono" aria-hidden="true">
          {icono}
        </div>
      ) : null}
      <p className="vacio-estado__titulo">{titulo}</p>
      {texto ? <p className="vacio-estado__texto">{texto}</p> : null}
      {accion ? <div className="vacio-estado__accion">{accion}</div> : null}
    </div>
  );
}
