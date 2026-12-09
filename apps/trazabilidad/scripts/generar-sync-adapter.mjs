#!/usr/bin/env node
// Copia el adaptador Notion del sync (packages/sync, fuente única) al directorio
// de la Edge Function sync-pedidos, reescribiendo los imports relativos.
// Patrón hermano de generar-extraccion-shared.mjs: packages/ es la fuente;
// lo generado se commitea. Re-ejecutar tras cualquier cambio en packages/sync.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const origen = join(raiz, 'packages/sync/src');
const destino = join(raiz, 'supabase/functions/sync-pedidos/adapter');
mkdirSync(destino, { recursive: true });

const CABECERA = '// GENERADO por scripts/generar-sync-adapter.mjs — NO EDITAR A MANO.\n// Fuente única: packages/sync/src. Re-ejecutar el script tras cambiarla.\n\n';

const copias = [
  ['core/ports/production-source.ts', 'production-source.ts', (s) => s],
  ['core/errores.ts', 'errores.ts', (s) => s],
  [
    'adapters/notion/notion-production-source.ts',
    'notion-production-source.ts',
    (s) =>
      s
        .replace("from '../../core/ports/production-source.ts'", "from './production-source.ts'")
        .replace("from '../../core/errores.ts'", "from './errores.ts'"),
  ],
];

for (const [de, a, transformar] of copias) {
  const contenido = transformar(readFileSync(join(origen, de), 'utf8'));
  writeFileSync(join(destino, a), CABECERA + contenido);
  console.log(`✓ ${de} → supabase/functions/sync-pedidos/adapter/${a}`);
}
