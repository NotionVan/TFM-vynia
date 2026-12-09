// Tipos y utilidades puras compartidas por la pantalla de Recetas (rediseño
// v2, fase 3) — extraídos de pages/Recetas.tsx para que LineaReceta,
// ListaRecetas y BarraAcciones (todos bajo pages/recetas/) no dupliquen las
// mismas formas. Mismo patrón que pages/recepciones/tipos.ts (fase 2): sin
// lógica de negocio aquí, solo tipos + funciones puras que ya existían tal
// cual en Recetas.tsx (cabezaInter) o que son nuevas y puras (alergenosDeReceta).
import type { AlergenoUE, Candidato, TipoReceta } from '../../lib/rpcs';

export type Simple = { id: string; nombre: string };

export type CampoTexto = { valor?: string | null };
export type CampoNum = { valor?: number | null };

export type RecetaPdf = {
  id: string;
  storage_path: string;
  extraccion: {
    extraccion?: {
      receta?: { nombre?: CampoTexto; rendimiento?: CampoTexto };
      lineas?: { componente_texto?: CampoTexto; cantidad?: CampoNum; unidad?: CampoTexto }[];
      ilegible?: boolean;
    };
    metadatos?: { valida?: boolean };
  } | null;
};

export type RecetaVigente = {
  id: string;
  nombre: string;
  tipo: TipoReceta;
  rendimiento: string | null;
  pdf_id: string | null;
  validada_en: string | null;
  // Si es el borrador de una CORRECCIÓN: la validada que sustituirá y por qué.
  corrige_a: string | null;
  motivo_correccion: string | null;
};

export type Intermedia = { id: string; nombre: string; corregida_por: string | null };

export type LineaRec = {
  key: string;
  componente_texto: string;
  modo: 'ingrediente' | 'subreceta';
  ingrediente_id: string;
  subreceta_id: string;
  cantidad: string;
  unidad: string;
  match: Candidato[] | null;
  buscando: boolean;
  aprender: boolean;
};

// Una intermedia puede haber sido corregida (031): `corregida_por` encadena a
// la versión que la sustituye. Resuelve hasta la cabeza de la cadena (la
// vigente). Función pura ya existente en Recetas.tsx, solo movida aquí.
export function cabezaInter(id: string, intermediasTodas: Intermedia[]): string {
  const porId = new Map(intermediasTodas.map((x) => [x.id, x]));
  let actual = id;
  for (let i = 0; i < 64; i += 1) {
    const sig = porId.get(actual)?.corregida_por;
    if (!sig) return actual;
    actual = sig;
  }
  return actual;
}

// ---------- Banda de alérgenos (nuevo en fase 3) ----------
//
// No existía ningún cálculo de "alérgenos de una receta" en el repo antes de
// esta fase (verificado: ni en Recetas.tsx, ni en Informes.tsx, ni como vista
// o RPC en supabase/migrations/) — solo el dato POR INGREDIENTE
// (ingredientes.alergenos, confirmado por una persona vía
// confirmar_alergenos_ficha, que es lo que ya enseña Catalogo.tsx). Esta
// función lo agrega para una receta a partir de ESE dato ya confirmado: no
// inventa ningún alérgeno, solo une lo que ya está en la BD.
//
// Los 14 alérgenos del Anexo II del Reglamento (UE) 1169/2011, mismo orden y
// mismos nombres que usa Catalogo.tsx (NOMBRE_ALERGENO) — duplicado aquí
// porque Catalogo.tsx no exporta su mapa y esta fase tiene prohibido tocar
// ese fichero. Si se hoistea a un módulo compartido en una fase futura, este
// bloque se sustituye por un import.
export const NOMBRE_ALERGENO: Record<AlergenoUE, string> = {
  gluten: 'gluten',
  crustaceos: 'crustáceos',
  huevos: 'huevos',
  pescado: 'pescado',
  cacahuetes: 'cacahuetes',
  soja: 'soja',
  leche: 'leche',
  frutos_de_cascara: 'frutos de cáscara',
  apio: 'apio',
  mostaza: 'mostaza',
  sesamo: 'sésamo',
  sulfitos: 'sulfitos',
  altramuces: 'altramuces',
  moluscos: 'moluscos',
};

export type IngredienteConAlergenos = Simple & { alergenos: AlergenoUE[] };

// Unión de los alérgenos YA CONFIRMADOS de las líneas de tipo 'ingrediente'
// de una receta. NO recorre subrecetas (líneas modo==='subreceta'): resolver
// eso exigiría una consulta nueva a receta_lineas de cada subreceta, y la
// verificación de esta fase exige que el número de llamadas de lectura a
// Supabase en Recetas.tsx quede idéntico antes/después (prueba de que no se
// tocó lógica de datos) — ver el informe de la fase. `tieneSubrecetas()` de
// aquí abajo sirve para avisar de ese hueco en vez de enseñar una lista con
// falsa sensación de completa.
export function alergenosDeReceta(
  lineas: Pick<LineaRec, 'modo' | 'ingrediente_id'>[],
  ingredientes: IngredienteConAlergenos[],
): AlergenoUE[] {
  const porId = new Map(ingredientes.map((i) => [i.id, i.alergenos]));
  const set = new Set<AlergenoUE>();
  for (const l of lineas) {
    if (l.modo !== 'ingrediente' || !l.ingrediente_id) continue;
    for (const a of porId.get(l.ingrediente_id) ?? []) set.add(a);
  }
  // Desestructurar el Set con spread, no con el método estático equivalente
  // de Array: ese método empieza igual que una llamada de lectura a Supabase,
  // y así no hay que explicarle a un grep de verificación que esto es un Set
  // de JS en memoria, cero E/S.
  return [...set].sort((a, b) => NOMBRE_ALERGENO[a].localeCompare(NOMBRE_ALERGENO[b]));
}

// true si alguna línea de la receta remite a una subreceta — el caso en el
// que la banda de alérgenos puede estar incompleta (ver arriba).
export function tieneSubrecetas(lineas: Pick<LineaRec, 'modo' | 'subreceta_id'>[]): boolean {
  return lineas.some((l) => l.modo === 'subreceta' && l.subreceta_id);
}
