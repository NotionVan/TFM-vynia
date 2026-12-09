# packages/extraccion — fuente de verdad de la extracción con visión

Contiene lo que fija `docs/esquema-extraccion.md` (T06):

- `schemas/*.v0.json` — JSON Schemas (draft 2020-12) por tipo de documento, extraídos verbatim del T06. Los ejemplos del propio T06 validan 5/5 contra ellos.
- `prompts/_comun.md` + `prompts/<tipo>.v1.md` — prompt por tipo (`prompt_version` en `config.json`).
- `config.json` — **único módulo de configuración** (D6): umbrales de revisión y fusión, modelo por defecto, versiones.

## Regla de oro

Las Edge Functions **no importan de aquí directamente** (el bundler de `supabase functions deploy` no sale de `supabase/functions/`). Tras cualquier cambio en este paquete:

```bash
node scripts/generar-extraccion-shared.mjs   # regenera supabase/functions/_shared/extraccion.gen.ts
```

y se comitea el `.gen.ts` junto al cambio. El generado avisa en cabecera de que no se edita a mano.
