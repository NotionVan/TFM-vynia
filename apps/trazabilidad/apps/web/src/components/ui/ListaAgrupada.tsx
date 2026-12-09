// Lista agrupada estilo iOS/Apple (secciones con título en mayúscula fuera
// del bloque, filas separadas por una línea fina dentro de UN bloque sólido)
// pero con los radios y bordes de Pedidos (--r-l, --linea-suave).
import type { ReactNode } from 'react';

export type ListaAgrupadaGrupo<T> = {
  titulo: string;
  items: T[];
  /** Contenido opcional a la derecha del título (p.ej. un recuento extra:
   * «4 lotes · 1 abierto»). Cambio retrocompatible: los usos existentes no
   * lo pasan y siguen pintando solo el título. */
  extra?: ReactNode;
};

export type ListaAgrupadaProps<T> = {
  grupos: ListaAgrupadaGrupo<T>[];
  renderItem: (item: T) => ReactNode;
  clave: (item: T) => string | number;
};

export function ListaAgrupada<T,>({ grupos, renderItem, clave }: ListaAgrupadaProps<T>) {
  return (
    <div className="lista-agrupada">
      {grupos.map((grupo) => (
        <section className="lista-agrupada__grupo" key={grupo.titulo}>
          {grupo.extra ? (
            <div className="lista-agrupada__cabecera">
              <h3 className="lista-agrupada__titulo">{grupo.titulo}</h3>
              <span className="lista-agrupada__extra">{grupo.extra}</span>
            </div>
          ) : (
            <h3 className="lista-agrupada__titulo">{grupo.titulo}</h3>
          )}
          <div className="lista-agrupada__bloque">
            {grupo.items.map((item) => (
              <div className="lista-agrupada__fila" key={clave(item)}>
                {renderItem(item)}
              </div>
            ))}
            {grupo.items.length === 0 ? (
              <div className="lista-agrupada__fila lista-agrupada__fila--vacia">Sin elementos.</div>
            ) : null}
          </div>
        </section>
      ))}
    </div>
  );
}
