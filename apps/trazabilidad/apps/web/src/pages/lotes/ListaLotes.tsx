// Lista de lotes agrupada por ingrediente (rediseño v2, fase 4): sustituye la
// rejilla de tarjetas de Lotes.tsx por una ListaAgrupada con una fila por
// lote — objetivo de Javi: experiencia premium, pantalla que venda la
// plataforma en una demo. Puramente presentacional: Lotes.tsx sigue con la
// carga (cargar()) y la escritura (confirmarApertura) sin cambios; esta pieza
// solo recibe los lotes ya ordenados y los callbacks de apertura.
import { useMemo } from 'react';
import { Button, Field, FechaInput, Hoja, ListaAgrupada } from '../../components/ui/index';
import { avisoCaducidadAntesDeEntrada, fechaDMY, LIMITE_CADUCIDAD } from '../../lib/fecha';
import { HojaApertura } from './HojaApertura';
import { agruparPorIngrediente, estadoCaducidad, normalizarNLote, textoApertura, type Lote } from './tipos';

export type ListaLotesProps = {
  lotes: Lote[];
  /** id del lote cuya hoja de «Marcar apertura» está abierta, o null. */
  abriendoId: string | null;
  /** ISO 'YYYY-MM-DD' — mismo estado que ya vivía en Lotes.tsx. */
  fechaApertura: string;
  ocupado: boolean;
  onIniciarApertura: (l: Lote) => void;
  onCambiarFechaApertura: (iso: string | null) => void;
  onCancelarApertura: () => void;
  onConfirmarApertura: (l: Lote) => void;
  /** id del lote cuya hoja de «Corregir caducidad» está abierta, o null. */
  corrigiendoId: string | null;
  /** ISO 'YYYY-MM-DD' con la caducidad buena que se está tecleando. */
  caducidadNueva: string;
  /** Por qué se corrige: la RPC lo exige y queda en el histórico. */
  motivoCorreccion: string;
  onIniciarCorreccion: (l: Lote) => void;
  onCambiarCaducidad: (iso: string | null) => void;
  onCambiarMotivo: (texto: string) => void;
  onCancelarCorreccion: () => void;
  onConfirmarCorreccion: (l: Lote) => void;
  /** «Corregir apertura»: la hoja vive en Lotes.tsx, común a la lista y a la búsqueda. */
  onCorregirApertura: (l: Lote) => void;
  /** Hoy en ISO (Europe/Madrid) — Lotes.tsx ya calcula hoyLocal() para el
   * valor por defecto del date picker; se reutiliza aquí para no duplicarlo. */
  hoy: string;
};

function extraGrupo(lotes: Lote[]): string {
  const total = lotes.length;
  const abiertos = lotes.filter((l) => l.estado === 'abierto').length;
  const base = `${total} ${total === 1 ? 'lote' : 'lotes'}`;
  if (abiertos === 0) return base;
  return `${base} · ${abiertos} ${abiertos === 1 ? 'abierto' : 'abiertos'}`;
}

function Fila({
  l,
  hoy,
  ocupado,
  onIniciarApertura,
  onIniciarCorreccion,
  onCorregirApertura,
}: {
  l: Lote;
  hoy: string;
  ocupado: boolean;
  onIniciarApertura: (l: Lote) => void;
  onIniciarCorreccion: (l: Lote) => void;
  onCorregirApertura: (l: Lote) => void;
}) {
  const rec = l.recepcion_lineas?.recepciones ?? null;
  // La misma regla que avisa al teclear el albarán, aquí sobre lo ya
  // guardado: es donde Elena ve el lote que quiere arreglar.
  const avisoEntrada = avisoCaducidadAntesDeEntrada(l.caducidad, rec?.fecha);
  const cad = l.caducidad ? estadoCaducidad(l.caducidad, hoy) : null;
  const claseCaduca = [
    'lote-fila__caduca',
    cad?.color ? `lote-fila__caduca--${cad.color}` : null,
    !l.caducidad ? 'lote-fila__caduca--vacio' : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={l.estado === 'abierto' ? 'lote-fila lote-fila--abierta' : 'lote-fila'}>
      <span className="lote-fila__lote">{normalizarNLote(l.n_lote)}</span>
      <span className="lote-fila__meta">
        <span className={claseCaduca}>
          {l.caducidad ? (
            <>
              caduca <strong>{fechaDMY(l.caducidad)}</strong>
              {cad?.sufijo}
            </>
          ) : (
            'sin caducidad'
          )}
        </span>
        {avisoEntrada && <span className="lote-fila__aviso">{avisoEntrada}</span>}
        <span className="lote-fila__recibido">
          {rec?.fecha ? (
            <>
              recibido {fechaDMY(rec.fecha)} · {rec.proveedores?.nombre ?? 'proveedor sin asignar'}
            </>
          ) : (
            'sin fecha de recepción'
          )}
        </span>
      </span>
      <span className="lote-fila__accion">
        {/* Siempre disponible, abierto o no: una caducidad mal tecleada se
            descubre tarde, y el envase ya puede estar en uso. La RPC conserva
            el ciclo de vida del lote y deja el histórico. */}
        <Button
          variant="texto"
          size="s"
          disabled={ocupado || !l.recepcion_lineas?.id}
          onClick={() => onIniciarCorreccion(l)}
        >
          Corregir caducidad
        </Button>
        {/* Te equivocaste de fecha, o abriste un envase sin apuntar que el
            anterior ya estaba abierto: corregir_fechas_lote deja el histórico. */}
        <Button variant="texto" size="s" disabled={ocupado} onClick={() => onCorregirApertura(l)}>
          Corregir apertura
        </Button>
        {l.estado === 'abierto' ? (
          <span className="lote-chip lote-chip--ok">
            {l.fecha_apertura ? `Abierto · desde ${fechaDMY(l.fecha_apertura)}` : 'Abierto'}
          </span>
        ) : l.estado === 'agotado' ? (
          <span className="lote-chip lote-chip--error">
            {l.fecha_apertura ? `Agotado · ${textoApertura(l.fecha_apertura)}` : 'Agotado'}
          </span>
        ) : (
          <Button variant="secundario" size="s" disabled={ocupado} onClick={() => onIniciarApertura(l)}>
            Marcar apertura
          </Button>
        )}
      </span>
    </div>
  );
}

export function ListaLotes({
  lotes,
  abriendoId,
  fechaApertura,
  ocupado,
  onIniciarApertura,
  onCambiarFechaApertura,
  onCancelarApertura,
  onConfirmarApertura,
  hoy,
  corrigiendoId,
  caducidadNueva,
  motivoCorreccion,
  onIniciarCorreccion,
  onCambiarCaducidad,
  onCambiarMotivo,
  onCancelarCorreccion,
  onConfirmarCorreccion,
  onCorregirApertura,
}: ListaLotesProps) {
  // agruparPorIngrediente recorre y reordena TODA la lista: sin memo se
  // repetía en cada render (p. ej. al escribir en el input de fecha de
  // apertura de la Hoja, que vive en este mismo árbol).
  const grupos = useMemo(() => agruparPorIngrediente(lotes), [lotes]);
  const loteAbriendo = abriendoId ? (lotes.find((l) => l.id === abriendoId) ?? null) : null;
  const loteCorrigiendo = corrigiendoId ? (lotes.find((l) => l.id === corrigiendoId) ?? null) : null;
  // La única pantalla del PR donde se ESCRIBE una caducidad: sin esto, se
  // puede corregir una fecha mala por otra igual de mala y el aviso solo
  // aparece después, en la fila.
  const avisoCorreccion = loteCorrigiendo
    ? avisoCaducidadAntesDeEntrada(caducidadNueva, loteCorrigiendo.recepcion_lineas?.recepciones?.fecha)
    : null;

  return (
    <>
      <ListaAgrupada
        grupos={grupos.map((g) => ({ titulo: g.ingrediente, items: g.lotes, extra: extraGrupo(g.lotes) }))}
        clave={(l) => l.id}
        renderItem={(l) => (
          <Fila
            l={l}
            hoy={hoy}
            ocupado={ocupado}
            onIniciarApertura={onIniciarApertura}
            onIniciarCorreccion={onIniciarCorreccion}
            onCorregirApertura={onCorregirApertura}
          />
        )}
      />

      <HojaApertura
        lote={
          loteAbriendo
            ? {
                id: loteAbriendo.id,
                n_lote: loteAbriendo.n_lote,
                ingrediente: loteAbriendo.ingredientes?.nombre ?? 'Ingrediente desconocido',
                caducidad: loteAbriendo.caducidad,
              }
            : null
        }
        fecha={fechaApertura}
        hoy={hoy}
        ocupado={ocupado}
        onCambiarFecha={onCambiarFechaApertura}
        onCancelar={onCancelarApertura}
        onConfirmar={() => loteAbriendo && onConfirmarApertura(loteAbriendo)}
      />

      {/* Corregir la caducidad de un lote ya registrado (petición de Elena,
          Sentry 153891837). No edita el lote: la RPC crea uno nuevo enlazado
          al erróneo y marca el viejo, que es lo que exige la restricción #2
          (registros de compliance inmutables, corrección con histórico). Por
          eso el motivo es obligatorio aquí, como en la RPC. */}
      <Hoja
        abierta={loteCorrigiendo !== null}
        onCerrar={onCancelarCorreccion}
        titulo="Corregir caducidad"
        acciones={
          <>
            <Button variant="texto" size="s" disabled={ocupado} onClick={onCancelarCorreccion}>
              Cancelar
            </Button>
            <Button
              variant="primario"
              size="s"
              cargando={ocupado}
              disabled={
                caducidadNueva === '' ||
                // El campo arranca PRELLENADO con la caducidad actual (es
                // deliberado: Elena viene a cambiar el mes o el año, no a
                // teclear la fecha entera). Así que el estado inicial de esta
                // hoja es exactamente el que la BD rechaza con
                // `correccion_sin_cambios` — sin esta línea, el botón se
                // habilitaba en cuanto escribía el motivo y el rechazo llegaba
                // DESPUÉS de pulsar, en un callejón sin salida. Lo cazó la
                // revisión de la 034.
                caducidadNueva === (loteCorrigiendo?.caducidad ?? '') ||
                // Mismo criterio que `fn_motivo_util` en la BD (034): 3
                // caracteres Y al menos una letra. Sin el `/\p{L}/`, «123»
                // habilitaba el botón y el rechazo llegaba tras pulsar.
                motivoCorreccion.trim().length < 3 ||
                !/\p{L}/u.test(motivoCorreccion)
              }
              onClick={() => loteCorrigiendo && onConfirmarCorreccion(loteCorrigiendo)}
            >
              Guardar corrección
            </Button>
          </>
        }
      >
        {loteCorrigiendo && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--e-4)' }}>
            <p style={{ margin: 0 }}>
              <strong>{loteCorrigiendo.ingredientes?.nombre ?? 'Ingrediente desconocido'}</strong> · lote{' '}
              <code>{normalizarNLote(loteCorrigiendo.n_lote)}</code>
            </p>
            <p style={{ margin: 0 }}>
              Ahora pone <strong>{fechaDMY(loteCorrigiendo.caducidad)}</strong>
              {loteCorrigiendo.recepcion_lineas?.recepciones?.fecha && (
                <> · entró el {fechaDMY(loteCorrigiendo.recepcion_lineas.recepciones.fecha)}</>
              )}
              .
            </p>
            <Field
              label="Caducidad correcta"
              {...(avisoCorreccion !== null ? { aviso: avisoCorreccion, dudoso: true } : {})}
            >
              {/* El mismo ±10 años que valida `caducidad_fuera_de_rango` en la
                  BD. `FechaInput` lo avisa en el propio campo, así que el año
                  mal teclado se ve antes de pulsar y no después. */}
              <FechaInput
                value={caducidadNueva || null}
                onChange={onCambiarCaducidad}
                min={LIMITE_CADUCIDAD.min}
                max={LIMITE_CADUCIDAD.max}
                calendario
              />
            </Field>
            <Field label="¿Por qué se corrige?" ayuda="Queda guardado junto a la fecha vieja, que no se borra.">
              <input
                type="text"
                className="input-nativo"
                value={motivoCorreccion}
                onChange={(e) => onCambiarMotivo(e.target.value)}
                placeholder="p. ej. «me equivoqué de año al teclearla»"
              />
            </Field>
          </div>
        )}
      </Hoja>
    </>
  );
}
