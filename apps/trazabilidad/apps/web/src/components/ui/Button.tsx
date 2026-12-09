// Botón único del lenguaje visual nuevo (rediseño v2, fase 1): 4 variantes ×
// 2 tamaños, todo por clase CSS (global.css) — a diferencia de
// btnPrimarioStyle/btnSecundarioStyle/btnTextoStyle de styles/shared.ts
// (@deprecated, ver su cabecera), que son estilo inline.
import type { MouseEventHandler, ReactNode } from 'react';

export type BotonVariante = 'primario' | 'secundario' | 'texto' | 'peligro';
export type BotonTamano = 'm' | 's';

export type ButtonProps = {
  variant: BotonVariante;
  /** 's' = 36px, pensado solo para vivir dentro de una fila de Tabla. Por
   * defecto 'm' = 44px, el mínimo táctil del resto de la app. */
  size?: BotonTamano;
  icono?: ReactNode;
  /** Mientras es true: deshabilita el botón, pone aria-busy y sustituye el
   * icono por un spinner. El giro para en cuanto vuelve a false — no es la
   * animación-en-bucle-siempre que se pidió evitar (esa era la del antiguo
   * .btn-shine en reposo). */
  cargando?: boolean;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  children: ReactNode;
};

export function Button({
  variant,
  size = 'm',
  icono,
  cargando = false,
  type = 'button',
  disabled = false,
  onClick,
  children,
}: ButtonProps) {
  const clases = ['btn', `btn--${variant}`, size === 's' ? 'btn--s' : null].filter(Boolean).join(' ');
  return (
    <button
      type={type}
      className={clases}
      disabled={disabled || cargando}
      aria-busy={cargando ? true : undefined}
      onClick={onClick}
    >
      {cargando ? <span className="btn__spinner" aria-hidden="true" /> : icono}
      {children}
    </button>
  );
}
