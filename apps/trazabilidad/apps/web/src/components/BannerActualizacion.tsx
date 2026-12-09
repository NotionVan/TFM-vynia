import { useEffect, useRef } from 'react';
import { useActualizacionDisponible } from '../hooks/useActualizacionDisponible';
import { BRAND, FUENTE, MARCA } from '../constants/brand';
import { I } from './Icons';

// Banner de actualización requerida: barra fija superior, gradiente de marca,
// no descartable (solo el botón «Actualizar», que recarga para servir el build
// nuevo). Reserva su altura vía --banner-h para que la cabecera sticky no quede
// tapada (ver global.css).
export function BannerActualizacion() {
  const { actualizacionDisponible } = useActualizacionDisponible();
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const raiz = document.documentElement;
    if (!actualizacionDisponible || !ref.current) {
      raiz.style.removeProperty('--banner-h');
      return;
    }
    const el = ref.current;
    const medir = () => raiz.style.setProperty('--banner-h', `${el.offsetHeight}px`);
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => {
      ro.disconnect();
      raiz.style.removeProperty('--banner-h');
    };
  }, [actualizacionDisponible]);

  if (!actualizacionDisponible) return null;

  return (
    <div
      ref={ref}
      role="alert"
      className="no-imprimir"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 5000,
        background: BRAND.secundario,
        color: '#fff',
        boxShadow: 'var(--sombra-2)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        flexWrap: 'wrap',
        padding: 'calc(0.7rem + env(safe-area-inset-top)) 1rem 0.7rem',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9, fontFamily: FUENTE.cuerpo }}>
        <span className="icon-pop" style={{ display: 'inline-flex' }}>
          {I.Alerta({ s: 20, c: '#fff' })}
        </span>
        <span style={{ fontWeight: 600 }}>
          Hay una versión nueva de {MARCA.producto}. Actualiza para seguir.
        </span>
      </span>
      <button
        type="button"
        className="btn-sec"
        onClick={() => window.location.reload()}
        style={{
          position: 'relative',
          overflow: 'hidden',
          background: '#fff',
          border: 'none',
          color: BRAND.secundario,
          minHeight: 40,
          borderRadius: 12,
          padding: '0.5rem 1.1rem',
          fontFamily: FUENTE.titulo,
          fontWeight: 700,
          fontSize: '0.9rem',
          letterSpacing: '0.04em',
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 7,
          flexShrink: 0,
        }}
      >
        {I.Recargar({ s: 17 })}
        Actualizar
      </button>
    </div>
  );
}
