// Prepara una foto o un PDF elegido en la web para mandarlo a `extraer-documento`.
//
// Una foto de móvil pesa 3-12 MB y viaja en base64 dentro de un JSON (+33 %),
// y el modelo de visión rechaza imágenes grandes: se reduce a un lado máximo de
// 2000 px y JPEG al 88 %, que sigue leyendo bien un número de lote impreso.
// Lo que ya es pequeño se manda tal cual (no se recomprime lo que no hace
// falta), y un PDF pasa sin tocar.
//
// El navegador aplica la orientación EXIF al decodificar (`imageOrientation:
// 'from-image'`), así que una foto hecha en vertical no llega girada.

export type MediaTypeDoc = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export type Preparado = {
  base64: string;
  mediaType: MediaTypeDoc;
  /** Tamaño en bytes de lo que se manda (ya reducido). */
  bytes: number;
  reducida: boolean;
};

const LADO_MAX = 2000;
const CALIDAD = 0.88;
const CALIDAD_RESCATE = 0.7;
const MAX_DIRECTO = 1_500_000; // por debajo y sin pasar de LADO_MAX: se manda tal cual
const MAX_FINAL = 4_000_000; // lo que se acepta mandar (el modelo rechaza ~5 MB por imagen)
const MAX_PDF = 10_000_000;

export class ErrorArchivo extends Error {}

function tipoDe(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return '';
}

function blobABase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(((lector.result as string) ?? '').split(',')[1] ?? '');
    lector.onerror = () => reject(new ErrorArchivo('No se ha podido leer el archivo.'));
    lector.readAsDataURL(blob);
  });
}

async function decodificar(file: File): Promise<{ fuente: CanvasImageSource; ancho: number; alto: number; liberar: () => void }> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { fuente: bmp, ancho: bmp.width, alto: bmp.height, liberar: () => bmp.close() };
  } catch {
    // Navegadores sin createImageBitmap con opciones: vía <img>.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { fuente: img, ancho: img.naturalWidth, alto: img.naturalHeight, liberar: () => URL.revokeObjectURL(url) };
    } catch {
      URL.revokeObjectURL(url);
      throw new ErrorArchivo('No se ha podido abrir esa imagen. Prueba con una foto normal (JPG o PNG) o con un PDF.');
    }
  }
}

function aBlob(canvas: HTMLCanvasElement, calidad: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new ErrorArchivo('No se ha podido preparar la imagen.'))), 'image/jpeg', calidad),
  );
}

export async function prepararArchivo(file: File): Promise<Preparado> {
  const tipo = tipoDe(file);

  if (tipo === 'application/pdf') {
    if (file.size > MAX_PDF) throw new ErrorArchivo('Ese PDF pesa demasiado (máximo 10 MB). Prueba con una foto de la primera página.');
    return { base64: await blobABase64(file), mediaType: 'application/pdf', bytes: file.size, reducida: false };
  }
  if (!tipo.startsWith('image/')) {
    throw new ErrorArchivo('Sube una foto (JPG, PNG) o un PDF.');
  }

  const { fuente, ancho, alto, liberar } = await decodificar(file);
  try {
    const escala = Math.min(1, LADO_MAX / Math.max(ancho, alto));
    const soportado = tipo === 'image/jpeg' || tipo === 'image/png' || tipo === 'image/webp';
    if (escala === 1 && soportado && file.size <= MAX_DIRECTO) {
      return { base64: await blobABase64(file), mediaType: tipo as MediaTypeDoc, bytes: file.size, reducida: false };
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(ancho * escala));
    canvas.height = Math.max(1, Math.round(alto * escala));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ErrorArchivo('No se ha podido preparar la imagen en este navegador.');
    ctx.fillStyle = '#ffffff'; // un PNG con transparencia no debe salir negro en JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(fuente, 0, 0, canvas.width, canvas.height);

    let blob = await aBlob(canvas, CALIDAD);
    if (blob.size > MAX_FINAL) blob = await aBlob(canvas, CALIDAD_RESCATE);
    if (blob.size > MAX_FINAL) throw new ErrorArchivo('Esa imagen sigue siendo demasiado grande. Prueba con otra foto.');
    return { base64: await blobABase64(blob), mediaType: 'image/jpeg', bytes: blob.size, reducida: true };
  } finally {
    liberar();
  }
}
