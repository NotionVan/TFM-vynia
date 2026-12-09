// En móvil (<720px) Recetas y Producción apilan la lista ENCIMA del detalle:
// al tocar un elemento, el detalle aparecía más abajo sin que la pantalla se
// moviera, y su barra de acciones sticky (que no puede subir por encima del
// borde de su tarjeta) quedaba medio tapada por el pie de navegación — medido
// el 22-sep: «Duplicar receta» 21px bajo el pie hasta hacer scroll.
//
// Este hook devuelve un ref para un ancla dentro del detalle y, cuando cambia
// `clave` (el id de lo abierto), la lleva a la vista. En escritorio no hace
// nada: allí lista y detalle van en columnas y ya están a la vista.
import { useEffect, useRef } from 'react';

export function useVerEnMovil<T extends HTMLElement = HTMLDivElement>(clave: string | null | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!clave || !ref.current) return;
    if (!window.matchMedia('(max-width: 719.9px)').matches) return;
    ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [clave]);
  return ref;
}
