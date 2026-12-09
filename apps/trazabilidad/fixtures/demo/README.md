# Fixtures de demo (albaranes y hojas de jornada SIN rastro de Vynia)

**No se editan a mano.** Se generan desde `fixtures/sinteticos/` con:

```bash
node scripts/generar-fixtures-demo.mjs             # regenera
node scripts/generar-fixtures-demo.mjs --comprobar # falla si están desactualizados (lo corre CI)
```

Son los mismos documentos y el mismo ground truth que los sintéticos, con el cliente convertido
en «Obrador Demo» (sin nombre ni dirección de Vynia; la hoja la firma «Marta»). El script aborta si en lo generado queda «Vynia» o el nombre de la operaria real.

Sirven para **fotografiar en la demo**: abre el HTML en el navegador, imprímelo (o
`Cmd+P → Guardar como PDF`) y haz la foto con el móvil, o sube el PDF directamente. Usa los de `albaranes/` y `hojas-jornada/` (el guion de la demo no se incluye en esta copia).

> Un HTML no es una foto real (ver `fixtures/sinteticos/README.md`): la precisión medida con
> estos documentos es un techo, no una estimación. Para la demo, mejor **imprimirlos y
> fotografiar el papel** que subir el PDF: es lo que verá cada obrador en su día a día.
