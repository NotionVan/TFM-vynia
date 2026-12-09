// Barra de acciones fija del detalle de Recetas (rediseño v2, fase 3) — mismo
// criterio que pages/recepciones/BarraAcciones.tsx (fase 2): un solo Button
// variant="primario" visible en cada estado, el resto secundario o texto.
// Callbacks puros: la lógica de guardar/validar/corregir/duplicar/descartar
// (flujo del PR #70) sigue entera en Recetas.tsx.
//
// A diferencia de Entradas (2 estados: borrador editable / confirmado
// solo-lectura), una receta tiene 3 combinaciones de botones visibles:
//   1. NO soloLectura (borrador nuevo o corrección en curso): Guardar
//      (secundario) + Validar receta/corrección (PRIMARIO) + Descartar/
//      Cancelar corrección (texto). «Duplicar receta» se ve SIEMPRE, en
//      los tres estados (ya lo hacía el original).
//   2. soloLectura sin corrección abierta: Corregir receta (PRIMARIO).
//   3. soloLectura con una corrección ya abierta: Abrir la corrección en
//      curso (PRIMARIO) — «Corregir receta» no se repite mientras ya hay una.
import { Button } from '../../components/ui/index';
import { I } from '../../components/Icons';

export type BarraAccionesRecetaProps = {
  soloLectura: boolean;
  esCorreccion: boolean;
  tieneCorreccionAbierta: boolean;
  ocupado: boolean;
  onGuardar: () => void;
  onValidar: () => void;
  onDescartar: () => void;
  onCorregir: () => void;
  onAbrirCorreccion: () => void;
  onDuplicar: () => void;
};

export function BarraAcciones({
  soloLectura,
  esCorreccion,
  tieneCorreccionAbierta,
  ocupado,
  onGuardar,
  onValidar,
  onDescartar,
  onCorregir,
  onAbrirCorreccion,
  onDuplicar,
}: BarraAccionesRecetaProps) {
  return (
    <div className="barra-acciones">
      {!soloLectura && (
        <>
          <Button variant="secundario" disabled={ocupado} onClick={onGuardar}>
            Guardar cambios
          </Button>
          <Button variant="primario" disabled={ocupado} onClick={onValidar} icono={I.Check({ s: 17 })}>
            {esCorreccion ? 'Validar corrección' : 'Validar receta'}
          </Button>
          <Button variant="texto" disabled={ocupado} onClick={onDescartar}>
            {esCorreccion ? 'Cancelar corrección' : 'Descartar'}
          </Button>
        </>
      )}
      {soloLectura &&
        (tieneCorreccionAbierta ? (
          <Button variant="primario" disabled={ocupado} onClick={onAbrirCorreccion}>
            Abrir la corrección en curso
          </Button>
        ) : (
          <Button variant="primario" disabled={ocupado} onClick={onCorregir}>
            Corregir receta
          </Button>
        ))}
      <Button variant="secundario" disabled={ocupado} onClick={onDuplicar}>
        Duplicar receta
      </Button>
    </div>
  );
}
