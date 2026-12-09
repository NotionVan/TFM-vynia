// Barra de acciones fija del detalle de Entradas (rediseño v2, fase 2).
// Un solo Button variant="primario": «Confirmar recepción» cuando el
// albarán es un borrador editable; en un albarán ya confirmado (solo
// lectura) la única acción es «Anular», que se pinta como peligro, no como
// primario — no hay "acción recomendada" para algo destructivo. Callbacks
// puros: la lógica de guardar/confirmar/descartar/anular sigue entera en
// Recepciones.tsx.
import { Button } from '../../components/ui/index';
import { I } from '../../components/Icons';

export type BarraAccionesProps = {
  soloLectura: boolean;
  ocupado: boolean;
  onGuardar: () => void;
  onConfirmar: () => void;
  onDescartar: () => void;
  onAnular: () => void;
};

export function BarraAcciones({ soloLectura, ocupado, onGuardar, onConfirmar, onDescartar, onAnular }: BarraAccionesProps) {
  return (
    <div className="barra-acciones">
      {soloLectura ? (
        <Button variant="peligro" disabled={ocupado} onClick={onAnular}>
          Anular este albarán
        </Button>
      ) : (
        <>
          <Button variant="secundario" disabled={ocupado} onClick={onGuardar}>
            Guardar cambios
          </Button>
          <Button variant="primario" disabled={ocupado} onClick={onConfirmar} icono={I.Check({ s: 17 })}>
            Confirmar recepción
          </Button>
          <Button variant="texto" disabled={ocupado} onClick={onDescartar}>
            Descartar
          </Button>
        </>
      )}
    </div>
  );
}
