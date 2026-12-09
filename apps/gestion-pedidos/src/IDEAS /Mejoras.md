integrar sumup via api para comparar la facturacion de pedidos con la facturacion "organica" -> Ya evaluada
login con bdd en notion - aun no creada- 

## Seguridad y Resiliencia (Reporte Agente 07 - API Security Sentinel)
- [ ] **Sanitización de Errores:** Evitar devolver `error.message` en los bloques `catch` de las APIs para no filtrar la estructura interna de Notion.
- [ ] **Validación Estricta de Payloads:** Implementar validación de tipos y filtrado de propiedades en `handlePost` de `api/pedidos.js` (evitar Mass Assignment).
- [ ] **Retry Logic en Fetch Manual:** Añadir reintentos con backoff al `fetch` manual de `api/pedidos.js` para manejar errores `429` (Rate Limit) y `5xx`.
- [ ] **Prevención de Timeouts:** Optimizar procesos secuenciales en `api/registros.js` (`handleDelete`) para evitar exceder los 10s de Vercel Hobby.
- [ ] **Auditoría CORS:** Revisar y restringir políticas de CORS en `vercel.json` para todos los endpoints mutativos.
Cada X tiempo la app se refresca y es como si se acabara de acceder a ella, hay un refresco de pantalla ¿se puede evitar?