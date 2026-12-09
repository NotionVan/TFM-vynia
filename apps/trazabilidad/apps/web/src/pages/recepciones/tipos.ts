// Tipos y constantes compartidas por la pantalla de Entradas (rediseño v2,
// fase 2) — extraídos de pages/Recepciones.tsx para que LineaAlbaran,
// ListaAlbaranes y BarraAcciones (todos bajo pages/recepciones/) no dupliquen
// las mismas formas. Sin lógica aquí: solo tipos + dos utilidades puras que ya
// existían tal cual en Recepciones.tsx (ETIQUETA_TIPO, dudoso, UMBRAL_CRITICO).
import type { Candidato } from '../../lib/rpcs';

export type Simple = { id: string; nombre: string };

export type ExtraccionSobre = {
  extraccion?: {
    ilegible?: boolean;
    motivo_ilegible?: string | null;
    cabecera?: { proveedor?: { valor?: string | null } };
    // Lo que el modelo vio y no supo encajar. Cuando rechaza el documento por
    // `tipo_incorrecto` suele dejar aquí la frase que lo explica («… no es un
    // albarán de proveedor»), y hasta ahora la pantalla la tiraba.
    campos_no_reconocidos?: { texto?: string | null; zona?: string | null }[] | null;
  };
  metadatos?: { modelo?: string; valida?: boolean; intentos?: number };
};

// Flujo Mercadona (T65): el borrador no tiene una foto, tiene VARIAS —el
// ticket y una etiqueta por producto— y viven en `recepcion_fotos`, no en
// `recepciones.foto_path`.
export type FotoBorrador = { id: string; tipo: 'ticket' | 'etiqueta'; url: string | null };

export type Recepcion = {
  id: string;
  tenant_id: string;
  tipo_documento: string;
  estado: 'borrador' | 'confirmada' | 'descartada';
  fecha: string | null;
  proveedor_id: string | null;
  check_etiquetado_sg: boolean | null;
  temperatura_estado: 'no_aplica' | 'pendiente' | 'registrada';
  temperatura_rango: string | null;
  foto_path: string | null;
  extraccion_bruta: ExtraccionSobre | null;
  creado_en: string;
};

export type LineaBuffer = {
  id: string;
  descripcion_original: string;
  ingrediente_id: string;
  n_lote: string;
  caducidad: string;
  cantidad: string;
  unidad: string;
  confianza: Record<string, number | null> | null;
  aprender: boolean;
  match: Candidato[] | null;
  buscando: boolean;
  // Línea añadida a mano con «+ Añadir producto». `nueva`: aún no existe en la
  // BD (se inserta al guardar). `manual`: la puso una persona, no la leyó el
  // modelo (`extraido.origen = 'manual'` en BD); su texto del documento se
  // puede editar, el de las líneas leídas no (es lo que dice el papel).
  nueva: boolean;
  manual: boolean;
};

export const UMBRAL_CRITICO = 0.9;

// El tipo en lenguaje de obrador: en la lista salía el nombre del enum
// («ticket_mercadona»), que no es de nadie.
export const ETIQUETA_TIPO: Record<string, string> = {
  albaran: 'Albarán',
  ticket_mercadona: 'Ticket de Mercadona',
};

// Un valor extraído es dudoso si su confianza (lote/caducidad) queda bajo umbral.
export function dudoso(conf: number | null | undefined): boolean {
  return conf != null && conf < UMBRAL_CRITICO;
}

// El motivo por el que la app no pudo leer el documento, en lenguaje de
// obrador. Misma razón que ETIQUETA_TIPO: el nombre del enum
// («tipo_incorrecto») no es de nadie, y la pantalla lo soltaba entre
// paréntesis — es lo que vio Elena al subir un ticket de Mercadona como
// albarán (VYNIA-GESTION-PEDIDOS-1F). `tipo_incorrecto` no es «no se pudo
// leer»: la app SÍ leyó el documento y lo que dice es que no es un albarán.
export const MOTIVO_ILEGIBLE: Record<string, string> = {
  tipo_incorrecto: 'Este documento no parece un albarán de proveedor.',
  borrosa: 'La foto ha salido borrosa.',
  recortada: 'La foto está recortada: falta parte del documento.',
  iluminacion: 'La foto tiene demasiado brillo o demasiada sombra.',
  otro: 'La app no ha podido leer este documento.',
};

// La frase que explica el rechazo, si el modelo dejó alguna. Se devuelve tal
// cual (la escribe el modelo, en español) y recortada, para que quepa en un
// aviso sin convertirse en un volcado.
export function explicacionRechazo(sobre: ExtraccionSobre | null | undefined): string | null {
  const campos = sobre?.extraccion?.campos_no_reconocidos;
  if (!Array.isArray(campos)) return null;
  for (const c of campos) {
    const t = typeof c?.texto === 'string' ? c.texto.trim() : '';
    if (t !== '') return t.length > 160 ? `${t.slice(0, 160)}…` : t;
  }
  return null;
}
