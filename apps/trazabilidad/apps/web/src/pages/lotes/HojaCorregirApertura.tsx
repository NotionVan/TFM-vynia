// La hoja de «Corregir apertura» de un lote, compartida por la lista, la
// búsqueda por ingrediente y la ficha de un lote encontrado por su número.
//
// Solo presentación, como HojaApertura: quien la usa (Lotes.tsx) carga el
// contexto y es dueño de la escritura. La lógica de qué proponer y cuándo
// bloquear vive en tipos.ts, que se puede probar.
import { useEffect, useState } from 'react';
import { Button, Field, FechaInput, Hoja } from '../../components/ui/index';
import { fechaDMY } from '../../lib/fecha';
import {
  agotamientoSugerido,
  normalizarNLote,
  valorarFechas,
  type ContextoFechas,
  type LoteCorregible,
} from './tipos';

const PALABRA_ESTADO = { cerrado: 'sin abrir', abierto: 'abierto', agotado: 'agotado' } as const;

export type HojaCorregirAperturaProps = {
  lote: LoteCorregible | null;
  /** Null mientras se lee el estado actual del lote. */
  contexto: ContextoFechas | null;
  /** Si no se pudo comprobar si hay otro envase abierto, lo dice. */
  errorContexto: string | null;
  hoy: string;
  ocupado: boolean;
  onCancelar: () => void;
  onGuardar: (l: LoteCorregible, apertura: string, agotamiento: string, motivo: string) => void;
};

export function HojaCorregirApertura({
  lote,
  contexto,
  errorContexto,
  hoy,
  ocupado,
  onCancelar,
  onGuardar,
}: HojaCorregirAperturaProps) {
  const [apertura, setApertura] = useState('');
  const [agotamiento, setAgotamiento] = useState('');
  // Mientras Elena no toque «Se agotó el», se sigue proponiendo según la
  // apertura que ponga; en cuanto lo toca, es suyo.
  const [agotamientoTocado, setAgotamientoTocado] = useState(false);
  const [motivo, setMotivo] = useState('');

  useEffect(() => {
    if (!contexto) return;
    setApertura(contexto.fecha_apertura ?? '');
    setAgotamiento(contexto.fecha_agotamiento ?? '');
    setAgotamientoTocado(contexto.fecha_agotamiento !== null);
    setMotivo('');
  }, [contexto]);

  function cambiarApertura(iso: string | null) {
    const nueva = iso ?? '';
    setApertura(nueva);
    if (contexto && !agotamientoTocado) setAgotamiento(agotamientoSugerido(contexto, nueva));
  }

  function cambiarAgotamiento(iso: string | null) {
    setAgotamiento(iso ?? '');
    setAgotamientoTocado(true);
  }

  const valoracion = contexto ? valorarFechas(contexto, apertura, agotamiento) : null;
  const motivoValido = motivo.trim().length >= 3 && /\p{L}/u.test(motivo);
  const sugerido = contexto && !agotamientoTocado && agotamiento !== '' && contexto.otroAbierto !== null;

  return (
    <Hoja
      abierta={lote !== null}
      onCerrar={onCancelar}
      titulo="Corregir apertura"
      acciones={
        <>
          <Button variant="texto" size="s" disabled={ocupado} onClick={onCancelar}>
            Cancelar
          </Button>
          <Button
            variant="primario"
            size="s"
            cargando={ocupado}
            disabled={!contexto || valoracion?.bloqueo != null || !motivoValido}
            onClick={() => lote && onGuardar(lote, apertura, agotamiento, motivo.trim())}
          >
            Guardar corrección
          </Button>
        </>
      }
    >
      {lote && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--e-4)' }}>
          <p style={{ margin: 0 }}>
            <strong>{lote.ingrediente}</strong> · lote <code>{normalizarNLote(lote.n_lote)}</code>
          </p>
          {!contexto ? (
            <p style={{ margin: 0 }}>{errorContexto ?? 'Mirando cómo está el lote…'}</p>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                Ahora está <strong>{PALABRA_ESTADO[valorarFechas(contexto, contexto.fecha_apertura ?? '', contexto.fecha_agotamiento ?? '').estado]}</strong>
                {contexto.fecha_apertura && <> · se abrió el {fechaDMY(contexto.fecha_apertura)}</>}
                {contexto.fecha_agotamiento && <> · se agotó el {fechaDMY(contexto.fecha_agotamiento)}</>}.
              </p>
              {contexto.otroAbierto && (
                <p style={{ margin: 0 }}>
                  De este ingrediente ya hay abierto el lote <code>{normalizarNLote(contexto.otroAbierto.n_lote)}</code>{' '}
                  desde el {fechaDMY(contexto.otroAbierto.fecha_apertura)}. Si el que corriges se abrió antes y
                  se acabó cuando abriste ese, pon su fecha de apertura y deja «Se agotó el» como está.
                </p>
              )}
              <Field label="Se abrió el" ayuda="Déjalo vacío para volver a «sin abrir».">
                <FechaInput value={apertura || null} onChange={cambiarApertura} max={hoy} calendario />
              </Field>
              <Field
                label="Se agotó el"
                ayuda={
                  sugerido
                    ? 'Puesta con el día en que se abrió el otro envase. Cámbiala si no fue así.'
                    : 'Opcional: solo si el envase ya se acabó.'
                }
              >
                <FechaInput value={agotamiento || null} onChange={cambiarAgotamiento} max={hoy} calendario />
              </Field>
              {valoracion && (
                <p style={{ margin: 0 }} role="status">
                  Quedará: <strong>{PALABRA_ESTADO[valoracion.estado]}</strong>.
                  {valoracion.bloqueo && <> {valoracion.bloqueo}</>}
                </p>
              )}
              <Field label="¿Por qué se corrige?" ayuda="Queda guardado junto a las fechas viejas, que no se borran.">
                <input
                  type="text"
                  className="input-nativo"
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  placeholder="p. ej. «abrí este lote en mayo y no lo apunté»"
                />
              </Field>
            </>
          )}
        </div>
      )}
    </Hoja>
  );
}
