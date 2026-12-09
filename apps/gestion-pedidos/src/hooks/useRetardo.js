import { useState, useEffect } from "react";

/**
 * Devuelve `true` solo cuando `activo` lleva encendido más de `ms`.
 *
 * Para qué: un indicador de carga que aparece y desaparece en 80 ms se percibe
 * como un parpadeo —peor que no mostrar nada—. Con la caché SWR del cliente,
 * buena parte de las recargas de esta app son justo así de rápidas. Este
 * retardo hace que el indicador salga únicamente cuando la espera es real.
 *
 * El corte de 150 ms es el umbral habitual por debajo del cual una respuesta se
 * percibe como instantánea.
 */
export default function useRetardo(activo, ms = 150) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!activo) {
      setVisible(false);
      return;
    }
    const t = setTimeout(() => setVisible(true), ms);
    return () => clearTimeout(t);
  }, [activo, ms]);

  return visible;
}
