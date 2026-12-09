// Presentación pura de las filas de chips de filtro del Catálogo. No lee ni
// escribe la URL ni el estado del componente: recibe ya calculado qué chips
// pintar, cuáles están activos y qué hacer al pulsarlos. La lógica (parseo de
// la URL, predicados, recuentos) vive en ./filtros.ts; la carga y las
// escrituras se quedan en Catalogo.tsx.
import { Button } from '../../components/ui/index';

export type ChipOpcion = {
  valor: string;
  etiqueta: string;
  /** Sin contador para el chip «Todos». */
  n?: number;
};

export type FilaFiltros = {
  /** Etiqueta corta antes de la fila (p. ej. «Alérgeno»), estilo de Field. */
  etiqueta?: string;
  chips: ChipOpcion[];
  /** Uno (segmentado) o varios (multiselección) valores activos. */
  activos: string[];
  onSeleccionar: (valor: string) => void;
};

export type BarraFiltrosProps = {
  filas: FilaFiltros[];
  hayFiltroActivo: boolean;
  onQuitarFiltros: () => void;
};

export function BarraFiltros({ filas, hayFiltroActivo, onQuitarFiltros }: BarraFiltrosProps) {
  return (
    <>
      {filas.map((fila, idx) => (
        <div className="filtros" key={fila.etiqueta ?? idx}>
          {fila.etiqueta && (
            <span className="campo__etiqueta filtros__etiqueta">{fila.etiqueta}</span>
          )}
          {fila.chips.map((chip) => {
            const activo = fila.activos.includes(chip.valor);
            return (
              <button
                key={chip.valor}
                type="button"
                className="chip-filtro"
                aria-pressed={activo}
                onClick={() => fila.onSeleccionar(chip.valor)}
              >
                {chip.etiqueta}
                {chip.n !== undefined && (
                  <>
                    {' '}
                    <span>{chip.n}</span>
                  </>
                )}
              </button>
            );
          })}
          {idx === filas.length - 1 && hayFiltroActivo && (
            <Button variant="texto" size="s" onClick={onQuitarFiltros}>
              Quitar filtros
            </Button>
          )}
        </div>
      ))}
    </>
  );
}
