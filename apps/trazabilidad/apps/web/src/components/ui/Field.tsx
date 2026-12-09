// Envoltorio de campo: etiqueta + control + ayuda/error. Envuelve CUALQUIER
// input (nativo, Select, FechaInput…) — se apoya en <label> para la
// asociación automática con el primer control focuseable de dentro, así que
// no necesita id/htmlFor explícitos mientras el control sea uno solo.
import type { ReactNode } from 'react';

export type FieldProps = {
  label: string;
  ayuda?: string;
  error?: string;
  /** Aviso que NO impide guardar: algo que conviene mirar antes de seguir
   * (p. ej. una caducidad anterior a la fecha de entrada). Se pinta en color
   * --aviso y con `role="status"`, no `alert`: avisa sin interrumpir, y con
   * `dudoso` encima queda el mismo marco amarillo que ya usa la pantalla
   * para «esto merece una mirada». Si hay `error`, manda el error. */
  aviso?: string;
  /** Extracción de IA con confianza baja (ver `dudoso()` en Recepciones.tsx,
   * que este componente encapsula como prop). Pinta fondo --aviso-bg y borde
   * --aviso alrededor del control — un marco, no una coordinación de color
   * con el hijo, para que funcione con cualquier tipo de control. */
  dudoso?: boolean;
  children: ReactNode;
};

export function Field({ label, ayuda, error, aviso, dudoso = false, children }: FieldProps) {
  const clases = ['campo', dudoso ? 'campo--dudoso' : null].filter(Boolean).join(' ');
  return (
    <label className={clases}>
      <span className="campo__etiqueta">{label}</span>
      <span className="campo__control">{children}</span>
      {error ? (
        <span className="campo__error" role="alert">
          {error}
        </span>
      ) : aviso ? (
        <span className="campo__aviso" role="status">
          {aviso}
        </span>
      ) : ayuda ? (
        <span className="campo__ayuda">{ayuda}</span>
      ) : null}
    </label>
  );
}
