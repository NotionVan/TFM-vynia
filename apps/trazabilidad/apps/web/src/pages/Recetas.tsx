import { useCallback, useEffect, useRef, useState } from 'react';
import { consulta, ErrorConsulta, supabase } from '../lib/supabase';
import { trasEscritura, useConsulta } from '../lib/consulta';
import {
  altaRapida,
  confirmarAlias,
  corregirRecetaValidada,
  crearRecetaDesdePdf,
  crearRecetaManual,
  descartarRecetaBorrador,
  guardarLineasReceta,
  matchEntidad,
  validarReceta,
  type Candidato,
  type LineaRecetaResuelta,
  type TipoReceta,
} from '../lib/rpcs';
import { BRAND, ESTADO, mezcla } from '../constants/brand';
import { seccion } from '../constants/secciones';
import { btnPrimarioStyle, btnSecundarioStyle, cardStyle, inputStyle, labelStyle, mutedTextStyle } from '../styles/shared';
import { Badge, Card, Cargando, ErrorMsg, TituloPantalla, Vacio } from '../components/ui';
import { Button, Hoja, useVerEnMovil } from '../components/ui/index';
import { I } from '../components/Icons';
import { LineaReceta } from './recetas/LineaReceta';
import { ListaRecetas } from './recetas/ListaRecetas';
import { BarraAcciones } from './recetas/BarraAcciones';
import {
  alergenosDeReceta,
  cabezaInter,
  NOMBRE_ALERGENO,
  tieneSubrecetas,
  type IngredienteConAlergenos,
  type Intermedia,
  type LineaRec,
  type RecetaPdf,
  type RecetaVigente,
} from './recetas/tipos';

// Cola de revisión del recetario por PDF (T50/T73). El PDF ya extraído vive en
// receta_pdfs (T36); aquí Javi lo convierte en una receta real: crea el borrador,
// resuelve cada componente a un ingrediente del catálogo o a una subreceta
// intermedia (BOM de 2 niveles), y valida. La receta validada queda inmutable:
// para cambiarle algo (un rendimiento que faltaba, una cantidad, un ingrediente)
// se usa «Corregir receta…», que abre una COPIA editable (031). La validada sigue
// vigente hasta que se valide la copia; entonces la sustituye. Nada se borra.
//
// Rediseño v2 / fase 3: la lógica de datos (abajo) es IDÉNTICA a como estaba:
// solo cambia cómo se pinta, ahora con piezas de components/ui/ y tres
// ficheros nuevos bajo pages/recetas/ (LineaReceta, ListaRecetas,
// BarraAcciones) — mismo patrón que pages/recepciones/ (fase 2).

let contadorKey = 0;
const nuevaKey = () => `l${(contadorKey += 1)}`;

// Clave de caché (lib/consulta.ts) de la lista de recetas (PDFs sin receta +
// recetas vigentes). El detalle (abrir una receta) sigue sin caché.
const CLAVE_LISTA_RECETAS = 'recetas:lista';

type ListaRecetas = { pdfs: RecetaPdf[]; recetas: RecetaVigente[] };

async function cargarListaRecetas(): Promise<ListaRecetas> {
  const [pdfRes, recRes] = await Promise.all([
    supabase
      .from('receta_pdfs')
      .select('id, storage_path, extraccion')
      .eq('estado', 'extraido')
      .order('creado_en', { ascending: false }),
    supabase
      .from('recetas')
      .select('id, nombre, tipo, rendimiento, pdf_id, validada_en, corrige_a, motivo_correccion')
      .is('corregida_por', null)
      .eq('activa', true)
      .order('nombre'),
  ]);
  if (pdfRes.error || recRes.error) throw new Error('No se pudieron cargar los PDFs de receta.');
  return {
    pdfs: pdfRes.data as unknown as RecetaPdf[],
    recetas: recRes.data as unknown as RecetaVigente[],
  };
}

export function Recetas() {
  // Caché stale-while-revalidate: mismo patrón que las demás listas.
  const { datos: listaPayload, cargando: cargandoLista, error: errorLista, recargar: recargarLista } = useConsulta(
    CLAVE_LISTA_RECETAS,
    cargarListaRecetas,
  );
  const [pdfs, setPdfs] = useState<RecetaPdf[] | null>(() => listaPayload?.pdfs ?? null);
  const [recetas, setRecetas] = useState<RecetaVigente[]>(() => listaPayload?.recetas ?? []);
  const [ingredientes, setIngredientes] = useState<IngredienteConAlergenos[]>([]);
  // Todas las intermedias activas, incluidas las ya sustituidas por una corrección:
  // una línea guardada antes de la corrección apunta a la versión vieja y hay que
  // poder enseñar su nombre y resolverla a la vigente.
  const [intermediasTodas, setIntermediasTodas] = useState<Intermedia[]>([]);
  const [sel, setSel] = useState<RecetaVigente | null>(null);
  const anclaDetalle = useVerEnMovil(sel?.id);
  const [lineas, setLineas] = useState<LineaRec[]>([]);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [nombre, setNombre] = useState('');
  const [rendimiento, setRendimiento] = useState('');
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  // Alta manual (sin PDF): nombre + tipo; las líneas se añaden en el detalle.
  const [creandoManual, setCreandoManual] = useState(false);
  const [nuevaNombre, setNuevaNombre] = useState('');
  const [nuevaTipo, setNuevaTipo] = useState<TipoReceta>('final');
  const [dupLineas, setDupLineas] = useState<LineaRec[] | null>(null);
  // Mismo modal que en Recepciones (deuda: está duplicado en las dos páginas).
  // La casilla la usa el alta de ingrediente para preguntar si va en frío.
  const [pedir, setPedir] = useState<{
    titulo: string;
    casilla?: string;
    onOk: (v: string, marcado: boolean) => void;
  } | null>(null);
  const [pedirValor, setPedirValor] = useState('');
  const [pedirMarcado, setPedirMarcado] = useState(false);

  // Solo las vigentes se ofrecen como subreceta; una línea que apunta a una versión
  // ya sustituida se lee y se guarda contra la vigente (el motor hace lo mismo).
  const intermedias = intermediasTodas.filter((x) => !x.corregida_por);

  function abrirPedir(
    titulo: string,
    inicial: string,
    onOk: (v: string, marcado: boolean) => void,
    casilla?: string,
  ) {
    setError(null);
    setPedirValor(inicial);
    setPedirMarcado(false);
    setPedir({ titulo, onOk, ...(casilla ? { casilla } : {}) });
  }
  function confirmarPedir() {
    if (!pedir) return;
    const cb = pedir.onOk;
    const v = pedirValor;
    const marcado = pedirMarcado;
    setPedir(null);
    cb(v, marcado);
  }

  // Sincroniza el estado local por IDENTIDAD de `listaPayload` (revisión de
  // calidad-seguridad del PR, 24-sep-2026, 🔴): el guard «solo la primera
  // vez» no aplicaba revalidaciones posteriores. Seguro resincronizar
  // siempre: la edición (nombre/rendimiento/líneas) cuelga de `sel`/`lineas`,
  // que llena `abrir()`, no de esta lista.
  const ultimoPayloadSincronizado = useRef<typeof listaPayload>(undefined);
  useEffect(() => {
    if (!listaPayload || listaPayload === ultimoPayloadSincronizado.current) return;
    ultimoPayloadSincronizado.current = listaPayload;
    setPdfs(listaPayload.pdfs);
    setRecetas(listaPayload.recetas);
  }, [listaPayload]);

  // Único camino de lectura tras escribir: `trasEscritura()` + `recargar()`
  // del hook, sin fetch paralelo propio.
  const cargarLista = useCallback(() => {
    trasEscritura();
    recargarLista();
  }, [recargarLista]);

  useEffect(() => {
    void (async () => {
      // alergenos: fase 3 (banda de alérgenos de la receta, ver tipos.ts
      // alergenosDeReceta). Misma consulta que ya existía, solo con una
      // columna más — el número de llamadas de lectura a Supabase de este
      // fichero no cambia.
      const [ing, inter] = await Promise.all([
        supabase.from('ingredientes').select('id, nombre, alergenos').eq('activo', true).order('nombre'),
        supabase.from('recetas').select('id, nombre, corregida_por').eq('tipo', 'intermedia').eq('activa', true).order('nombre'),
      ]);
      // Mismo motivo que en Recepciones: desplegables vacíos se leen como
      // catálogo vacío, y de ahí salen altas duplicadas.
      if (ing.error || inter.error) {
        setError('No se pudo cargar el catálogo de ingredientes y subrecetas. No des nada de alta hasta que cargue: podrías duplicar lo que ya existe.');
        return;
      }
      setIngredientes((ing.data as IngredienteConAlergenos[]) ?? []);
      setIntermediasTodas((inter.data as Intermedia[]) ?? []);
    })();
  }, []);

  const pdfPorId = useCallback((id: string | null) => pdfs?.find((p) => p.id === id) ?? null, [pdfs]);

  const abrir = useCallback(
    async (r: RecetaVigente) => {
      setSel(r);
      setAviso(null);
      setError(null);
      setNombre(r.nombre);
      setRendimiento(r.rendimiento ?? '');
      setPdfUrl(null);
      setLineas([]);

      // Buffer de líneas: las ya resueltas si existen; si no, se siembra del PDF.
      //
      // Aquí tragarse el error era lo más caro de la pantalla: `existentes`
      // quedaba vacío y el `else` de abajo RE-SEMBRABA desde la extracción del
      // PDF, así que una receta ya resuelta volvía a mostrar el OCR crudo y al
      // guardar se pisaba el trabajo hecho. Si no se sabe qué líneas tiene la
      // receta, no se abre.
      let ls;
      try {
        ls = await consulta(
          'las líneas de esta receta',
          supabase
            .from('receta_lineas')
            .select('id, ingrediente_id, subreceta_id, cantidad, unidad')
            .eq('receta_id', r.id)
            .order('creado_en'),
        );
      } catch (e) {
        setSel(null);
        setError(
          `${e instanceof Error ? e.message : 'No se pudieron cargar las líneas.'} No se abre la receta para no arriesgarse a pisar las líneas ya resueltas.`,
        );
        return;
      }
      const existentes = (ls as unknown as Record<string, unknown>[]) ?? [];
      const pdf = pdfPorId(r.pdf_id);
      if (existentes.length > 0) {
        setLineas(
          existentes.map((l) => ({
            key: nuevaKey(),
            componente_texto: '',
            modo: l.subreceta_id ? 'subreceta' : 'ingrediente',
            ingrediente_id: (l.ingrediente_id as string) ?? '',
            subreceta_id: (l.subreceta_id as string) ?? '',
            cantidad: l.cantidad != null ? String(l.cantidad) : '',
            unidad: (l.unidad as string) ?? '',
            match: null,
            buscando: false,
            aprender: false,
          })),
        );
      } else {
        const crudas = pdf?.extraccion?.extraccion?.lineas ?? [];
        setLineas(
          crudas.map((l) => ({
            key: nuevaKey(),
            componente_texto: l.componente_texto?.valor ?? '',
            modo: 'ingrediente',
            ingrediente_id: '',
            subreceta_id: '',
            cantidad: l.cantidad?.valor != null ? String(l.cantidad.valor) : '',
            unidad: l.unidad?.valor ?? '',
            match: null,
            buscando: false,
            aprender: false,
          })),
        );
      }

      if (pdf?.storage_path) {
        try {
          const firmada = await consulta(
            'el PDF de la receta',
            supabase.storage.from('fotos').createSignedUrl(pdf.storage_path, 3600),
          );
          setPdfUrl(firmada?.signedUrl ?? null);
        } catch {
          setPdfUrl(null);
          setError(
            'No se ha podido cargar el PDF de la receta. Puedes seguir editando, pero no valides sin comprobar las cantidades contra el original.',
          );
        }
      }
    },
    [pdfPorId],
  );

  // Subida de un PDF de receta desde la web: lo manda a la Edge Function
  // extraer-receta con el JWT de la sesión (flujo web de doble auth); al volver
  // extraído aparece abajo en «PDFs sin receta» para crear la receta.
  function fileABase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(((reader.result as string) ?? '').split(',')[1] ?? '');
      reader.onerror = () => reject(new Error('no se pudo leer el fichero'));
      reader.readAsDataURL(file);
    });
  }

  async function subirPdf(file: File) {
    if (file.type !== 'application/pdf') {
      setError('El fichero debe ser un PDF.');
      return;
    }
    setSubiendo(true);
    setError(null);
    setAviso(null);
    try {
      const pdf_base64 = await fileABase64(file);
      const { data, error: e } = await supabase.functions.invoke('extraer-receta', { body: { pdf_base64 } });
      if (e) throw new Error(`No se pudo extraer el PDF (¿es legible?). ${e.message}`);
      const d = data as { ok?: boolean; error?: string } | null;
      if (d && d.ok === false) throw new Error(d.error ?? 'La extracción falló.');
      setAviso('PDF subido y extraído. Aparece abajo para crear la receta.');
      await cargarLista();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir el PDF.');
    } finally {
      setSubiendo(false);
    }
  }

  // Abre una receta por id tras crearla. Devuelve false si no se pudo leer:
  // la receta EXISTE igualmente y ya está en la lista, así que esto es un
  // aviso, nunca un «no se pudo crear». Quien llama sale sin tocar el aviso
  // de éxito, que en ese momento sería engañoso.
  async function abrirPorId(recetaId: string): Promise<boolean> {
    try {
      const data = await consulta(
        'la receta recién creada',
        supabase
          .from('recetas')
          .select('id, nombre, tipo, rendimiento, pdf_id, validada_en, corrige_a, motivo_correccion')
          .eq('id', recetaId)
          .single(),
      );
      if (data) await abrir(data as unknown as RecetaVigente);
      return true;
    } catch {
      setAviso('La receta se ha creado y está en la lista, pero no se ha podido abrir. Búscala y ábrela a mano.');
      return false;
    }
  }

  async function crearDesdePdf(pdfId: string, tipo: TipoReceta) {
    setOcupado(true);
    setError(null);
    try {
      const r = await crearRecetaDesdePdf(pdfId, tipo);
      await cargarLista();
      // Seleccionar la receta recién creada (o la existente si idempotente).
      // OJO: la receta YA está creada. Si esta lectura falla, no puede caer al
      // catch de abajo, que diría «no se pudo crear la receta» — falso, y
      // llevaría a intentarlo otra vez. Se avisa y se deja en la lista.
      if (!(await abrirPorId(r.receta_id))) return;
      setAviso(r.idempotente ? 'Ese PDF ya tenía una receta; la abro.' : 'Receta creada en borrador desde el PDF.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear la receta.');
    } finally {
      setOcupado(false);
    }
  }

  async function crearManual() {
    const nom = nuevaNombre.trim();
    if (!nom) {
      setError('La receta necesita un nombre.');
      return;
    }
    setOcupado(true);
    setError(null);
    try {
      // Alta normal; con dupLineas (Duplicar) también copia las líneas. Si ya
      // existe un BORRADOR VACÍO con ese nombre, copia dentro en vez de fallar.
      let recetaId: string;
      try {
        const r = await crearRecetaManual(nom, nuevaTipo);
        recetaId = r.receta_id;
      } catch (e) {
        if (!dupLineas || !(e instanceof Error) || !e.message.startsWith('receta_duplicada:')) throw e;
        // Si esta lectura fallaba, `ex` quedaba null y abajo se acusaba a
        // Elena de tener «una receta validada con ese nombre» — un
        // diagnóstico inventado a partir de un error de red.
        const existente = await consulta(
          'la receta que ya existe con ese nombre',
          supabase
            .from('recetas')
            .select('id, validada_en, tipo')
            .eq('nombre', nom)
            .is('corregida_por', null)
            .eq('activa', true)
            .single(),
        );
        const ex = existente as unknown as { id: string; validada_en: string | null; tipo: TipoReceta } | null;
        if (!ex || ex.validada_en !== null) throw new Error('Ya existe una receta validada con ese nombre.');
        if (ex.tipo !== nuevaTipo) throw new Error(`Ese borrador ya existe con tipo «${ex.tipo}» (el tipo se congela al crear).`);
        // Mismo motivo: un error aquí daba `count = 0` y se copiaba encima de
        // un borrador que sí tenía líneas, duplicándolas.
        const { count, error: eCount } = await supabase
          .from('receta_lineas')
          .select('id', { count: 'exact', head: true })
          .eq('receta_id', ex.id);
        if (eCount) throw new ErrorConsulta('No se pudo comprobar si ese borrador ya tiene líneas.');
        if ((count ?? 0) > 0) throw new Error('Ese borrador ya tiene líneas; ábrelo y edítalo directamente.');
        recetaId = ex.id;
      }
      const copiadas = dupLineas ?? [];
      // Una intermedia solo lleva ingredientes (BOM 2 niveles): al copiar a
      // intermedia se descartan las líneas de subreceta.
      const compatibles = nuevaTipo === 'intermedia' ? copiadas.filter((l) => l.modo === 'ingrediente') : copiadas;
      if (compatibles.length > 0) {
        await guardarLineasReceta(
          recetaId,
          compatibles.map((l) => ({
            ingrediente_id: l.modo === 'ingrediente' ? l.ingrediente_id : null,
            subreceta_id: l.modo === 'subreceta' ? cabezaInter(l.subreceta_id, intermediasTodas) : null,
            cantidad: l.cantidad ? Number(l.cantidad) : null,
            unidad: l.unidad || null,
          })),
        );
      }
      setCreandoManual(false);
      setNuevaNombre('');
      setDupLineas(null);
      await cargarLista();
      // Igual que en crearDesdePdf: ya está creada, así que un fallo al
      // abrirla no puede acabar diciendo que no se pudo crear.
      if (!(await abrirPorId(recetaId))) return;
      setAviso(
        copiadas.length > 0
          ? `Receta «${nom}» en borrador con ${compatibles.length} línea(s) copiadas. Ajusta lo que cambie y valida.`
          : 'Receta creada en borrador. Añade sus líneas y valida cuando esté completa.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear la receta.');
    } finally {
      setOcupado(false);
    }
  }

  function editar(idx: number, campo: keyof LineaRec, valor: unknown) {
    setLineas((prev) => prev.map((l, i) => (i === idx ? { ...l, [campo]: valor } : l)));
  }
  function quitarLinea(idx: number) {
    setLineas((prev) => prev.filter((_, i) => i !== idx));
  }
  function anadirLinea() {
    setLineas((prev) => [
      ...prev,
      { key: nuevaKey(), componente_texto: '', modo: 'ingrediente', ingrediente_id: '', subreceta_id: '', cantidad: '', unidad: '', match: null, buscando: false, aprender: false },
    ]);
  }

  async function sugerirIngrediente(idx: number) {
    const l = lineas[idx];
    if (!l || !l.componente_texto) return;
    editar(idx, 'buscando', true);
    try {
      const m = await matchEntidad('ingrediente', l.componente_texto);
      if (m.resultado === 'alias') {
        setLineas((prev) =>
          prev.map((x, i) => (i === idx ? { ...x, ingrediente_id: m.entidad_id, aprender: false, match: [], buscando: false } : x)),
        );
      } else if (m.resultado === 'candidatos') {
        setLineas((prev) => prev.map((x, i) => (i === idx ? { ...x, match: m.candidatos, buscando: false } : x)));
      } else {
        setLineas((prev) => prev.map((x, i) => (i === idx ? { ...x, match: [], buscando: false } : x)));
      }
    } catch {
      editar(idx, 'buscando', false);
    }
  }

  function elegirCandidato(idx: number, c: Candidato) {
    setLineas((prev) => prev.map((l, i) => (i === idx ? { ...l, ingrediente_id: c.entidad_id, aprender: true, match: null } : l)));
  }

  function crearIngrediente(idx: number) {
    const l = lineas[idx];
    if (!l) return;
    abrirPedir(
      'Nombre del ingrediente (edítalo a su forma limpia; el texto del PDF se aprende como alias)',
      l.componente_texto,
      async (entrada, refrigerado) => {
        const nom = entrada.trim();
        if (!nom) return;
        setOcupado(true);
        setError(null);
        try {
          const r = await altaRapida('ingrediente', nom, l.componente_texto || undefined, refrigerado);
          // alergenos: [] — un ingrediente recién creado por alta rápida nace
          // sin alérgenos confirmados (mismo default que la BD, '{}'); no es
          // una afirmación de "no lleva", es que todavía no se ha revisado su
          // ficha técnica (igual que ya lo trata Catalogo.tsx).
          setIngredientes((prev) => [...prev, { id: r.entidad_id, nombre: nom, alergenos: [] }].sort((a, b) => a.nombre.localeCompare(b.nombre)));
          setLineas((prev) =>
            prev.map((x, i) => (i === idx ? { ...x, ingrediente_id: r.entidad_id, aprender: false, match: null } : x)),
          );
          setAviso(
            refrigerado
              ? `Ingrediente «${nom}» creado y asignado, marcado como refrigerado.`
              : `Ingrediente «${nom}» creado y asignado.`,
          );
        } catch (e) {
          setError(e instanceof Error ? e.message : 'No se pudo crear el ingrediente.');
        } finally {
          setOcupado(false);
        }
      },
      'Va en frío (nevera o congelador)',
    );
  }

  // Empaqueta el buffer a líneas resueltas; devuelve null si alguna está sin resolver.
  function empaquetar(): LineaRecetaResuelta[] | null {
    const out: LineaRecetaResuelta[] = [];
    for (const l of lineas) {
      const id = l.modo === 'ingrediente' ? l.ingrediente_id : l.subreceta_id;
      if (!id) return null;
      out.push({
        ingrediente_id: l.modo === 'ingrediente' ? l.ingrediente_id : null,
        subreceta_id: l.modo === 'subreceta' ? cabezaInter(l.subreceta_id, intermediasTodas) : null,
        cantidad: l.cantidad ? Number(l.cantidad) : null,
        unidad: l.unidad || null,
      });
    }
    return out;
  }

  async function guardar(): Promise<boolean> {
    if (!sel) return false;
    const empaquetado = empaquetar();
    if (empaquetado === null) {
      setError('Cada línea debe resolverse a un ingrediente o a una subreceta antes de guardar.');
      return false;
    }
    setOcupado(true);
    setError(null);
    try {
      if (nombre.trim() !== sel.nombre || (rendimiento || null) !== (sel.rendimiento ?? null)) {
        // `rendimiento` es nuevo en la 012; database.types.ts aún no lo tipa
        // (deuda T16, regenerar tipos) → cast localizado como en lib/rpcs.ts.
        const { error: eCab } = await supabase
          .from('recetas')
          .update({ nombre: nombre.trim(), rendimiento: rendimiento.trim() || null } as never)
          .eq('id', sel.id);
        if (eCab) throw new Error(eCab.message);
      }
      // `.update()` de arriba es directo (no pasa por lib/rpcs.ts), pero
      // `guardarLineasReceta` de aquí abajo SIEMPRE se ejecuta (no está
      // condicionado al `if` de arriba) y ya pasa por `escritura()`: cubre la
      // invalidación de la caché para toda esta función, cambie o no el
      // nombre/rendimiento.
      await guardarLineasReceta(sel.id, empaquetado);
      // Aprender alias de los ingredientes aceptados por sugerencia difusa.
      for (const l of lineas) {
        if (l.aprender && l.modo === 'ingrediente' && l.ingrediente_id && l.componente_texto) {
          await confirmarAlias('ingrediente', l.componente_texto, l.ingrediente_id);
        }
      }
      setAviso('Cambios guardados.');
      return true;
    } catch (e) {
      // Un fallo a mitad puede dejar escrita la cabecera: invalidar igual, para
      // que ninguna lista cacheada siga enseñando lo de antes.
      trasEscritura();
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
      return false;
    } finally {
      setOcupado(false);
    }
  }

  // Duplicar: abre el formulario de alta con las líneas resueltas de la
  // receta abierta listas para copiar. Permite CAMBIAR EL TIPO — caso Brookie:
  // duplicar Brownie como «Masa de brownie» (intermedia) para usarla de
  // subreceta en la final. Y caso Magdalenas → variante con otro azúcar.
  function duplicar() {
    if (!sel) return;
    setAviso(null);
    setError(null);
    setNuevaNombre(`${sel.nombre} `);
    setNuevaTipo(sel.tipo);
    setDupLineas(lineas.filter((l) => (l.modo === 'ingrediente' ? l.ingrediente_id : l.subreceta_id)));
    setCreandoManual(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function validar() {
    if (!sel) return;
    // Huecos que hoy se dejaban pasar en silencio (una receta se validaba sin
    // rendimiento y ya no se podía tocar). No bloquea —el flujo de Elena no se
    // para—, pero obliga a decidirlo a sabiendas.
    const huecos: string[] = [];
    if (!rendimiento.trim()) huecos.push('no tiene rendimiento (cuántas unidades salen)');
    const sinCantidad = lineas.filter((l) => !l.cantidad).length;
    if (sinCantidad > 0) huecos.push(`${sinCantidad} línea(s) sin cantidad`);
    if (huecos.length > 0) {
      const sigue = window.confirm(
        `Antes de validar: ${huecos.join(' y ')}.\n\nSi la validas así, seguirá pudiendo corregirse después con «Corregir receta…», pero quedará constancia de la corrección.\n\n¿Validar igualmente?`,
      );
      if (!sigue) return;
    }
    if (!(await guardar())) return;
    setOcupado(true);
    try {
      const r = await validarReceta(sel.id);
      if (r.corrige_a) {
        const i = r.impacto;
        const pasadas =
          i && i.producciones_pasadas > 0
            ? ` ${i.producciones_pasadas} producción(es) de ${i.dias_afectados} día(s) pasados usan esta receta y su trazabilidad ya muestra la versión nueva.` +
              (i.dias_con_informe_fijado > 0
                ? ` ${i.dias_con_informe_fijado} de esos días tienen el informe fijado: el informe fijado NO cambia, pero el día mostrará un aviso de que difiere.`
                : '')
            : '';
        setAviso(
          `Corrección validada: la versión nueva es ya la vigente y la anterior queda en el histórico.${
            r.mapeos_movidos ? ` ${r.mapeos_movidos} producto(s) asignados pasan a la versión nueva.` : ''
          }${pasadas}`,
        );
      } else {
        setAviso('Receta validada. Queda cerrada; si hay que cambiarle algo, usa «Corregir receta…».');
      }
      setSel(null);
      await cargarLista();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo validar.');
    } finally {
      setOcupado(false);
    }
  }

  // Abre una COPIA editable de la receta validada abierta (031). La validada sigue
  // vigente —cierres, informes y mapeos no cambian— hasta que se valide la copia.
  function corregir() {
    if (!sel) return;
    const recetaId = sel.id;
    abrirPedir('¿Qué se va a corregir y por qué? (queda en el histórico de la receta)', '', async (entrada) => {
      const motivo = entrada.trim();
      if (!motivo) {
        setError('Indica el motivo de la corrección (p. ej. «faltaba el rendimiento»).');
        return;
      }
      setOcupado(true);
      setError(null);
      setAviso(null);
      try {
        const r = await corregirRecetaValidada(recetaId, motivo);
        await cargarLista();
        if (!(await abrirPorId(r.receta_id))) return;
        setAviso(
          r.idempotente
            ? 'Esta receta ya tenía una corrección abierta; la abro.'
            : `Copia editable abierta con ${r.lineas ?? 0} línea(s). ${
                r.rendimiento_propuesto_del_pdf ? 'El rendimiento viene propuesto del PDF: compruébalo. ' : ''
              }La receta validada sigue vigente hasta que valides esta copia.`,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo abrir la corrección.');
      } finally {
        setOcupado(false);
      }
    });
  }

  function descartar() {
    if (!sel) return;
    const recetaId = sel.id;
    const eraCorreccion = sel.corrige_a !== null;
    abrirPedir(
      eraCorreccion ? 'Motivo (opcional) para cancelar la corrección' : 'Motivo (opcional) para descartar el borrador',
      '',
      async (entrada) => {
        setOcupado(true);
        try {
          await descartarRecetaBorrador(recetaId, entrada.trim() || undefined);
          setAviso(
            eraCorreccion
              ? 'Corrección cancelada. La receta validada sigue exactamente como estaba.'
              : 'Borrador de receta descartado.',
          );
          setSel(null);
          await cargarLista();
        } catch (e) {
          setError(e instanceof Error ? e.message : 'No se pudo descartar.');
        } finally {
          setOcupado(false);
        }
      },
    );
  }

  // La pantalla entera solo se rinde si NO hay nada que enseñar todavía. Con
  // el recetario ya cargado, un error de apertura se muestra sobre la lista:
  // si no, cerrar una receta que no se pudo leer dejaba la página en blanco
  // sin manera de volver salvo recargando.
  if (errorLista && !pdfs) return <ErrorMsg>{errorLista.message}</ErrorMsg>;
  if (error && !sel && !pdfs) return <ErrorMsg>{error}</ErrorMsg>;
  if (cargandoLista || !pdfs) return <Cargando texto="Cargando recetario…" />;

  const borradores = recetas.filter((r) => r.validada_en === null);
  const validadas = recetas.filter((r) => r.validada_en !== null);
  const soloLectura = sel !== null && sel.validada_en !== null;
  const tomados = new Set(recetas.map((r) => r.pdf_id).filter(Boolean));
  const pdfsSinReceta = pdfs.filter((p) => !tomados.has(p.id));
  const nombreDe = (id: string) =>
    intermediasTodas.find((x) => x.id === cabezaInter(id, intermediasTodas))?.nombre ?? ingredientes.find((x) => x.id === id)?.nombre ?? '';
  // Cuántas correcciones hay abiertas y de qué validadas (para marcarlo en la lista).
  const correccionDe = new Map(recetas.filter((r) => r.corrige_a).map((r) => [r.corrige_a as string, r]));
  const esCorreccion = sel !== null && sel.corrige_a !== null;
  // Banda de alérgenos (fase 3) — ver tipos.ts: unión de lo ya confirmado en
  // ingredientes.alergenos para las líneas de tipo 'ingrediente'.
  const alergenosReceta = alergenosDeReceta(lineas, ingredientes);
  const recetaConSubrecetas = tieneSubrecetas(lineas);

  return (
    <>
      <TituloPantalla titulo={seccion('recetas').titulo} sub="Convierte cada PDF en una receta resuelta, revisada y validada." />
      {aviso && (
        <p style={{ ...cardStyle, color: ESTADO.exito, borderColor: `${ESTADO.exito}55`, padding: '0.7rem 1rem' }}>{aviso}</p>
      )}
      {/* Errores que ocurren sin receta abierta (catálogo, apertura fallida):
          van aquí arriba, sobre la lista, no en el panel de detalle. */}
      {error && !sel && <ErrorMsg>{error}</ErrorMsg>}

      <div className="recepciones-layout">
        <aside>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <label
              style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.8rem', cursor: subiendo ? 'default' : 'pointer', opacity: subiendo ? 0.6 : 1 }}
            >
              {subiendo ? 'subiendo…' : '+ Subir PDF'}
              <input
                type="file"
                accept="application/pdf"
                style={{ display: 'none' }}
                disabled={subiendo}
                onChange={(ev) => {
                  const f = ev.target.files?.[0];
                  if (f) void subirPdf(f);
                  ev.target.value = '';
                }}
              />
            </label>
            {!creandoManual && (
              <button
                type="button"
                style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.8rem' }}
                disabled={ocupado}
                onClick={() => {
                  setAviso(null);
                  setError(null);
                  setCreandoManual(true);
                }}
              >
                + Nueva receta
              </button>
            )}
          </div>
          {creandoManual && (
            <div style={{ ...cardStyle, padding: '0.8rem', margin: '0.5rem 0', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {dupLineas && (
                <p style={{ ...mutedTextStyle, margin: 0 }}>
                  Se copiarán {dupLineas.length} línea(s). Si eliges tipo <strong>intermedia</strong> (p. ej. «Masa de brownie» para el Brookie), solo se copian las líneas de ingredientes.
                </p>
              )}
              <input
                style={inputStyle}
                value={nuevaNombre}
                onChange={(e) => setNuevaNombre(e.target.value)}
                placeholder="Nombre de la receta"
                autoFocus
              />
              <select style={inputStyle} value={nuevaTipo} onChange={(e) => setNuevaTipo(e.target.value as TipoReceta)}>
                <option value="final">Final (producto que se vende)</option>
                <option value="intermedia">Intermedia (elaboración que usan otras)</option>
              </select>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button
                  type="button"
                  className="btn-shine"
                  style={{ ...btnPrimarioStyle, padding: '0.45rem 0.9rem' }}
                  disabled={ocupado}
                  onClick={() => void crearManual()}
                >
                  Crear
                </button>
                <button
                  type="button"
                  style={{ ...btnSecundarioStyle, padding: '0.45rem 0.9rem' }}
                  disabled={ocupado}
                  onClick={() => {
                    setCreandoManual(false);
                    setNuevaNombre('');
                    setDupLineas(null);
                  }}
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          <ListaRecetas
            pdfsSinReceta={pdfsSinReceta}
            borradores={borradores}
            validadas={validadas}
            seleccionadoId={sel?.id ?? null}
            ocupado={ocupado}
            correccionDe={correccionDe}
            onCrearDesdePdf={(pdfId, tipo) => void crearDesdePdf(pdfId, tipo)}
            onAbrir={(r) => void abrir(r)}
          />
        </aside>

        {sel && (
          <Card>
            <div ref={anclaDetalle} className="ancla-detalle" aria-hidden="true" />
            {error && <ErrorMsg>{error}</ErrorMsg>}

            {/* Banda de alérgenos (fase 3): arriba del todo, antes que los
                ingredientes — es el dato que más le importa a Elena para lo
                que enseña a una inspección. Ver de dónde sale en tipos.ts. */}
            <div
              style={{
                ...cardStyle,
                borderColor: mezcla(ESTADO.error, 30),
                padding: '0.7rem 1rem',
                margin: '0 0 1rem',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '0.5rem',
              }}
            >
              <strong style={{ fontSize: '0.82rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: BRAND.secundario }}>
                Alérgenos
              </strong>
              {alergenosReceta.length === 0 ? (
                <Badge color={ESTADO.atencion} icono={I.Alerta({ s: 13, c: ESTADO.atencion })}>
                  sin alérgenos registrados
                </Badge>
              ) : (
                alergenosReceta.map((a) => (
                  <Badge key={a} color={ESTADO.error}>
                    {NOMBRE_ALERGENO[a]}
                  </Badge>
                ))
              )}
              {recetaConSubrecetas && (
                <span style={{ ...mutedTextStyle, flexBasis: '100%' }}>
                  Esta receta también lleva subreceta(s): sus alérgenos no se heredan aquí todavía — revísalos en la ficha de cada una.
                </span>
              )}
            </div>

            <div className={`recepcion-detalle${pdfUrl ? '' : ' recepcion-detalle--sin-adjunto'}`}>
              {pdfUrl ? (
                <div>
                  <iframe title="PDF de la receta" src={pdfUrl} style={{ width: '100%', height: '60vh', border: `1px solid ${BRAND.muted}`, borderRadius: 12 }} />
                  <a href={pdfUrl} target="_blank" rel="noreferrer" style={{ ...mutedTextStyle, display: 'inline-block', marginTop: '0.4rem' }}>
                    Abrir el PDF en otra pestaña
                  </a>
                </div>
              ) : (
                <Vacio>Sin PDF.</Vacio>
              )}

              <div>
                {esCorreccion && (
                  <p style={{ ...cardStyle, padding: '0.7rem 1rem', margin: '0 0 1rem', borderColor: mezcla(BRAND.primario, 40) }}>
                    <strong>Estás corrigiendo una receta ya validada.</strong> Motivo: «{sel.motivo_correccion}». Mientras no la valides, la
                    receta anterior sigue vigente y nada cambia en cierres ni informes. Al pulsar «Validar corrección», esta versión pasa a ser
                    la vigente (la anterior queda en el histórico) y los productos asignados pasan a usarla. Si te arrepientes, «Cancelar
                    corrección».
                  </p>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem 1rem', alignItems: 'flex-end', marginBottom: '1rem' }}>
                  <label style={{ ...labelStyle, flex: '1 1 320px', minWidth: 0 }}>
                    Nombre
                    <input type="text" style={inputStyle} value={nombre} disabled={soloLectura} onChange={(e) => setNombre(e.target.value)} />
                  </label>
                  <label style={labelStyle}>
                    Rendimiento
                    <input type="text" style={inputStyle} value={rendimiento} disabled={soloLectura} onChange={(e) => setRendimiento(e.target.value)} placeholder="p. ej. 12 unidades" />
                  </label>
                  <div style={{ ...labelStyle, gap: '0.3rem' }}>
                    Tipo
                    <Badge color={sel.tipo === 'intermedia' ? BRAND.primario : BRAND.secundario}>{sel.tipo}</Badge>
                  </div>
                </div>

                <div className="lineas-lista" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {lineas.map((l, idx) => {
                    const resuelta = l.modo === 'ingrediente' ? l.ingrediente_id : l.subreceta_id ? cabezaInter(l.subreceta_id, intermediasTodas) : '';
                    return (
                      <LineaReceta
                        key={l.key}
                        linea={l}
                        soloLectura={soloLectura}
                        ocupado={ocupado}
                        ingredientes={ingredientes}
                        intermedias={intermedias}
                        resuelta={resuelta}
                        nombreResuelto={resuelta ? nombreDe(resuelta) : ''}
                        onEditar={(campo, valor) => editar(idx, campo, valor)}
                        onSugerirIngrediente={() => void sugerirIngrediente(idx)}
                        onElegirCandidato={(c) => elegirCandidato(idx, c)}
                        onCrearIngrediente={() => void crearIngrediente(idx)}
                        onQuitar={() => quitarLinea(idx)}
                      />
                    );
                  })}
                </div>
                {!soloLectura && (
                  <button type="button" onClick={anadirLinea} style={{ ...btnSecundarioStyle, padding: '0.3rem 0.7rem', fontSize: '0.82rem', margin: '0.6rem 0' }}>
                    + añadir línea
                  </button>
                )}
                <p style={{ ...mutedTextStyle, margin: '0.5rem 0' }}>
                  {soloLectura
                    ? 'Receta validada: no se edita directamente (registro de compliance). Para corregirle algo —el rendimiento, una cantidad, un ingrediente— usa «Corregir receta…»: se abre una copia que sí puedes editar y la actual sigue valiendo hasta que valides la copia. Para una variante con otro nombre (p. ej. con otro azúcar), usa «Duplicar receta…».'
                    : 'El tipo se fijó al crear (una receta final puede llevar subrecetas intermedias; una intermedia solo ingredientes). Las cantidades son opcionales en F1.'}
                </p>
              </div>
            </div>

            <BarraAcciones
              soloLectura={soloLectura}
              esCorreccion={esCorreccion}
              tieneCorreccionAbierta={correccionDe.has(sel.id)}
              ocupado={ocupado}
              onGuardar={() => void guardar()}
              onValidar={() => void validar()}
              onDescartar={() => descartar()}
              onCorregir={() => corregir()}
              onAbrirCorreccion={() => void abrir(correccionDe.get(sel.id) as RecetaVigente)}
              onDuplicar={() => duplicar()}
            />
          </Card>
        )}
      </div>

      <Hoja abierta={!!pedir} onCerrar={() => setPedir(null)} titulo={pedir?.titulo ?? ''}>
        {pedir && (
          <div className="pedir-modal">
            <input
              autoFocus
              className="input-nativo"
              value={pedirValor}
              onChange={(e) => setPedirValor(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') confirmarPedir();
              }}
            />
            {pedir.casilla && (
              <label className="pedir-modal__casilla">
                <input
                  type="checkbox"
                  checked={pedirMarcado}
                  onChange={(e) => setPedirMarcado(e.target.checked)}
                />
                <span>{pedir.casilla}</span>
              </label>
            )}
            <div className="pedir-modal__acciones">
              <Button variant="secundario" onClick={() => setPedir(null)}>
                Cancelar
              </Button>
              <Button variant="primario" onClick={() => confirmarPedir()}>
                Aceptar
              </Button>
            </div>
          </div>
        )}
      </Hoja>
    </>
  );
}
