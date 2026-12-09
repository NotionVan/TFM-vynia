// Tabla responsive genérica. Mide el ancho de SU PROPIO contenedor (no
// window.innerWidth): puede vivir dentro de un panel o una Hoja estrechos
// aunque la ventana del navegador sea ancha.
//
//   ≥1300px  — todas las columnas.
//   720-1300 — oculta las de prioridad 3; el contenedor gana overflow-x:auto
//              y una sombra sutil en el borde derecho mientras queda
//              contenido oculto por ese lado.
//   <720px   — fichas apiladas, rehechas aquí (no reutiliza la clase
//              .tabla-fichas ya existente en global.css): esa clase da estilo
//              a un <table> con <td data-etiqueta> estático, y esta Tabla es
//              genérica vía renderCelda + necesita hueco para filaAcciones,
//              que .tabla-fichas no contempla. Comprobado que hoy ninguna
//              pantalla usa esa clase (grep sin resultados), así que no hay
//              colisión ni regresión al no tocarla.
//
// Nunca vive dentro de un overflow:hidden "sin querer": Card (styles/shared.ts)
// dejó de imponerlo por defecto en esta misma fase, así que un <Tabla> dentro
// de un <Card> ya no lo hereda. Si una pantalla futura usa el modificador
// opt-in .card--recorta (global.css), no debe anidar una Tabla dentro.
import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

export type TablaAlineacion = 'izq' | 'centro' | 'der';

// Sin parámetro de tipo: la forma de una columna (clave/título/ancho…) no
// depende de T — quien tipa por fila es renderCelda, en TablaProps<T>.
export type TablaColumna = {
  clave: string;
  titulo: string;
  ancho?: string;
  alinear?: TablaAlineacion;
  /** 3 = se oculta primero (720-1300px). 1/2 = siempre visible en ese rango. */
  prioridad?: 1 | 2 | 3;
};

export type TablaProps<T> = {
  columnas: TablaColumna[];
  filas: T[];
  renderCelda: (fila: T, clave: string) => ReactNode;
  filaAcciones?: (fila: T) => ReactNode;
  clavePrimaria: (fila: T) => string | number;
};

const UMBRAL_ESTRECHO = 720;
const UMBRAL_ANCHO = 1300;

function alinearCss(a: TablaAlineacion | undefined): CSSProperties['textAlign'] {
  if (a === 'centro') return 'center';
  if (a === 'der') return 'right';
  return 'left';
}

export function Tabla<T,>({ columnas, filas, renderCelda, filaAcciones, clavePrimaria }: TablaProps<T>) {
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [ancho, setAncho] = useState(0);
  const [haySombra, setHaySombra] = useState(false);

  // Ancho del CONTENEDOR (clientWidth vía ResizeObserver), no de la ventana.
  useLayoutEffect(() => {
    const el = contenedorRef.current;
    if (!el) return;
    const medir = () => setAncho(el.clientWidth);
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const modo: 'ancho' | 'medio' | 'estrecho' =
    ancho === 0 ? 'ancho' : ancho < UMBRAL_ESTRECHO ? 'estrecho' : ancho < UMBRAL_ANCHO ? 'medio' : 'ancho';
  const columnasVisibles = modo === 'medio' ? columnas.filter((c) => c.prioridad !== 3) : columnas;

  // Sombra "hay más a la derecha": se recalcula al hacer scroll y cuando
  // cambian las columnas visibles (la medición inicial puede no necesitar
  // scroll y luego sí, o al revés, si el contenido cambia).
  useLayoutEffect(() => {
    if (modo !== 'medio') {
      setHaySombra(false);
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    const medir = () => setHaySombra(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    medir();
    el.addEventListener('scroll', medir, { passive: true });
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', medir);
      ro.disconnect();
    };
  }, [modo, columnasVisibles.length]);

  if (modo === 'estrecho') {
    return (
      <div className="tabla-tarjetas" ref={contenedorRef}>
        {filas.map((fila) => (
          <article className="tabla-tarjetas__item" key={clavePrimaria(fila)}>
            {columnas.map((col) => (
              <div className="tabla-tarjetas__campo" key={col.clave}>
                <span className="tabla-tarjetas__etiqueta">{col.titulo}</span>
                <span className="tabla-tarjetas__valor">{renderCelda(fila, col.clave)}</span>
              </div>
            ))}
            {filaAcciones ? <div className="tabla-tarjetas__acciones">{filaAcciones(fila)}</div> : null}
          </article>
        ))}
        {filas.length === 0 ? <p className="tabla__vacio">Sin datos.</p> : null}
      </div>
    );
  }

  return (
    <div className={haySombra ? 'tabla-contenedor tabla-contenedor--sombra' : 'tabla-contenedor'} ref={contenedorRef}>
      <div className="tabla-scroll" ref={scrollRef}>
        <table className="tabla">
          <thead>
            <tr>
              {columnasVisibles.map((col) => (
                <th key={col.clave} style={{ width: col.ancho, textAlign: alinearCss(col.alinear) }}>
                  {col.titulo}
                </th>
              ))}
              {filaAcciones ? <th aria-label="Acciones" /> : null}
            </tr>
          </thead>
          <tbody>
            {filas.map((fila) => (
              <tr key={clavePrimaria(fila)}>
                {columnasVisibles.map((col) => (
                  <td key={col.clave} style={{ textAlign: alinearCss(col.alinear) }}>
                    {renderCelda(fila, col.clave)}
                  </td>
                ))}
                {filaAcciones ? <td className="tabla__td-acciones">{filaAcciones(fila)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {filas.length === 0 ? <p className="tabla__vacio">Sin datos.</p> : null}
    </div>
  );
}
