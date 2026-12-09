// Árbol de trazabilidad de una producción (contrato de trazabilidad_produccion,
// docs/contrato-motor-trazabilidad.md). Toda hoja es lote o hueco con motivo —
// los huecos se muestran SIEMPRE, jamás se ocultan (T03 principio 3).
import type { ArbolProduccion, NodoArbol, NodoFaltante, NodoLote } from '../lib/rpcs';
import { ESTADO } from '../constants/brand';
import { mutedTextStyle } from '../styles/shared';
import { fechaDMY } from '../lib/fecha';
import { textoApertura } from '../pages/lotes/tipos';
import { Badge, Card } from './ui';
import { I } from './Icons';

const MOTIVO_TEXTO: Record<NodoFaltante['motivo'], string> = {
  sin_receta: 'Sin receta asignada (asigna la receta a esta producción)',
  receta_no_validada: 'Receta sin validar: no se expande hasta validarla',
  sin_lote: 'Sin lote abierto ese día',
  requiere_override: 'Dos lotes convivieron ese día: hay que declarar cuál se usó',
  sin_elaboracion: 'Sin elaboración registrada anterior a ese día',
  linea_sin_resolver: 'Línea de receta sin resolver',
  produccion_sin_registrar: 'Producción sin registrar',
};

function fecha(d: string | null): string {
  return fechaDMY(d);
}

function Lote({ nodo }: { nodo: NodoLote }) {
  return (
    <li className="nodo">
      <strong>{nodo.ingrediente}</strong> · lote <code>{nodo.n_lote}</code>{' '}
      {nodo.origen === 'override' && <Badge color={ESTADO.info}>declarado a mano</Badge>}{' '}
      {nodo.fuera_de_vigencia && <Badge color={ESTADO.atencion}>asignado fuera de vigencia</Badge>}
      <div style={mutedTextStyle}>
        caduca {fecha(nodo.caducidad)} · {textoApertura(nodo.fecha_apertura, nodo.fecha_agotamiento)}
      </div>
      {/* De dónde vino y cuándo entró (022). Sin esto el árbol dice QUÉ se usó
          pero no de quién ni desde cuándo, que es por donde tira una
          inspección. Si falta el dato se dice que falta; no se omite la línea. */}
      <div style={mutedTextStyle}>
        recibido el {fecha(nodo.recepcion?.fecha ?? null)} de{' '}
        {nodo.recepcion?.proveedor ?? 'proveedor sin asignar'}
      </div>
    </li>
  );
}

export function BadgeFalta({ texto = 'FALTA' }: { texto?: string }) {
  return (
    <Badge color={ESTADO.error} icono={I.Alerta({ s: 13, c: ESTADO.error })}>
      {texto}
    </Badge>
  );
}

function Faltante({ nodo }: { nodo: NodoFaltante }) {
  return (
    <li className="nodo" style={{ color: ESTADO.error }}>
      <BadgeFalta />
      {nodo.ingrediente && <strong> {nodo.ingrediente} · </strong>}
      {nodo.receta && <strong> {nodo.receta} · </strong>} {MOTIVO_TEXTO[nodo.motivo]}
      {nodo.candidatos && nodo.candidatos.length > 0 && (
        <div style={mutedTextStyle}>
          Candidatos: {nodo.candidatos.map((c) => c.n_lote).join(' · ')}
        </div>
      )}
    </li>
  );
}

function Nodo({ nodo }: { nodo: NodoArbol }) {
  if (nodo.tipo === 'lote') return <Lote nodo={nodo} />;
  if (nodo.tipo === 'faltante') return <Faltante nodo={nodo} />;
  return (
    <li className="nodo">
      <strong>{nodo.receta}</strong> · elaboración del {fecha(nodo.fecha)} ·{' '}
      <code>{nodo.lote_interno}</code>
      <ul className="arbol-nivel2">
        {nodo.hijos.map((h, i) => (
          <Nodo key={i} nodo={h} />
        ))}
      </ul>
    </li>
  );
}

export function ArbolTrazabilidad({ arbol, indice = 0 }: { arbol: ArbolProduccion; indice?: number }) {
  const { produccion, arbol: raiz, huecos } = arbol;
  return (
    <Card
      indice={indice}
      acento={huecos.length > 0 ? ESTADO.error : ESTADO.exito}
      style={{ margin: '0.6rem 0' }}
    >
      <header style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <strong>{produccion.producto}</strong> · <code>{produccion.lote_interno}</code> ·{' '}
        {produccion.cantidad} uds
        {huecos.length > 0 && <BadgeFalta texto={`${huecos.length} hueco${huecos.length > 1 ? 's' : ''}`} />}
      </header>
      {raiz.tipo === 'receta' ? (
        <ul className="arbol">
          {raiz.hijos.map((h, i) => (
            <Nodo key={i} nodo={h} />
          ))}
        </ul>
      ) : (
        <ul className="arbol">
          <Faltante nodo={raiz as NodoFaltante} />
        </ul>
      )}
    </Card>
  );
}
