// Una línea de albarán como FICHA (rediseño v2, fase 2) — sustituye a la fila
// de <table> de la Recepciones.tsx anterior. Puramente presentacional: TODA
// la lógica (qué pasa al editar, sugerir, crear, quitar) sigue en
// Recepciones.tsx y llega aquí como callbacks — este componente no toca
// Supabase ni ninguna RPC.
import { Button, Field, FechaInput, Select } from '../../components/ui/index';
import type { SelectOpcion } from '../../components/ui/index';
import type { Candidato } from '../../lib/rpcs';
import { dudoso, type LineaBuffer, type Simple } from './tipos';

export type LineaAlbaranProps = {
  linea: LineaBuffer;
  soloLectura: boolean;
  ocupado: boolean;
  ingredientes: Simple[];
  // true si esta es la ÚNICA línea que quedaría en el albarán tras quitarla
  // (mismo criterio que el original: `lineas.length <= 1`) — determina si se
  // puede quitar sin más o si hay que anular/descartar el albarán entero.
  esUltimaRestante: boolean;
  /** Aviso sobre la caducidad tecleada que NO bloquea confirmar (hoy solo
   * uno: cae antes de la fecha de entrada del albarán). Lo calcula
   * Recepciones.tsx, que es quien tiene la fecha de la recepción. */
  avisoCaducidad?: string | null;
  onEditar: (campo: keyof LineaBuffer, valor: string) => void;
  onSugerirIngrediente: () => void;
  onElegirCandidato: (c: Candidato) => void;
  onCrearIngrediente: () => void;
  onQuitar: () => void;
};

export function LineaAlbaran({
  linea: l,
  soloLectura,
  ocupado,
  ingredientes,
  esUltimaRestante,
  avisoCaducidad = null,
  onEditar,
  onSugerirIngrediente,
  onElegirCandidato,
  onCrearIngrediente,
  onQuitar,
}: LineaAlbaranProps) {
  // Mismo criterio que el original (necesitaRevision de la tabla): sin
  // ingrediente resuelto o sin nº de lote, esta línea no puede confirmarse
  // todavía — un aviso en la propia ficha, no solo en los campos rojos.
  const necesitaRevision = !l.ingrediente_id || !l.n_lote.trim();
  const nombreIngredienteElegido = ingredientes.find((i) => i.id === l.ingrediente_id)?.nombre ?? '';
  // "— sin resolver —" como opción real y seleccionable (no como placeholder
  // de Select): el original permitía volver a dejar la línea sin resolver
  // eligiéndolo del desplegable, y un placeholder de Select no es alcanzable
  // una vez se ha elegido otra cosa.
  const opcionesIngrediente: SelectOpcion[] = [
    { valor: '', etiqueta: '— sin resolver —' },
    ...ingredientes.map((i) => ({ valor: i.id, etiqueta: i.nombre })),
  ];
  const puedeQuitar = !ocupado && (l.nueva || !esUltimaRestante);
  const tituloQuitar = l.nueva
    ? 'Quitar esta línea (aún no está guardada)'
    : !esUltimaRestante
      ? 'Quitar este producto del albarán'
      : soloLectura
        ? 'Es el único producto del albarán: si el albarán no vale, anúlalo entero'
        : 'Es el único producto del albarán: si no vale, descártalo entero';
  const ayudaAprendizaje =
    l.aprender && l.ingrediente_id
      ? `aprende «${l.descripcion_original.slice(0, 18)}…» → ${nombreIngredienteElegido}`
      : undefined;

  return (
    <article className={necesitaRevision ? 'ficha-linea ficha-linea--revisar' : 'ficha-linea'}>
      <div className="ficha-linea__cabecera">
        {l.manual && !soloLectura ? (
          <input
            type="text"
            className="ficha-linea__titulo-input"
            value={l.descripcion_original}
            onChange={(e) => onEditar('descripcion_original', e.target.value)}
            placeholder="p. ej. «Azúcar 1 kg»"
            aria-label="Texto del documento (línea añadida a mano)"
          />
        ) : (
          <h4 className="ficha-linea__titulo">{l.descripcion_original || 'Sin descripción'}</h4>
        )}
        <span title={tituloQuitar}>
          {/* size="m" (44px, el por defecto): Button.tsx documenta size="s"
              (36px) como pensado SOLO para vivir dentro de una fila de Tabla
              — esta ficha no lo es, así que usarlo aquí habría reintroducido
              el propio problema de táctiles <44px que arregla esta fase. */}
          <Button variant="texto" disabled={!puedeQuitar} onClick={onQuitar}>
            Quitar
          </Button>
        </span>
      </div>
      {l.manual && <p className="ficha-linea__nota">añadida a mano</p>}

      {!l.ingrediente_id && !soloLectura && (
        <div className="ficha-linea__sugerencias">
          <Button variant="secundario" cargando={l.buscando} onClick={onSugerirIngrediente}>
            sugerir ingrediente
          </Button>
          {l.match?.length === 0 && <span className="ficha-linea__nota">sin parecido</span>}
          <Button variant="secundario" disabled={ocupado} onClick={onCrearIngrediente}>
            + crear
          </Button>
          {l.match?.map((c) => (
            <button key={c.entidad_id} type="button" className="chip-candidato" onClick={() => onElegirCandidato(c)}>
              {c.nombre} <em>{c.score.toFixed(2)}</em>
            </button>
          ))}
        </div>
      )}

      <div className="ficha-linea__campos">
        <div className="ficha-linea__fila">
          <div className="ficha-linea__campo ficha-linea__campo--ancho">
            <Field label="Ingrediente" {...(ayudaAprendizaje !== undefined ? { ayuda: ayudaAprendizaje } : {})}>
              <Select
                value={l.ingrediente_id}
                onChange={(v) => onEditar('ingrediente_id', v)}
                opciones={opcionesIngrediente}
                disabled={soloLectura}
              />
            </Field>
          </div>
          <div className="ficha-linea__campo ficha-linea__campo--media">
            <Field label="Nº de lote" dudoso={dudoso(l.confianza?.numero_lote)}>
              <input
                type="text"
                className="input-nativo"
                value={l.n_lote}
                disabled={soloLectura}
                onChange={(e) => onEditar('n_lote', e.target.value)}
                placeholder="lote"
              />
            </Field>
          </div>
        </div>

        <div className="ficha-linea__fila">
          <div className="ficha-linea__campo ficha-linea__campo--media">
            <Field
              label="Caducidad"
              dudoso={dudoso(l.confianza?.caducidad) || avisoCaducidad !== null}
              {...(avisoCaducidad !== null ? { aviso: avisoCaducidad } : {})}
            >
              <FechaInput value={l.caducidad || null} onChange={(iso) => onEditar('caducidad', iso ?? '')} disabled={soloLectura} />
            </Field>
          </div>
          <div className="ficha-linea__campo ficha-linea__campo--estrecho">
            <Field label="Cantidad">
              <input
                type="number"
                step="0.001"
                className="input-nativo"
                value={l.cantidad}
                disabled={soloLectura}
                onChange={(e) => onEditar('cantidad', e.target.value)}
              />
            </Field>
          </div>
          <div className="ficha-linea__campo ficha-linea__campo--estrecho">
            <Field label="Unidad">
              <input
                type="text"
                className="input-nativo"
                value={l.unidad}
                disabled={soloLectura}
                onChange={(e) => onEditar('unidad', e.target.value)}
                placeholder="ud"
              />
            </Field>
          </div>
        </div>
      </div>
    </article>
  );
}
