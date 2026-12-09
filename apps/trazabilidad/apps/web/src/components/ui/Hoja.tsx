// Hoja inferior en móvil (<720px) / modal centrado en escritorio (≥720px).
// Overlay con el token --velo (global.css) — mismo rgba(27,28,57,0.35) que
// hoy va hardcodeado en Cierres.tsx, Recepciones.tsx, Recetas.tsx y
// LineasPendientes.tsx; esas pantallas lo adoptarán en una fase futura.
//
// Atrapa el foco (Tab no sale del diálogo), cierra con Escape y con click en
// el overlay, y se porta a document.body para no heredar ningún overflow o
// z-index de donde se monte.
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { I } from '../Icons';

export type HojaProps = {
  abierta: boolean;
  onCerrar: () => void;
  titulo: string;
  acciones?: ReactNode;
  children: ReactNode;
};

const SELECTOR_FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Hoja({ abierta, onCerrar, titulo, acciones, children }: HojaProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previoRef = useRef<HTMLElement | null>(null);
  const idTitulo = useId();
  // `onCerrar` fuera de las dependencias del efecto, en un ref que se mantiene
  // fresco: los llamantes lo pasan como arrow inline (`onCerrar={() => setPedir(null)}`),
  // así que cambia de identidad en CADA render. Con él en las dependencias, el
  // efecto se rehacía con cada tecla y volvía a robar el foco — el diálogo de
  // «crear proveedor» saltaba a la «x» tras la primera letra y un espacio o un
  // Enter lo cerraba (reporte de Elena, VYNIA-GESTION-PEDIDOS-1B).
  const cerrarRef = useRef(onCerrar);
  cerrarRef.current = onCerrar;

  useEffect(() => {
    if (!abierta) return;
    previoRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    // Foco inicial: se respeta el `autoFocus` del contenido si ya lo tomó, y si
    // no se busca dentro del contenido — nunca la «x» de cerrar, que es el
    // primer enfocable del panel porque la cabecera va antes.
    if (!panel?.contains(document.activeElement)) {
      const contenido = panel?.querySelector<HTMLElement>('.hoja-panel__contenido');
      const primero = contenido?.querySelector<HTMLElement>(SELECTOR_FOCUSABLE);
      (primero ?? panel)?.focus();
    }

    function manejarTecla(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        cerrarRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const focusables = Array.from(panel.querySelectorAll<HTMLElement>(SELECTOR_FOCUSABLE)).filter(
        (el) => el.offsetParent !== null,
      );
      const primeroF = focusables[0];
      const ultimo = focusables[focusables.length - 1];
      if (!primeroF || !ultimo) {
        e.preventDefault();
        return;
      }
      if (e.shiftKey && document.activeElement === primeroF) {
        e.preventDefault();
        ultimo.focus();
      } else if (!e.shiftKey && document.activeElement === ultimo) {
        e.preventDefault();
        primeroF.focus();
      }
    }

    document.addEventListener('keydown', manejarTecla);
    return () => {
      document.removeEventListener('keydown', manejarTecla);
      previoRef.current?.focus();
    };
  }, [abierta]);

  if (!abierta) return null;

  return createPortal(
    <div className="hoja-velo" onClick={onCerrar}>
      <div
        className="hoja-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={idTitulo}
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="hoja-panel__cabecera">
          <h2 id={idTitulo} className="hoja-panel__titulo">
            {titulo}
          </h2>
          <div className="hoja-panel__acciones">
            {acciones}
            <button type="button" className="hoja-panel__cerrar" onClick={onCerrar} aria-label="Cerrar">
              <I.Cerrar s={18} />
            </button>
          </div>
        </header>
        <div className="hoja-panel__contenido">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
