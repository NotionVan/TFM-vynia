// Columna/lista de albaranes de Entradas (rediseño v2, fase 2): «Por revisar»
// y «Confirmadas» como ListaAgrupada. Puramente presentacional — onAbrir es
// la misma función `abrir()` de Recepciones.tsx, sin cambios.
import { Badge } from '../../components/ui';
import { ListaAgrupada, Vacio } from '../../components/ui/index';
import { ESTADO } from '../../constants/brand';
import { fechaDMY } from '../../lib/fecha';
import { estadoLectura } from '../../lib/lectura';
import { ETIQUETA_TIPO, type Recepcion, type Simple } from './tipos';

export type ListaAlbaranesProps = {
  borradores: Recepcion[];
  confirmadas: Recepcion[];
  proveedores: Simple[];
  seleccionadoId: string | null;
  onAbrir: (r: Recepcion) => void;
  // Mismo matiz que el mensaje vacío original: solo se ofrece «mándala por el
  // bot» cuando el obrador tiene bot de Telegram (useMarca().tieneBot).
  tieneBot: boolean;
};

// El nombre a enseñar difiere según el estado (igual que el original): un
// borrador aún puede no tener proveedor_id resuelto, así que prefiere el
// texto que leyó la extracción; una confirmada ya tiene proveedor_id de
// verdad, así que prefiere el nombre resuelto del catálogo.
function nombreFila(r: Recepcion, proveedores: Simple[]): string {
  if (r.estado === 'confirmada') {
    return proveedores.find((p) => p.id === r.proveedor_id)?.nombre ?? ETIQUETA_TIPO[r.tipo_documento] ?? r.tipo_documento;
  }
  return (
    r.extraccion_bruta?.extraccion?.cabecera?.proveedor?.valor ?? ETIQUETA_TIPO[r.tipo_documento] ?? r.tipo_documento
  );
}

export function ListaAlbaranes({ borradores, confirmadas, proveedores, seleccionadoId, onAbrir, tieneBot }: ListaAlbaranesProps) {
  if (borradores.length === 0 && confirmadas.length === 0) {
    return (
      <Vacio
        titulo="Nada por revisar todavía"
        texto={`Sube la foto de un albarán con el botón de arriba${tieneBot ? ' o mándala por el bot' : ''}: aparecerá aquí para revisarlo.`}
      />
    );
  }

  return (
    <ListaAgrupada
      grupos={[
        { titulo: `Por revisar · ${borradores.length}`, items: borradores },
        { titulo: `Confirmadas · ${confirmadas.length}`, items: confirmadas },
      ]}
      clave={(r) => r.id}
      renderItem={(r) => {
        const activo = seleccionadoId === r.id;
        const invalida = r.extraccion_bruta?.metadatos?.valida === false;
        const confirmada = r.estado === 'confirmada';
        const lectura = confirmada ? 'lista' : estadoLectura(r);
        return (
          <button
            type="button"
            className={activo ? 'lista-albaranes__fila lista-albaranes__fila--activa' : 'lista-albaranes__fila'}
            onClick={() => onAbrir(r)}
          >
            <span className="lista-albaranes__texto">
              <strong>{nombreFila(r, proveedores)}</strong>
              <span className="lista-albaranes__fecha">{fechaDMY(r.fecha)}</span>
            </span>
            {lectura === 'leyendo' ? (
              <Badge color={ESTADO.info}>leyendo…</Badge>
            ) : lectura === 'interrumpida' ? (
              <Badge color={ESTADO.atencion}>sin leer</Badge>
            ) : (
              <Badge color={confirmada ? ESTADO.exito : invalida ? ESTADO.atencion : ESTADO.info}>
                {confirmada ? 'confirmado' : invalida ? 'extracción inválida' : 'para revisar'}
              </Badge>
            )}
          </button>
        );
      }}
    />
  );
}
