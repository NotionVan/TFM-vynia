// R4 — Ficha técnica del proveedor → alérgenos del ingrediente.
//
// Elena pidió no tener que teclear los alérgenos: le pasa la ficha y la app
// los saca. Lo que NO cambia es que alguien tiene que aprobarlos antes de que
// se escriban. Una alergia mal extraída de un PDF hace daño de verdad, así que
// esta pantalla enseña lo que ha entendido la app, con la frase literal de la
// ficha al lado de cada alérgeno, y no guarda nada hasta que Elena confirma.
//
// Distingue lo que la ficha AFIRMA («contiene») de lo que solo advierte
// («puede contener trazas»): lo primero son alérgenos del ingrediente, lo
// segundo va a la nota. Confundirlos falsearía la declaración.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { trasEscritura } from '../lib/consulta';
import {
  confirmarAlergenosFicha,
  descartarFicha,
  ultimaFichaTecnica,
  type AlergenoUE,
  type FichaTecnica as Ficha,
} from '../lib/rpcs';
import { BRAND, ESTADO } from '../constants/brand';
import {
  btnPrimarioStyle,
  btnSecundarioStyle,
  cardStyle,
  inputStyle,
  labelStyle,
  mutedTextStyle,
} from '../styles/shared';
import { Badge, ErrorMsg } from './ui';
import { I } from './Icons';

const NOMBRE: Record<AlergenoUE, string> = {
  gluten: 'Gluten',
  crustaceos: 'Crustáceos',
  huevos: 'Huevos',
  pescado: 'Pescado',
  cacahuetes: 'Cacahuetes',
  soja: 'Soja',
  leche: 'Leche',
  frutos_de_cascara: 'Frutos de cáscara',
  apio: 'Apio',
  mostaza: 'Mostaza',
  sesamo: 'Sésamo',
  sulfitos: 'Sulfitos',
  altramuces: 'Altramuces',
  moluscos: 'Moluscos',
};

function fileABase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(((reader.result as string) ?? '').split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('no se pudo leer el fichero'));
    reader.readAsDataURL(file);
  });
}

export function FichaTecnica({
  ingredienteId,
  nombreIngrediente,
  onConfirmado,
}: {
  ingredienteId: string;
  nombreIngrediente: string;
  onConfirmado: () => void;
}) {
  const [ficha, setFicha] = useState<Ficha | null>(null);
  const [cargando, setCargando] = useState(true);
  const [subiendo, setSubiendo] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lo que Elena aprueba (arranca con lo propuesto como «contiene»).
  const [marcados, setMarcados] = useState<Set<AlergenoUE>>(new Set());
  const [nota, setNota] = useState('');

  // Última ficha viva del ingrediente: la que espera aprobación, o la última
  // confirmada (para poder ver de dónde salieron los alérgenos de hoy).
  const cargar = useCallback(async () => {
    setCargando(true);
    const f = await ultimaFichaTecnica(ingredienteId).catch(() => null);
    setFicha(f);
    const propuesta = f?.extraccion?.extraccion;
    if (f?.estado === 'extraida' && propuesta) {
      setMarcados(new Set(propuesta.alergenos_presentes.map((a) => a.alergeno)));
      setNota(notaSugerida(propuesta));
    }
    setCargando(false);
  }, [ingredienteId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function subir(file: File) {
    setSubiendo(true);
    setError(null);
    try {
      const archivo_base64 = await fileABase64(file);
      const { data, error: e } = await supabase.functions.invoke('extraer-ficha', {
        body: { ingrediente_id: ingredienteId, archivo_base64 },
      });
      if (e) throw new Error(`No se pudo leer la ficha (¿se ve bien?). ${e.message}`);
      const d = data as { ok?: boolean; error?: string } | null;
      if (d && d.ok === false) throw new Error(d.error ?? 'La lectura de la ficha falló.');
      // Crea la fila de fichas_tecnicas: escritura real (aunque no toca
      // ingredientes.alergenos todavía — eso solo pasa al confirmar).
      trasEscritura();
      await cargar();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir la ficha.');
    } finally {
      setSubiendo(false);
    }
  }

  async function confirmar() {
    if (!ficha) return;
    setOcupado(true);
    setError(null);
    try {
      await confirmarAlergenosFicha(ficha.id, [...marcados], nota.trim() || undefined);
      await cargar();
      onConfirmado();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron guardar los alérgenos.');
    } finally {
      setOcupado(false);
    }
  }

  async function descartar() {
    if (!ficha) return;
    setOcupado(true);
    try {
      await descartarFicha(ficha.id, 'La ficha no servía');
      setFicha(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo descartar la ficha.');
    } finally {
      setOcupado(false);
    }
  }

  if (cargando) return <p style={mutedTextStyle}>Comprobando fichas técnicas…</p>;

  const propuesta = ficha?.extraccion?.extraccion ?? null;
  const revisable = ficha?.estado === 'extraida' && propuesta && !propuesta.ilegible;

  return (
    <div style={{ ...cardStyle, padding: '0.85rem 1rem' }}>
      <strong style={{ color: BRAND.secundario }}>Ficha técnica del proveedor</strong>

      {error && <ErrorMsg>{error}</ErrorMsg>}

      {ficha?.estado === 'confirmada' && (
        <p style={{ ...mutedTextStyle, margin: '0.4rem 0 0', color: ESTADO.exito }}>
          {I.Check({ s: 14, c: ESTADO.exito })} Los alérgenos de este ingrediente salieron de una
          ficha técnica que ya aprobaste. Sube otra si el proveedor la ha cambiado.
        </p>
      )}

      {ficha?.estado === 'error' && (
        <p style={{ ...mutedTextStyle, margin: '0.4rem 0 0', color: ESTADO.atencion }}>
          No se pudo leer esa ficha ({ficha.error_motivo ?? 'motivo desconocido'}). Prueba con el PDF
          original o con una foto más nítida.
        </p>
      )}

      {propuesta?.ilegible && ficha?.estado === 'extraida' && (
        <p style={{ ...mutedTextStyle, margin: '0.4rem 0 0', color: ESTADO.atencion }}>
          {propuesta.motivo_ilegible === 'tipo_incorrecto'
            ? 'Ese documento no parece una ficha técnica.'
            : 'La ficha no se lee bien.'}{' '}
          Sube otra y lo intentamos de nuevo.
        </p>
      )}

      {!revisable && (
        <div style={{ marginTop: '0.6rem' }}>
          <label
            style={{
              ...btnSecundarioStyle,
              padding: '0.4rem 0.8rem',
              fontSize: '0.82rem',
              display: 'inline-flex',
              cursor: subiendo ? 'default' : 'pointer',
              opacity: subiendo ? 0.6 : 1,
            }}
          >
            {I.Documento({ s: 15 })}
            {subiendo ? 'Leyendo la ficha…' : 'Subir ficha técnica'}
            <input
              type="file"
              accept="application/pdf,image/*"
              disabled={subiendo}
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void subir(f);
              }}
            />
          </label>
          <p style={{ ...mutedTextStyle, margin: '0.4rem 0 0' }}>
            PDF o foto. La app lee los alérgenos y te los enseña para que los apruebes: nunca los
            guarda sola.
          </p>
        </div>
      )}

      {revisable && propuesta && (
        <div style={{ marginTop: '0.7rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          <p style={{ ...mutedTextStyle, margin: 0 }}>
            Esto es lo que dice la ficha de{' '}
            <strong>{propuesta.producto.nombre.valor ?? nombreIngrediente}</strong>
            {propuesta.producto.marca.valor && ` (${propuesta.producto.marca.valor})`}.{' '}
            <strong>Repásalo y confirma</strong> — hasta que no lo hagas no se guarda nada.
          </p>

          {propuesta.declara_sin_gluten.valor && (
            <p style={{ ...mutedTextStyle, margin: 0, color: ESTADO.exito }}>
              {I.Check({ s: 14, c: ESTADO.exito })} La ficha declara sin gluten: «
              {propuesta.declara_sin_gluten.valor}»
            </p>
          )}

          <div style={labelStyle}>
            La ficha dice que CONTIENE:
            {propuesta.alergenos_presentes.length === 0 ? (
              <span style={{ ...mutedTextStyle, fontWeight: 400 }}>
                Ningún alérgeno declarado. Si sabes que lleva alguno, márcalo abajo antes de
                confirmar.
              </span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginTop: '0.2rem' }}>
                {propuesta.alergenos_presentes.map((a) => (
                  <label
                    key={a.alergeno}
                    style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontWeight: 400, fontSize: '0.85rem' }}
                  >
                    <input
                      type="checkbox"
                      checked={marcados.has(a.alergeno)}
                      onChange={() => alterna(a.alergeno)}
                      style={{ marginTop: 3 }}
                    />
                    <span>
                      <strong>{NOMBRE[a.alergeno]}</strong>
                      <span style={{ ...mutedTextStyle, display: 'block' }}>«{a.texto_original}»</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {propuesta.alergenos_trazas.length > 0 && (
            <div style={labelStyle}>
              Solo como trazas («puede contener»):
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.2rem' }}>
                {propuesta.alergenos_trazas.map((a) => (
                  <Badge key={a.alergeno} color={ESTADO.atencion}>
                    {NOMBRE[a.alergeno]}
                  </Badge>
                ))}
              </div>
              <span style={{ ...mutedTextStyle, fontWeight: 400 }}>
                No cuentan como alérgenos del ingrediente; van a la nota de abajo. Márcalos arriba
                solo si decides tratarlos como presentes.
              </span>
            </div>
          )}

          <details>
            <summary style={{ ...mutedTextStyle, cursor: 'pointer' }}>
              Marcar algún alérgeno más a mano
            </summary>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem 0.8rem', marginTop: '0.4rem' }}>
              {(Object.keys(NOMBRE) as AlergenoUE[]).map((a) => (
                <label
                  key={a}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.85rem', color: BRAND.secundario }}
                >
                  <input type="checkbox" checked={marcados.has(a)} onChange={() => alterna(a)} />
                  {NOMBRE[a]}
                </label>
              ))}
            </div>
          </details>

          <label style={labelStyle}>
            Nota de alérgenos (trazas y lo que no encaja en la lista oficial)
            <input style={inputStyle} value={nota} onChange={(e) => setNota(e.target.value)} />
          </label>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-shine"
              style={{ ...btnPrimarioStyle, padding: '0.5rem 1rem' }}
              disabled={ocupado}
              onClick={() => void confirmar()}
            >
              {I.Check({ s: 16 })} Confirmar estos alérgenos
            </button>
            <button
              type="button"
              style={{ ...btnSecundarioStyle, padding: '0.5rem 1rem' }}
              disabled={ocupado}
              onClick={() => void descartar()}
            >
              Esta ficha no vale
            </button>
          </div>
        </div>
      )}
    </div>
  );

  function alterna(a: AlergenoUE) {
    setMarcados((prev) => {
      const s = new Set(prev);
      if (s.has(a)) s.delete(a);
      else s.add(a);
      return s;
    });
  }
}

// La nota recoge lo que NO puede entrar en el catálogo cerrado de 14 alérgenos:
// trazas y declaraciones que el modelo no supo mapear. Nunca se fuerzan a un
// valor del enum — es la misma regla que rigió la carga del catálogo.
function notaSugerida(p: {
  alergenos_trazas: { alergeno: AlergenoUE; texto_original: string }[];
  declaraciones_sin_mapear: string[];
}): string {
  const partes: string[] = [];
  if (p.alergenos_trazas.length > 0) {
    partes.push(`Trazas: ${p.alergenos_trazas.map((t) => NOMBRE[t.alergeno].toLowerCase()).join(', ')}`);
  }
  partes.push(...p.declaraciones_sin_mapear);
  return partes.join(' · ');
}
