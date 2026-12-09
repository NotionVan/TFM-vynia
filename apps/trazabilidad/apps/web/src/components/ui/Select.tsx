// Wrapper sobre <select> nativo — A PROPÓSITO, no un dropdown a medida: en
// iOS/Android abre el picker nativo del sistema, que es lo que Elena ya
// conoce de cualquier otra app. Solo se le pinta encima una flecha propia
// (la nativa se quita con appearance:none) y se le da el alto de 44px del
// resto de controles.
//
// Ambigüedad resuelta por mi cuenta: el encargo no fijó las props exactas de
// Select (sí lo hizo para el resto de piezas). Sigo el mismo patrón
// value/onChange controlado que usa FechaInput.
import { I } from '../Icons';

export type SelectOpcion = { valor: string; etiqueta: string };

export type SelectProps = {
  value: string;
  onChange: (value: string) => void;
  opciones: SelectOpcion[];
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  name?: string;
};

export function Select({ value, onChange, opciones, placeholder, disabled = false, id, name }: SelectProps) {
  return (
    <span className="select">
      <select
        className="select__control"
        value={value}
        disabled={disabled}
        id={id}
        name={name}
        onChange={(e) => onChange(e.target.value)}
      >
        {placeholder ? (
          <option value="" disabled hidden>
            {placeholder}
          </option>
        ) : null}
        {opciones.map((o) => (
          <option key={o.valor} value={o.valor}>
            {o.etiqueta}
          </option>
        ))}
      </select>
      <span className="select__flecha">
        <I.Flecha s={16} />
      </span>
    </span>
  );
}
