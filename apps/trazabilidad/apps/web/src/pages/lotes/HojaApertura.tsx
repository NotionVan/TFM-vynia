// La hoja de «Marcar apertura» de un envase, compartida.
//
// Por qué existe: VYNIA-GESTION-PEDIDOS-153894762. Elena reportó que los
// lotes que aún no ha abierto «no aparecen en el listado, solo aparecen al
// buscarlos y ahí no me deja darle apertura». Lo segundo era cierto: la ficha
// de un lote encontrado por búsqueda solo mostraba datos, y la hoja de
// apertura vivía dentro de ListaLotes, atada a la lista cargada
// (`lotes.find(l => l.id === abriendoId)`), así que desde la búsqueda no
// había forma de llegar a ella.
//
// Se saca aquí para que la usen los dos sitios con la MISMA hoja, en vez de
// duplicar el formulario y que luego diverjan. Solo presentación: quien la
// usa sigue siendo dueño del estado y de la escritura (confirmarApertura en
// Lotes.tsx, que es el único camino que llama a abrir_lote).
import { Button, Field, FechaInput, Hoja } from '../../components/ui/index';
import { fechaDMY } from '../../lib/fecha';
import { normalizarNLote, type LoteAbrible } from './tipos';

export { estadoDeLasFechas, type LoteAbrible } from './tipos';

export type HojaAperturaProps = {
  lote: LoteAbrible | null;
  /** ISO 'YYYY-MM-DD'. */
  fecha: string;
  /** Hoy en ISO (Europe/Madrid): tope del selector, no se abre en el futuro. */
  hoy: string;
  ocupado: boolean;
  onCambiarFecha: (iso: string | null) => void;
  onCancelar: () => void;
  onConfirmar: (l: LoteAbrible) => void;
};

export function HojaApertura({
  lote,
  fecha,
  hoy,
  ocupado,
  onCambiarFecha,
  onCancelar,
  onConfirmar,
}: HojaAperturaProps) {
  return (
    <Hoja
      abierta={lote !== null}
      onCerrar={onCancelar}
      titulo="Marcar apertura"
      acciones={
        <>
          <Button variant="texto" size="s" disabled={ocupado} onClick={onCancelar}>
            Cancelar
          </Button>
          <Button
            variant="primario"
            size="s"
            cargando={ocupado}
            onClick={() => lote && onConfirmar(lote)}
          >
            Abrir
          </Button>
        </>
      }
    >
      {lote && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--e-4)' }}>
          <p style={{ margin: 0 }}>
            <strong>{lote.ingrediente}</strong> · lote <code>{normalizarNLote(lote.n_lote)}</code>
            {lote.caducidad && <> · caduca {fechaDMY(lote.caducidad)}</>}
          </p>
          <Field label="Fecha de apertura">
            <FechaInput value={fecha || null} onChange={onCambiarFecha} max={hoy} calendario />
          </Field>
        </div>
      )}
    </Hoja>
  );
}
