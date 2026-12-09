// Input de fecha con máscara DD-MM-YYYY (petición de Javi, deuda n.º 21: ver
// lib/fecha.ts). Texto con inputMode="numeric" y validación al blur contra
// lib/fecha.ts (parsearDMY), que es donde vive la lógica de parseo/validez:
// este componente no la reescribe. Con `calendario` añade un botón que abre el
// selector nativo del dispositivo (input type=date oculto, respeta min/max);
// la fecha elegida entra por el mismo camino ISO que la tecleada.
import { useEffect, useId, useRef, useState } from 'react';
import { parsearDMY } from '../../lib/fecha';
import { I } from '../Icons';

export type FechaInputProps = {
  /** ISO 'YYYY-MM-DD', o null si está vacío. */
  value: string | null;
  onChange: (iso: string | null) => void;
  /** ISO 'YYYY-MM-DD' — comparables como string sin pasar por Date. */
  min?: string;
  max?: string;
  id?: string;
  disabled?: boolean;
  /** Muestra un botón que abre el calendario nativo (opt-in). */
  calendario?: boolean;
};

// 'YYYY-MM-DD' → 'DD-MM-YYYY' sin pasar por Date (mismo motivo que fechaDMY
// en lib/fecha.ts: evita el salto de día por huso horario).
function isoATexto(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

// Inserta los guiones de la máscara mientras se teclea, a partir de los
// dígitos sueltos (backspace incluido: se recalcula entero cada vez).
function enmascarar(bruto: string): string {
  const digitos = bruto.replace(/\D/g, '').slice(0, 8);
  return [digitos.slice(0, 2), digitos.slice(2, 4), digitos.slice(4, 8)].filter(Boolean).join('-');
}

export function FechaInput({ value, onChange, min, max, id, disabled = false, calendario = false }: FechaInputProps) {
  const [texto, setTexto] = useState(() => isoATexto(value));
  const [error, setError] = useState<string | null>(null);
  const enfocado = useRef(false);
  const idError = useId();
  const nativo = useRef<HTMLInputElement>(null);

  // Resincroniza desde fuera (p.ej. el formulario padre se resetea) — pero
  // nunca mientras el campo está enfocado, para no pisarle a Elena lo que
  // está tecleando.
  useEffect(() => {
    if (!enfocado.current) setTexto(isoATexto(value));
  }, [value]);

  function manejarCambio(bruto: string) {
    setTexto(enmascarar(bruto));
    if (error) setError(null);
  }

  function abrirCalendario() {
    const el = nativo.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      // Navegadores sin showPicker(): el input nativo recibe el foco y el
      // usuario sigue pudiendo teclear en el campo de texto.
      el.focus();
    }
  }

  function elegirDelCalendario(iso: string) {
    if (!iso) return;
    setTexto(isoATexto(iso));
    setError(null);
    onChange(iso);
  }

  function manejarBlur() {
    enfocado.current = false;
    if (texto === '') {
      setError(null);
      onChange(null);
      return;
    }
    const iso = parsearDMY(texto);
    if (!iso) {
      setError('Fecha no válida. Usa DD-MM-YYYY.');
      return;
    }
    if (min !== undefined && iso < min) {
      setError(`No puede ser anterior a ${isoATexto(min)}.`);
      return;
    }
    if (max !== undefined && iso > max) {
      setError(`No puede ser posterior a ${isoATexto(max)}.`);
      return;
    }
    onChange(iso);
  }

  return (
    <span className="fecha-input-envoltorio">
      <span className={calendario ? 'fecha-input-fila fecha-input-fila--calendario' : undefined}>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="DD-MM-YYYY"
          maxLength={10}
          className={error ? 'fecha-input fecha-input--error' : 'fecha-input'}
          value={texto}
          disabled={disabled}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? idError : undefined}
          onFocus={() => {
            enfocado.current = true;
          }}
          onChange={(e) => manejarCambio(e.target.value)}
          onBlur={manejarBlur}
        />
        {calendario ? (
          <>
            <button
              type="button"
              className="fecha-input__calendario"
              onClick={abrirCalendario}
              disabled={disabled}
              aria-label="Abrir calendario"
            >
              {I.Calendario({ s: 20 })}
            </button>
            <input
              ref={nativo}
              type="date"
              className="fecha-input__nativo"
              tabIndex={-1}
              aria-hidden="true"
              value={value ?? ''}
              min={min}
              max={max}
              disabled={disabled}
              onChange={(e) => elegirDelCalendario(e.target.value)}
            />
          </>
        ) : null}
      </span>
      {error ? (
        <span id={idError} className="fecha-input__error" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
