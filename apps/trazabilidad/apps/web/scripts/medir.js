/**
 * medir.js — red de seguridad del rediseño visual (fase 0).
 *
 * Qué es: un script JS plano, SIN dependencias (ni Playwright, ni ninguna
 * librería), pensado para dos formas de uso idénticas en su resultado:
 *   1) Pegado tal cual en la consola de DevTools de una pantalla ya cargada.
 *   2) Evaluado por una herramienta de automatización (p.ej. un
 *      `javascript_tool` que ejecuta JS en la página) contra la MISMA URL.
 *
 * Qué mide, en una pasada por página+viewport:
 *   - recortes: contenido que se sale de su contenedor y queda inaccesible.
 *   - alturaDocumento: alto total del documento (para detectar overflow vertical global).
 *   - tactilesBajo44: elementos interactivos visibles con menos de 44px de alto.
 *   - truncados: botones/enlaces/pestañas/chips/badges cuyo texto no cabe en
 *     su caja (scrollWidth > clientWidth), e inputs/selects cuyo texto
 *     (valor, placeholder, u opción elegida) mide más que su ancho útil.
 *   - primerPrimarioTop: si existe un botón "primario" localizable por clase, su posición.
 *   - erroresConsola: hueco documentado a propósito (ver más abajo, NO se inventa).
 *
 * Cómo se usa fase a fase: docs/verificacion-visual.md (en la raíz del repo).
 *
 * No transpila: sintaxis JS estándar de navegador (const/let, arrow functions,
 * template literals, optional chaining) soportada nativamente por DevTools de
 * Chrome/Firefox/Safari actuales. Nada de import/export ni JSX.
 */
(function medirVisual() {
  // ---------- utilidades ----------

  // "tagName + primeras clases" (encargo): hasta 3 clases, para que el
  // selector sea legible sin ser un volcado completo del atributo class.
  function selectorAprox(el) {
    if (!el || !el.tagName) return null;
    var tag = el.tagName.toLowerCase();
    var claseAttr = (el.getAttribute && el.getAttribute('class')) || '';
    var clases = claseAttr.trim().split(/\s+/).filter(Boolean).slice(0, 3);
    return clases.length ? tag + '.' + clases.join('.') : tag;
  }

  function textoAccesible(el, maxLen) {
    var texto = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (texto.length > maxLen) return texto.slice(0, maxLen) + '…';
    return texto;
  }

  function esVisible(el) {
    // offsetParent es null en display:none, en elementos desconectados del
    // DOM, y (con matiz conocido) en position:fixed en algunos navegadores.
    // Es el criterio que pide el encargo; el matiz de position:fixed queda
    // documentado en docs/verificacion-visual.md.
    return el.offsetParent !== null;
  }

  // Ancestro más cercano cuyo overflow computado sea hidden o clip (el
  // encargo pide leer `getComputedStyle().overflow`, la propiedad shorthand;
  // NO overflow-x/overflow-y por separado). Limitación conocida y
  // documentada en docs/verificacion-visual.md: un contenedor que fije solo
  // overflow-x o solo overflow-y a hidden puede no reportarse si el
  // navegador no serializa la shorthand como 'hidden'.
  function ancestroQueRecorta(el) {
    var nodo = el.parentElement;
    while (nodo && nodo !== document.documentElement) {
      var overflow;
      try {
        overflow = getComputedStyle(nodo).overflow;
      } catch (err) {
        overflow = '';
      }
      if (overflow === 'hidden' || overflow === 'clip') return nodo;
      nodo = nodo.parentElement;
    }
    return null;
  }

  // ---------- recortes ----------
  var candidatos = [];
  Array.prototype.forEach.call(document.querySelectorAll('table, pre'), function (el) {
    candidatos.push(el);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[class]'), function (el) {
    var claseAttr = el.getAttribute('class') || '';
    if (/grid/i.test(claseAttr) && candidatos.indexOf(el) === -1) candidatos.push(el);
  });

  var recortes = [];
  candidatos.forEach(function (el) {
    var ancestro = ancestroQueRecorta(el);
    if (!ancestro) return;
    var excesoX = el.scrollWidth - ancestro.clientWidth;
    var excesoY = el.scrollHeight - ancestro.clientHeight;
    if (excesoX > 0 || excesoY > 0) {
      recortes.push({
        selector: selectorAprox(el),
        ancestroQueRecorta: selectorAprox(ancestro),
        excesoPxX: excesoX > 0 ? excesoX : 0,
        excesoPxY: excesoY > 0 ? excesoY : 0,
      });
    }
  });

  // ---------- alturaDocumento ----------
  // El encargo original decía `document.scrollHeight`, que no existe (es
  // undefined: `document` no tiene esa propiedad). Se usa la API real —
  // documentElement y body pueden diferir por márgenes del body, así que se
  // toma el máximo, que es el criterio robusto habitual para "alto total".
  var alturaDocumento = Math.max(
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.scrollHeight : 0,
  );

  // ---------- tactilesBajo44 ----------
  var tactiles = [];
  Array.prototype.forEach.call(document.querySelectorAll('a, button, [role=button], input, select'), function (el) {
    if (!esVisible(el)) return;
    var r = el.getBoundingClientRect();
    if (r.height < 44) {
      tactiles.push({
        selector: selectorAprox(el),
        texto: textoAccesible(el, 40),
        alturaPx: Math.round(r.height * 100) / 100,
      });
    }
  });

  // ---------- truncados ----------
  // Encargo "sin huecos" (22-sep-2026): Javi vio texto de botón que no se ve
  // completo. tactilesBajo44 vigilaba el ALTO; esto vigila el ANCHO — el
  // síntoma exacto que motivó el encargo.
  var truncados = [];

  // Elementos con su propio texto renderizado por el navegador (botones,
  // enlaces, pestañas, chips, badges): si el contenido interno mide más que
  // la caja visible, el navegador ya está recortando/desbordando algo.
  Array.prototype.forEach.call(
    document.querySelectorAll('button, a, [role=button], .tab, .chip-filtro, .badge'),
    function (el) {
      if (!esVisible(el)) return;
      if (el.scrollWidth > el.clientWidth + 1) {
        truncados.push({
          selector: selectorAprox(el),
          texto: textoAccesible(el, 60),
          ancho: el.clientWidth,
          necesita: el.scrollWidth,
        });
      }
    },
  );

  // input/select: su texto (valor o placeholder; para select, la opción
  // elegida) no lo mide scrollWidth porque estos elementos no crecen con su
  // contenido — hay que medir el texto aparte con canvas.measureText y
  // compararlo contra el ancho útil de la caja.
  var canvasMedir = document.createElement('canvas');
  var ctxMedir = canvasMedir.getContext('2d');

  function pxDe(valorCss) {
    var n = parseFloat(valorCss);
    return isNaN(n) ? 0 : n;
  }

  Array.prototype.forEach.call(document.querySelectorAll('input, select'), function (el) {
    if (!esVisible(el)) return;
    var estilo = getComputedStyle(el);
    // El shorthand `font` no siempre lo serializan todos los navegadores
    // (Safari puede devolver cadena vacía): se reconstruye a mano si hace falta.
    var font = estilo.font || [estilo.fontStyle, estilo.fontWeight, estilo.fontSize, estilo.fontFamily].filter(Boolean).join(' ');
    var esSelect = el.tagName.toLowerCase() === 'select';
    var texto;
    if (esSelect) {
      var opcion = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      texto = opcion ? opcion.text : '';
    } else {
      texto = el.value || el.placeholder || '';
    }
    if (!texto) return;

    var padding = pxDe(estilo.paddingLeft) + pxDe(estilo.paddingRight);
    // El chevron del select solo se descuenta si el padding derecho no lo
    // reserva ya: el <Select> de components/ui lleva padding-right de 40px
    // precisamente para la flecha, y restar 24 más daba falsos positivos
    // (medido el 22-sep: «Harina de trigo sarraceno» en un select de 309px
    // salía como truncado con 257px útiles reales).
    var chevron = esSelect && pxDe(estilo.paddingRight) < 32 ? 24 : 0;
    var anchoUtil = el.clientWidth - padding - chevron;

    ctxMedir.font = font;
    var anchoNecesario = ctxMedir.measureText(texto).width;

    if (anchoNecesario > anchoUtil) {
      truncados.push({
        selector: selectorAprox(el),
        texto: texto.length > 60 ? texto.slice(0, 60) + '…' : texto,
        ancho: Math.round(anchoUtil),
        necesita: Math.round(anchoNecesario),
      });
    }
  });

  // ---------- primerPrimarioTop ----------
  // Heurística (documentada, no inventada): busca el primer elemento cuya
  // clase contenga "primario" o "primary". Al escribir este script (22-sep-
  // 2026) la app NO tiene un componente Button con clase propia — los
  // botones "primarios" (p.ej. btnPrimarioStyle en styles/shared.ts) se
  // pintan con `style` inline de React, sin className — así que en el estado
  // actual del código esto va a dar `null` en casi cualquier pantalla. Es
  // resultado esperado, no un fallo del script: lo reporta explícitamente el
  // propio objeto de salida en vez de fingir que no se buscó.
  var primario = document.querySelector('[class*="primario" i], [class*="primary" i]');
  var primerPrimarioTop = primario ? primario.getBoundingClientRect().top : null;

  // ---------- erroresConsola ----------
  // Hueco documentado a propósito: un script pegado DESPUÉS de que la página
  // cargó no puede leer los console.error ya emitidos (no hay buffer
  // retroactivo), y parchear `console.error` desde aquí sería mentir sobre
  // "medir" (empezaría a capturar solo a partir de este instante, y además
  // podría enmascarar el comportamiento real si algo más adelante depende
  // de console.error). Se captura aparte, por el canal de consola de la
  // herramienta de automatización (p.ej. read_console_messages), no aquí.
  var erroresConsola = null;

  var resultado = {
    recortes: recortes,
    alturaDocumento: alturaDocumento,
    tactilesBajo44: { total: tactiles.length, elementos: tactiles },
    truncados: { total: truncados.length, elementos: truncados },
    primerPrimarioTop: primerPrimarioTop,
    erroresConsola: erroresConsola,
    _meta: {
      url: location.href,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      medidoEn: new Date().toISOString(),
    },
  };

  // Para quien lo pega a mano en DevTools: deja también el JSON listo para
  // copiar (Runtime.evaluate / el valor de retorno de la expresión ya trae
  // el objeto tal cual para la automatización).
  console.log(JSON.stringify(resultado, null, 2));
  return resultado;
})();
