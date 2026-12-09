// Galería de desarrollo de las piezas de components/ui/ (rediseño v2, fase 1).
// Ruta solo registrada cuando import.meta.env.DEV es verdadero — ver App.tsx.
// No es una pantalla de producto: no sigue el patrón TituloPantalla/Card de
// las demás páginas, reutiliza h3Style de styles/shared.ts solo como
// separador de sección.
import { useState } from 'react';
// OJO ruta: '../components/ui' YA es apps/web/src/components/ui.tsx (fichero
// existente, con Cargando/ErrorMsg/Vacio/Badge/TituloPantalla/Card — el que
// usan hoy todas las pantallas). Un module specifier sin extensión resuelve
// primero al FICHERO ui.tsx antes que al DIRECTORIO ui/, así que hay que
// apuntar a '../components/ui/index' explícitamente para llegar a las piezas
// nuevas. Ver la nota en components/ui.tsx y el informe de esta fase.
import {
  Button,
  Cabecera,
  FechaInput,
  Field,
  Hoja,
  ListaAgrupada,
  Select,
  Tabla,
  Vacio,
} from '../components/ui/index';
import type { TablaColumna } from '../components/ui/index';
import { I } from '../components/Icons';
import { h3Style, inputStyle } from '../styles/shared';

type LoteEjemplo = {
  id: string;
  lote: string;
  producto: string;
  apertura: string;
  caducidad: string;
  cantidad: string;
  estado: string;
  ubicacion: string;
};

// 7 columnas, textos largos a propósito: fuerza el caso límite de ancho que
// pide la verificación (7 columnas en 1280px y en 820px sin recortes).
const LOTES_EJEMPLO: LoteEjemplo[] = [
  {
    id: '1',
    lote: 'HARINA-SG-20260918',
    producto: 'Harina sin gluten Doves Farm',
    apertura: '18-09-2026',
    caducidad: '18-03-2027',
    cantidad: '4,2 kg',
    estado: 'Abierto',
    ubicacion: 'Almacén A · Estante 2',
  },
  {
    id: '2',
    lote: 'MANTEQ-20260920',
    producto: 'Mantequilla sin sal',
    apertura: '20-09-2026',
    caducidad: '04-10-2026',
    cantidad: '1,8 kg',
    estado: 'Abierto',
    ubicacion: 'Cámara fría',
  },
  {
    id: '3',
    lote: 'HUEVOS-20260921',
    producto: 'Huevos camperos categoría L',
    apertura: '21-09-2026',
    caducidad: '05-10-2026',
    cantidad: '90 uds',
    estado: 'Abierto',
    ubicacion: 'Cámara fría',
  },
  {
    id: '4',
    lote: 'CHOC-70-20260910',
    producto: 'Chocolate 70% cobertura',
    apertura: '10-09-2026',
    caducidad: '10-09-2027',
    cantidad: '2,5 kg',
    estado: 'Cerrado',
    ubicacion: 'Almacén B',
  },
  {
    id: '5',
    lote: 'LEV-FRESCA-20260922',
    producto: 'Levadura fresca de panadería',
    apertura: '22-09-2026',
    caducidad: '29-09-2026',
    cantidad: '500 g',
    estado: 'Abierto',
    ubicacion: 'Cámara fría',
  },
  {
    id: '6',
    lote: 'AZUC-GLASS-20260905',
    producto: 'Azúcar glas',
    apertura: '05-09-2026',
    caducidad: '05-09-2028',
    cantidad: '3 kg',
    estado: 'Cerrado',
    ubicacion: 'Almacén A · Estante 4',
  },
  {
    id: '7',
    lote: 'NATA-35-20260921',
    producto: 'Nata para montar 35% M.G.',
    apertura: '21-09-2026',
    caducidad: '28-09-2026',
    cantidad: '2 L',
    estado: 'Abierto',
    ubicacion: 'Cámara fría',
  },
];

const COLUMNAS_EJEMPLO: TablaColumna[] = [
  { clave: 'lote', titulo: 'Lote', prioridad: 1 },
  { clave: 'producto', titulo: 'Producto', prioridad: 1, ancho: '22%' },
  { clave: 'apertura', titulo: 'Apertura', prioridad: 2 },
  { clave: 'caducidad', titulo: 'Caducidad', prioridad: 1 },
  { clave: 'cantidad', titulo: 'Cantidad', prioridad: 2, alinear: 'der' },
  { clave: 'estado', titulo: 'Estado', prioridad: 1 },
  { clave: 'ubicacion', titulo: 'Ubicación', prioridad: 3 },
];

const TAMANOS = ['m', 's'] as const;

export function Galeria() {
  const [campoTexto, setCampoTexto] = useState('');
  const [campoDudoso, setCampoDudoso] = useState('L-2026-09-22-A');
  const [seleccion, setSeleccion] = useState('');
  const [fecha, setFecha] = useState<string | null>('2026-09-22');
  const [hojaAbierta, setHojaAbierta] = useState(false);

  return (
    // maxWidth 1400 (no 1240, como el resto de .contenido de la app): con
    // padding de 1.5rem por lado, un contenedor de página a 1240px nunca deja
    // que el de la Tabla supere 1300px, así que el modo "ancho" (todas las
    // columnas) no se podría ver ni ensanchando la ventana al máximo — se
    // detectó verificando en vivo (ver informe de esta fase) y se corrigió
    // aquí, solo en la galería; no afecta a ninguna pantalla real.
    <div style={{ maxWidth: 1400, margin: '0 auto', padding: '2rem 1.5rem 6rem' }}>
      <Cabecera
        titulo="Galería de componentes"
        subtitulo="Piezas de components/ui/ del rediseño v2 (fase 1) — solo visible con import.meta.env.DEV."
        volver={{ to: '/', texto: 'Volver al dashboard' }}
        accion={
          <Button variant="primario" icono={<I.Check s={18} />}>
            Acción de ejemplo
          </Button>
        }
      />

      <section style={{ marginBottom: 40 }}>
        <h3 style={h3Style}>Button — 4 variantes × 2 tamaños</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {TAMANOS.map((tam) => (
            <div key={tam} className="galeria-fila-muestras">
              <span style={{ fontSize: 12, color: 'var(--texto-2)', width: 56 }}>size={tam}</span>
              <Button variant="primario" size={tam}>
                Primario
              </Button>
              <Button variant="secundario" size={tam}>
                Secundario
              </Button>
              <Button variant="texto" size={tam}>
                Texto
              </Button>
              <Button variant="peligro" size={tam}>
                Peligro
              </Button>
              <Button variant="primario" size={tam} icono={<I.Check s={16} />}>
                Con icono
              </Button>
              <Button variant="primario" size={tam} cargando>
                Cargando
              </Button>
              <Button variant="secundario" size={tam} disabled>
                Deshabilitado
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section style={{ marginBottom: 40 }}>
        <h3 style={h3Style}>Field · Select · FechaInput</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16, maxWidth: 920 }}>
          <Field label="Nombre del ingrediente" ayuda="Como aparece en la ficha técnica.">
            <input
              style={inputStyle}
              value={campoTexto}
              onChange={(e) => setCampoTexto(e.target.value)}
              placeholder="Harina sin gluten"
            />
          </Field>
          <Field label="Número de lote" dudoso ayuda="Extraído por IA con confianza baja — revísalo.">
            <input style={inputStyle} value={campoDudoso} onChange={(e) => setCampoDudoso(e.target.value)} />
          </Field>
          <Field label="Proveedor">
            <Select
              value={seleccion}
              onChange={setSeleccion}
              placeholder="Selecciona uno…"
              opciones={[
                { valor: 'doves', etiqueta: 'Doves Farm' },
                { valor: 'mercadona', etiqueta: 'Mercadona' },
                { valor: 'makro', etiqueta: 'Makro' },
              ]}
            />
          </Field>
          <Field label="Fecha de caducidad" ayuda="Prueba 22-09-2026 (válida) y 31-02-2026 (no existe).">
            <FechaInput value={fecha} onChange={setFecha} calendario max="2030-12-31" />
          </Field>
        </div>
      </section>

      <section style={{ marginBottom: 40 }}>
        <h3 style={h3Style}>Tabla — 7 columnas (redimensiona la ventana para ver los 3 modos)</h3>
        <Tabla
          columnas={COLUMNAS_EJEMPLO}
          filas={LOTES_EJEMPLO}
          clavePrimaria={(f) => f.id}
          renderCelda={(f, clave) => f[clave as keyof LoteEjemplo]}
          filaAcciones={() => (
            <Button variant="texto" size="s">
              Ver
            </Button>
          )}
        />
      </section>

      <section style={{ marginBottom: 40 }}>
        <h3 style={h3Style}>Hoja</h3>
        <Button variant="secundario" onClick={() => setHojaAbierta(true)}>
          Abrir hoja de ejemplo
        </Button>
        <Hoja
          abierta={hojaAbierta}
          onCerrar={() => setHojaAbierta(false)}
          titulo="Detalle del lote"
          acciones={
            <Button variant="primario" size="s">
              Guardar
            </Button>
          }
        >
          <p style={{ marginTop: 0 }}>
            Contenido de ejemplo dentro de la hoja. Prueba Tab para comprobar que el foco no se escapa del diálogo,
            y Escape (o clic fuera) para cerrarla.
          </p>
          <Field label="Comentario">
            <input style={inputStyle} placeholder="Escribe algo…" />
          </Field>
        </Hoja>
      </section>

      <section style={{ marginBottom: 40 }}>
        <h3 style={h3Style}>ListaAgrupada</h3>
        <ListaAgrupada
          grupos={[
            { titulo: 'Cámara fría', items: LOTES_EJEMPLO.filter((l) => l.ubicacion === 'Cámara fría') },
            { titulo: 'Almacén', items: LOTES_EJEMPLO.filter((l) => l.ubicacion.startsWith('Almacén')) },
          ]}
          clave={(l) => l.id}
          renderItem={(l) => (
            <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 12 }}>
              <span>{l.producto}</span>
              <span style={{ color: 'var(--texto-2)' }}>{l.caducidad}</span>
            </div>
          )}
        />
      </section>

      <section style={{ marginBottom: 40 }}>
        <h3 style={h3Style}>Vacio</h3>
        <Vacio
          titulo="Todavía no hay recepciones"
          texto="En cuanto Elena suba una foto de un albarán, aparecerá aquí para revisar."
          icono={<I.Caja s={32} />}
          accion={<Button variant="secundario">Subir una foto</Button>}
        />
      </section>
    </div>
  );
}
