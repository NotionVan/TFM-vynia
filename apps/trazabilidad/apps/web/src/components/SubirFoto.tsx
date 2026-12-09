import { useEffect, useRef, useState } from 'react';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { trasEscritura } from '../lib/consulta';
import { ErrorArchivo, prepararArchivo } from '../lib/imagen';
import { BRAND, mezcla } from '../constants/brand';
import { avisoStyle, btnPrimarioStyle, btnSecundarioStyle, errorStyle, inputStyle, mutedTextStyle } from '../styles/shared';
import { I } from './Icons';

// Subida de la foto de un documento desde la propia web (albarán de proveedor,
// ticket de Mercadona, hoja de fin de jornada). Hasta el 21-sep-2026 la foto solo entraba por
// Telegram y la web era únicamente la pantalla de revisión.
//
// Manda los bytes a la Edge Function `extraer-documento` con la sesión del
// usuario (JWT): la función deriva el obrador y el perfil de esa sesión, sube la
// foto a Storage, crea el BORRADOR y lo extrae. NUNCA confirma nada: lo que sale
// de aquí aparece en «Esperando tu revisión» y solo se guarda al confirmar
// (restricción #4 del proyecto). Sigue valiendo «1 foto + 1 confirmación».
//
// Desde el 23-sep-2026 pide `modo: 'fondo'`: la función responde en cuanto
// existe el borrador (unos segundos) y la lectura sigue en el servidor. El
// borrador se abre enseguida con «Leyendo…» y las líneas llegan solas
// (lib/lectura.ts). Antes la persona esperaba ~45 s mirando este botón.
//
// ⚠ El ticket de Mercadona es la excepción (1-oct-2026): su borrador es un
// contenedor sin foto propia (la foto cuelga de `recepcion_fotos`) y la función
// IGNORA `modo: 'fondo'` para él (`objetivoTipo !== 'recepcion_foto'`): lee en
// síncrono y responde con las líneas ya hechas. La web sigue mandando `fondo`
// —cuando la función lo admita para tickets, funcionará sin tocar esto—, pero
// mientras tanto la espera es la de antes y el texto de «subiendo» lo dice.

export type DocumentoSubible = 'albaran' | 'ticket_mercadona' | 'hoja_jornada';

function hoyLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export type ResultadoSubida = {
  /** id del borrador creado (recepción o cierre). */
  id: string;
  /** false si el modelo no produjo una extracción válida: el borrador existe igual, sin líneas. */
  legible: boolean;
  /** true si esa misma foto ya se había subido: se devuelve el borrador de entonces. */
  repetida: boolean;
};

type CuerpoRespuesta = {
  recepcion_id?: string;
  cierre_id?: string;
  idempotente?: boolean;
  metadatos?: { valida?: boolean };
  extraccion?: { ilegible?: boolean };
  error?: string;
};

// Los códigos de error de la Edge Function llegan como «codigo: mensaje». Se
// traducen a lo que entiende quien está en el obrador con el móvil en la mano.
function mensajeDeError(bruto: string | undefined): string {
  const codigo = bruto?.match(/^([a-z_]+):/)?.[1];
  switch (codigo) {
    case 'sin_sesion':
    case 'sin_perfil':
    case 'sin_api_key':
    case 'api_key_invalida':
      return 'Tu sesión ya no vale para esto. Sal y vuelve a entrar; si sigue igual, avisa a Javi.';
    case 'modelo_no_disponible':
      return 'La app no ha podido leer la foto ahora mismo. Vuelve a intentarlo en un minuto.';
    case 'media_type_invalido':
    case 'imagen_invalida':
      return 'Ese archivo no se puede leer. Sube una foto (JPG o PNG) o un PDF.';
    case 'storage_fallida':
    case 'persistencia_fallida':
      return 'No se ha podido guardar la foto. Vuelve a intentarlo; si sigue igual, avisa a Javi.';
    case 'demo_sin_ia':
      // Demo pública: la extracción con IA está desactivada (ver supabase/functions/_shared/demo.ts).
      return bruto!.replace(/^demo_sin_ia:\s*/, '');
    case 'borrador_fallido':
      return bruto!.replace(/^borrador_fallido:\s*/, '').replace(/^[a-z_]+:\s*/, '');
    default:
      return 'No se ha podido subir la foto. Vuelve a intentarlo; si sigue igual, avisa a Javi.';
  }
}

async function leerErrorHttp(error: unknown): Promise<{ estado: number | null; cuerpo: CuerpoRespuesta | null }> {
  if (error instanceof FunctionsHttpError) {
    const r = error.context as Response;
    const cuerpo = (await r.json().catch(() => null)) as CuerpoRespuesta | null;
    return { estado: r.status, cuerpo };
  }
  return { estado: null, cuerpo: null };
}

export function SubirFoto({
  tipo,
  titulo,
  etiqueta,
  ayuda,
  onSubido,
}: {
  tipo: DocumentoSubible;
  /** Encabezado de la caja. Solo hace falta cuando hay más de una en pantalla (en móvil ambas dirían «Hacer foto»). */
  titulo?: string;
  /** Texto del botón, p. ej. «Subir foto del albarán». */
  etiqueta: string;
  ayuda: string;
  onSubido: (r: ResultadoSubida) => void | Promise<void>;
}) {
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [tactil, setTactil] = useState(false);
  // Solo la hoja de jornada: de qué día es. Por defecto hoy (y entonces NO se manda
  // y decide el servidor, en hora de Madrid); cambiarlo sirve para subir la hoja de
  // ayer, o para repetir un día cuyo cierre ya se descartó.
  const [fecha, setFecha] = useState(hoyLocal);
  const montado = useRef(true);

  useEffect(() => {
    montado.current = true;
    // En móvil se ofrece «Hacer foto» (abre la cámara trasera) además de elegir
    // un archivo; en escritorio `capture` no hace nada y sobra el segundo botón.
    setTactil(window.matchMedia?.('(pointer: coarse)').matches ?? false);
    return () => {
      montado.current = false;
    };
  }, []);

  async function subir(file: File) {
    setSubiendo(true);
    setError(null);
    setAviso(null);
    try {
      const prep = await prepararArchivo(file);
      const { data, error: e } = await supabase.functions.invoke('extraer-documento', {
        body: {
          tipo_documento: tipo,
          imagen_base64: prep.base64,
          media_type: prep.mediaType,
          modo: 'fondo',
          ...(tipo === 'hoja_jornada' && fecha && fecha !== hoyLocal() ? { fecha } : {}),
        },
      });

      let cuerpo = data as CuerpoRespuesta | null;
      if (e) {
        const http = await leerErrorHttp(e);
        cuerpo = http.cuerpo;
        const id422 = cuerpo?.recepcion_id ?? cuerpo?.cierre_id;
        // 422: el modelo no produjo una extracción válida, pero el borrador y la
        // foto SÍ se guardaron. Se abre igual para revisarlo a mano.
        if (http.estado === 422 && id422) {
          // El borrador y la foto SÍ se guardaron (esto es un 422 de
          // extracción, no de persistencia): es una escritura real.
          trasEscritura();
          await onSubido({ id: id422, legible: false, repetida: false });
          if (montado.current) setAviso('La app no ha conseguido leer bien esta foto. Está abajo para que la mires a mano, o súbela otra vez con más luz.');
          return;
        }
        throw new ErrorArchivo(mensajeDeError(cuerpo?.error ?? (e instanceof Error ? e.message : undefined)));
      }

      const id = cuerpo?.recepcion_id ?? cuerpo?.cierre_id;
      if (!id) throw new ErrorArchivo('La foto se ha subido pero no se ha podido abrir. Recarga la página y búscala en la lista.');
      const legible = cuerpo?.metadatos?.valida !== false && cuerpo?.extraccion?.ilegible !== true;
      // `extraer-documento` crea el borrador (recepción o cierre) ANTES de
      // devolver, idempotente incluido (una foto repetida no crea otro): es
      // una escritura real incluso cuando `repetida` es true, porque el
      // llamador (Recepciones/Cierres) va a abrir y pintar ese borrador.
      trasEscritura();
      await onSubido({ id, legible, repetida: cuerpo?.idempotente === true });
      if (!montado.current) return;
      if (cuerpo?.idempotente) setAviso('Esa foto ya estaba subida: se abre la que ya había, no se crea otra.');
      else if (!legible) setAviso('La app no ha conseguido leer bien esta foto. Revísala a mano, o súbela otra vez con más luz.');
    } catch (err) {
      if (montado.current) setError(err instanceof ErrorArchivo ? err.message : 'No se ha podido subir la foto. Vuelve a intentarlo; si sigue igual, avisa a Javi.');
      if (!(err instanceof ErrorArchivo)) console.error('[subir-foto]', err);
    } finally {
      if (montado.current) setSubiendo(false);
    }
  }

  const alElegir = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const f = ev.target.files?.[0];
    ev.target.value = ''; // permite volver a elegir la misma foto
    if (f) void subir(f);
  };

  const boton = (primario: boolean) => ({
    ...(primario ? btnPrimarioStyle : btnSecundarioStyle),
    padding: '0.5rem 0.95rem',
    fontSize: '0.85rem',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    cursor: subiendo ? 'default' : 'pointer',
    opacity: subiendo ? 0.6 : 1,
  });

  return (
    <div
      style={{
        marginBottom: '1rem',
        background: BRAND.superficie,
        border: `2px dashed ${mezcla(BRAND.muted, 70)}`,
        borderRadius: 16,
        padding: '1rem',
      }}
    >
      {titulo && <p style={{ margin: '0 0 0.5rem', fontWeight: 700 }}>{titulo}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
        {tactil && (
          <label style={boton(true)} className="btn-shine">
            {I.Camara({ s: 17 })}
            {subiendo ? 'Subiendo…' : 'Hacer foto'}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              disabled={subiendo}
              style={{ display: 'none' }}
              onChange={alElegir}
            />
          </label>
        )}
        <label style={boton(!tactil)} className={tactil ? 'btn-sec' : 'btn-shine'}>
          {tactil ? I.Documento({ s: 17, c: BRAND.primario }) : I.Camara({ s: 17 })}
          {subiendo && !tactil ? 'Subiendo…' : tactil ? 'Elegir archivo' : etiqueta}
          <input
            type="file"
            accept="image/*,application/pdf"
            disabled={subiendo}
            style={{ display: 'none' }}
            onChange={alElegir}
          />
        </label>
      </div>
      {tipo === 'hoja_jornada' && (
        <label style={{ ...mutedTextStyle, display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: '0.5rem' }}>
          Hoja del día
          <input
            type="date"
            value={fecha}
            max={hoyLocal()}
            disabled={subiendo}
            onChange={(e) => setFecha(e.target.value)}
            style={{ ...inputStyle, width: 'auto', padding: '0.25rem 0.5rem' }}
          />
        </label>
      )}
      {subiendo && (
        <p role="status" style={{ ...avisoStyle, margin: '0.6rem 0 0', padding: '0.5rem 0.75rem' }}>
          {tipo === 'ticket_mercadona'
            ? 'Subiendo el ticket… Se abre en cuanto la app lo ha leído, lo que puede tardar casi un minuto. No cierres la página.'
            : 'Subiendo la foto… En cuanto llegue se abre y la app la lee mientras sigues.'}
        </p>
      )}
      {!subiendo && !error && !aviso && <p style={{ ...mutedTextStyle, margin: '0.4rem 0 0' }}>{ayuda}</p>}
      {aviso && (
        <p style={{ ...avisoStyle, margin: '0.6rem 0 0', padding: '0.5rem 0.75rem' }}>{aviso}</p>
      )}
      {error && (
        <p role="alert" style={{ ...errorStyle, margin: '0.6rem 0 0', padding: '0.5rem 0.75rem' }}>
          {error}
        </p>
      )}
    </div>
  );
}
