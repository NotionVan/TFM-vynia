// Versión de la app. `VERSION_ACTUAL` es el sello con el que se compiló este
// bundle (lo inyecta Vite). El servidor publica el mismo sello en /version.json;
// el hook de actualización compara `commit` para detectar despliegues nuevos.
export type SelloVersion = {
  version: string;
  commit: string;
  construido: string;
};

export const VERSION_ACTUAL: SelloVersion =
  typeof __SELLO_VERSION__ !== 'undefined'
    ? __SELLO_VERSION__
    : { version: '0.0.0', commit: 'dev', construido: '' };

// La etiqueta visible incluye el commit para que identifique el build concreto
// (el semver no se bumpea por despliegue; el commit sí cambia en cada deploy).
export const VERSION_ETIQUETA =
  VERSION_ACTUAL.commit && VERSION_ACTUAL.commit !== 'dev'
    ? `v${VERSION_ACTUAL.version} · ${VERSION_ACTUAL.commit}`
    : `v${VERSION_ACTUAL.version}`;

export function detalleVersion(sello: SelloVersion = VERSION_ACTUAL): string {
  const partes = [`v${sello.version}`, sello.commit];
  if (sello.construido) {
    const d = new Date(sello.construido);
    if (!Number.isNaN(d.getTime())) partes.push(d.toLocaleString('es-ES', { timeZone: 'Europe/Madrid' }));
  }
  return partes.join(' · ');
}
