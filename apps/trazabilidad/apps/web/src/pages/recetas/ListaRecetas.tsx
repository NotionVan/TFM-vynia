// Las tres listas del recetario (rediseño v2, fase 3): «PDFs sin receta», «En
// revisión» y «Validadas», unificadas en ListaAgrupada. Antes tenían tres
// tratamientos visuales distintos — tarjetas para los PDFs, filas de
// .lista-filas para «En revisión», Badge sueltos para «Validadas» — y esta
// pieza es la que lo deja consistente. Puramente presentacional: onAbrir y
// onCrearDesdePdf son las mismas funciones abrir()/crearDesdePdf() de
// Recetas.tsx, sin cambios.
//
// Van en DOS llamadas a ListaAgrupada, no en una: los PDFs son RecetaPdf y
// «En revisión»/«Validadas» son RecetaVigente — tipos distintos, y
// ListaAgrupada usa un único renderItem por llamada (un solo T por
// instancia). El wrapper de fuera solo da la separación entre ambas.
import { Badge } from '../../components/ui';
import { Button, ListaAgrupada } from '../../components/ui/index';
import { BRAND, ESTADO } from '../../constants/brand';
import type { TipoReceta } from '../../lib/rpcs';
import type { RecetaPdf, RecetaVigente } from './tipos';

export type ListaRecetasProps = {
  pdfsSinReceta: RecetaPdf[];
  borradores: RecetaVigente[];
  validadas: RecetaVigente[];
  seleccionadoId: string | null;
  ocupado: boolean;
  // Qué borrador (si alguno) es la corrección abierta de cada validada —
  // mismo Map que ya calculaba Recetas.tsx (correccionDe).
  correccionDe: Map<string, RecetaVigente>;
  onCrearDesdePdf: (pdfId: string, tipo: TipoReceta) => void;
  onAbrir: (r: RecetaVigente) => void;
};

function filaReceta(
  r: RecetaVigente,
  seleccionadoId: string | null,
  correccionDe: Map<string, RecetaVigente>,
  onAbrir: (r: RecetaVigente) => void,
) {
  const activo = seleccionadoId === r.id;
  const enCorreccion = correccionDe.has(r.id);
  const validada = r.validada_en !== null;
  const subtitulo = !validada
    ? `${r.tipo === 'intermedia' ? 'intermedia' : 'final'} · ${
        r.corrige_a ? 'corrección de la validada · para validar' : 'para validar'
      }`
    : r.tipo === 'intermedia'
      ? 'intermedia'
      : 'final';
  return (
    <button
      type="button"
      className={activo ? 'lista-albaranes__fila lista-albaranes__fila--activa' : 'lista-albaranes__fila'}
      onClick={() => onAbrir(r)}
    >
      <span className="lista-albaranes__texto">
        <strong>{r.nombre}</strong>
        <span className="lista-albaranes__fecha">{subtitulo}</span>
      </span>
      {validada && (
        <Badge color={enCorreccion ? BRAND.primario : ESTADO.exito}>{enCorreccion ? 'en corrección' : 'validada'}</Badge>
      )}
    </button>
  );
}

function filaPdf(p: RecetaPdf, ocupado: boolean, onCrearDesdePdf: (pdfId: string, tipo: TipoReceta) => void) {
  const nombre = p.extraccion?.extraccion?.receta?.nombre?.valor ?? 'PDF de receta';
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', width: '100%', flexWrap: 'wrap' }}>
      <strong>{nombre}</strong>
      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
        <Button variant="secundario" size="s" disabled={ocupado} onClick={() => onCrearDesdePdf(p.id, 'final')}>
          + crear (final)
        </Button>
        <Button variant="secundario" size="s" disabled={ocupado} onClick={() => onCrearDesdePdf(p.id, 'intermedia')}>
          + intermedia
        </Button>
      </div>
    </div>
  );
}

export function ListaRecetas({
  pdfsSinReceta,
  borradores,
  validadas,
  seleccionadoId,
  ocupado,
  correccionDe,
  onCrearDesdePdf,
  onAbrir,
}: ListaRecetasProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
      <ListaAgrupada
        grupos={[{ titulo: `PDFs sin receta · ${pdfsSinReceta.length}`, items: pdfsSinReceta }]}
        clave={(p) => p.id}
        renderItem={(p) => filaPdf(p, ocupado, onCrearDesdePdf)}
      />
      <ListaAgrupada
        grupos={[
          { titulo: `En revisión · ${borradores.length}`, items: borradores },
          { titulo: `Validadas · ${validadas.length}`, items: validadas },
        ]}
        clave={(r) => r.id}
        renderItem={(r) => filaReceta(r, seleccionadoId, correccionDe, onAbrir)}
      />
    </div>
  );
}
