// Una línea de receta (ingrediente o subreceta) como FICHA (rediseño v2, fase
// 3) — sustituye a la fila de <table> de la Recetas.tsx anterior, mismo
// patrón que LineaAlbaran.tsx (fase 2). Puramente presentacional: TODA la
// lógica (qué pasa al editar, sugerir, crear, quitar, y cómo se resuelve una
// subreceta corregida a su cabeza vigente) sigue en Recetas.tsx y llega aquí
// como props ya calculadas — este componente no toca Supabase ni ninguna RPC.
import { Button, Field, Select } from '../../components/ui/index';
import type { SelectOpcion } from '../../components/ui/index';
import type { Candidato } from '../../lib/rpcs';
import type { LineaRec, Simple } from './tipos';

export type LineaRecetaProps = {
  linea: LineaRec;
  soloLectura: boolean;
  ocupado: boolean;
  ingredientes: Simple[];
  intermedias: Simple[];
  // Precalculados por Recetas.tsx (necesitan intermediasTodas para resolver
  // una subreceta corregida a su cabeza vigente — ver cabezaInter en tipos.ts):
  // el id ya resuelto de esta línea (ingrediente_id, o la cabeza vigente de
  // subreceta_id), y el nombre a enseñar para ese id. Cadena vacía si la línea
  // todavía no está resuelta a nada.
  resuelta: string;
  nombreResuelto: string;
  onEditar: (campo: keyof LineaRec, valor: unknown) => void;
  onSugerirIngrediente: () => void;
  onElegirCandidato: (c: Candidato) => void;
  onCrearIngrediente: () => void;
  onQuitar: () => void;
};

// Segmento ingrediente/subreceta: no hay una pieza "control segmentado" en
// components/ui/ (solo Button/Field/Select/...), así que se conserva el
// mismo par de botones a medida que ya tenía la tabla original — mismo
// aspecto, ahora dentro de la ficha en vez de dentro de una <td>.
// minHeight 44 (no los 40 que tenía dentro de la <td> original): el mínimo
// táctil del resto de la app tras el rediseño — medido con medir.js contra
// esta misma pieza, que es justo lo que esta fase viene a corregir en vez de
// arrastrar (mismo criterio que ya aplicó LineaAlbaran.tsx en fase 2).
function segmentoBoton(activo: boolean, onClick: () => void, texto: string) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        border: 'none',
        borderRadius: 10,
        minHeight: 44,
        padding: '0.2rem 0.6rem',
        fontSize: '0.74rem',
        fontWeight: 700,
        cursor: 'pointer',
        background: activo ? 'var(--tinte)' : 'transparent',
        color: activo ? 'var(--marca)' : 'var(--texto-2)',
      }}
    >
      {texto}
    </button>
  );
}

export function LineaReceta({
  linea: l,
  soloLectura,
  ocupado,
  ingredientes,
  intermedias,
  resuelta,
  nombreResuelto,
  onEditar,
  onSugerirIngrediente,
  onElegirCandidato,
  onCrearIngrediente,
  onQuitar,
}: LineaRecetaProps) {
  const opcionesIngrediente: SelectOpcion[] = [
    { valor: '', etiqueta: '— sin resolver —' },
    ...ingredientes.map((i) => ({ valor: i.id, etiqueta: i.nombre })),
  ];
  const opcionesSubreceta: SelectOpcion[] = [
    { valor: '', etiqueta: '— intermedia —' },
    ...intermedias.map((i) => ({ valor: i.id, etiqueta: i.nombre })),
  ];

  return (
    <article className="ficha-linea">
      <div className="ficha-linea__cabecera">
        <h4 className="ficha-linea__titulo">
          {l.componente_texto || <em style={{ fontStyle: 'italic', fontWeight: 400 }}>línea manual</em>}
        </h4>
        {!soloLectura && (
          <Button variant="texto" onClick={onQuitar}>
            Quitar
          </Button>
        )}
      </div>

      {resuelta && <p className="ficha-linea__nota" style={{ color: 'var(--ok)' }}>→ {nombreResuelto}</p>}

      {!soloLectura && l.modo === 'ingrediente' && !l.ingrediente_id && l.componente_texto && (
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

      <div className="ficha-linea__fila ficha-linea__campos">
        <div className="ficha-linea__campo ficha-linea__campo--ancho">
          <Field label="Ingrediente o Subreceta">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {!soloLectura && (
                <div
                  style={{
                    display: 'flex',
                    gap: 2,
                    background: 'var(--neutro-bg)',
                    borderRadius: 10,
                    padding: 2,
                    width: 'fit-content',
                  }}
                >
                  {segmentoBoton(l.modo === 'ingrediente', () => onEditar('modo', 'ingrediente'), 'ingrediente')}
                  {segmentoBoton(l.modo === 'subreceta', () => onEditar('modo', 'subreceta'), 'subreceta')}
                </div>
              )}
              {l.modo === 'ingrediente' ? (
                <Select
                  value={l.ingrediente_id}
                  onChange={(v) => onEditar('ingrediente_id', v)}
                  opciones={opcionesIngrediente}
                  disabled={soloLectura}
                />
              ) : (
                // `resuelta` YA es "l.subreceta_id ? cabezaInter(l.subreceta_id) : ''"
                // en esta rama (así la calcula Recetas.tsx) — el valor que hay que
                // mostrar seleccionado es ese, la cabeza vigente, no el id crudo
                // guardado (que puede apuntar a una versión ya corregida).
                <Select
                  value={resuelta}
                  onChange={(v) => onEditar('subreceta_id', v)}
                  opciones={opcionesSubreceta}
                  disabled={soloLectura}
                />
              )}
            </div>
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
    </article>
  );
}
