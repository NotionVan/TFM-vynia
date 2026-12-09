// Lógica pura de la pestaña Incidencias (047). Sin React ni Supabase: se prueba
// con `node --test` (scripts/probar-cloro-incidencias.mjs).
//
// Petición de Elena (VYNIA-GESTION-PEDIDOS-23): registrar las incidencias del
// obrador con fecha, descripción, hora de resolución y si afectó a la apertura.

export type FilaIncidencia = {
  id: string;
  fecha: string; // ISO YYYY-MM-DD
  descripcion: string;
  hora_resolucion: string | null; // 'HH:MM:SS' | null = sin resolver
  afecto_apertura: boolean;
  registrado_en: string;
  corrige_a: string | null;
  motivo_correccion: string | null;
};

/**
 * La tabla es append-only: una corrección es una fila nueva que apunta a la
 * anterior. Vigente = aquella a la que nadie apunta (mismo criterio que
 * `vigentes()` de Controles).
 */
export function vigentes<T extends { id: string; corrige_a: string | null }>(regs: T[]): T[] {
  const corregidos = new Set(regs.map((r) => r.corrige_a).filter((x): x is string => !!x));
  return regs.filter((r) => !corregidos.has(r.id));
}

/** Más reciente primero: por día y, dentro del día, por hora de alta. */
export function ordenar<T extends { fecha: string; registrado_en: string }>(regs: T[]): T[] {
  return [...regs].sort((a, b) =>
    a.fecha !== b.fecha ? (a.fecha < b.fecha ? 1 : -1) : a.registrado_en < b.registrado_en ? 1 : a.registrado_en > b.registrado_en ? -1 : 0,
  );
}

/** La versión anterior de cada incidencia corregida, por id de la vigente. */
export function versionesPrevias<T extends { id: string; corrige_a: string | null }>(regs: T[]): Map<string, T> {
  const porId = new Map(regs.map((r) => [r.id, r]));
  const out = new Map<string, T>();
  for (const r of vigentes(regs)) {
    if (r.corrige_a) {
      const previo = porId.get(r.corrige_a);
      if (previo) out.set(r.id, previo);
    }
  }
  return out;
}

export function resumen(vig: Pick<FilaIncidencia, 'hora_resolucion' | 'afecto_apertura'>[]): {
  total: number;
  sinResolver: number;
  afectaronApertura: number;
} {
  return {
    total: vig.length,
    sinResolver: vig.filter((r) => !r.hora_resolucion).length,
    afectaronApertura: vig.filter((r) => r.afecto_apertura).length,
  };
}

export type DatosIncidencia = {
  descripcion: string;
  /** '' = elegir todavía. No hay valor por defecto: sí o no se dice. */
  afecto: '' | 'si' | 'no';
  hora: string; // 'HH:MM' o ''
};

/** Mensaje de error para el formulario, o null si se puede enviar. */
export function errorDeIncidencia(d: DatosIncidencia): string | null {
  if (d.descripcion.trim() === '') return 'Cuenta qué pasó.';
  if (d.descripcion.trim().length > 2000) return 'La descripción es demasiado larga (máximo 2000 caracteres).';
  if (d.afecto === '') return 'Di si la incidencia afectó a la apertura (sí o no).';
  if (d.hora.trim() !== '' && !/^\d{2}:\d{2}$/.test(d.hora.trim())) {
    return 'La hora de resolución no es válida. Escríbela así: 18:00.';
  }
  return null;
}
