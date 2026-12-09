import I from "../components/Icons.jsx";

// ─── HELP CONTENT ───
const HELP_CONTENT = [
  {
    id: "pedidos", title: "Pedidos", icon: <I.Clipboard s={20} />,
    sections: [
      {
        title: "Filtrar pedidos",
        content: "Usa las pills de la parte superior para filtrar por estado: Total, Pendientes o Recogidos.",
        steps: ["Selecciona una fecha con los botones Hoy / Mañana / Pasado o el calendario", "Combina filtros de estado y fecha para encontrar pedidos concretos"],
        tip: "Las pills muestran el recuento de pedidos en cada estado",
      },
      {
        title: "Buscar clientes",
        content: "La barra de busqueda permite encontrar clientes por nombre, telefono o email.",
        steps: ["Escribe al menos 2 caracteres para iniciar la busqueda", "Pulsa en un resultado para abrir la ficha del cliente"],
      },
      {
        title: "Estados de pedidos",
        content: "Cada pedido pasa por un pipeline de estados con codigo de color.",
        steps: [
          "Sin empezar (gris) — pedido recibido",
          "En preparacion (azul) — en el obrador",
          "Listo para recoger (naranja) — terminado",
          "Recogido (verde) — entregado al cliente",
        ],
        tip: "Tambien existen los estados No acude (rojo) e Incidencia (marron) para situaciones especiales",
      },
      {
        title: "Avanzar estado (pipeline)",
        content: "Cada tarjeta tiene un boton de 1-tap que avanza al siguiente estado del pipeline.",
        steps: ["Pulsa el boton con el nombre del siguiente estado", "Confirma el cambio en el dialogo que aparece"],
        tip: "El pipeline sigue el orden: Sin empezar → En preparacion → Listo para recoger → Recogido",
      },
      {
        title: "Cambiar estado manualmente",
        content: "El boton ··· abre un selector con todos los estados posibles.",
        steps: ["Pulsa ··· en la tarjeta del pedido", "Selecciona el estado deseado", "Confirma el cambio"],
      },
      {
        title: "Seleccion multiple (bulk)",
        content: "Permite cambiar el estado de varios pedidos a la vez.",
        steps: ["Pulsa Seleccionar en la barra de filtros", "Marca los pedidos que quieras", "Usa la barra flotante inferior para elegir el nuevo estado"],
        tip: "Solo se muestran los estados comunes a todos los pedidos seleccionados",
      },
      {
        title: "Detalle del pedido",
        content: "Pulsa en una tarjeta para abrir el modal de detalle con toda la informacion.",
        steps: ["Edita las notas pulsando en el area de texto", "Cambia la fecha de entrega pulsando en la fecha", "Modifica los productos con el boton Modificar productos", "Marca o desmarca como pagado pulsando el badge €/PAGADO"],
      },
      {
        title: "Ficha de cliente",
        content: "Al buscar un cliente y seleccionarlo, se abre su ficha con historial de pedidos.",
        steps: ["Pulsa el icono de edicion para modificar nombre, telefono o email", "Pulsa el enlace externo para abrir la ficha en Notion"],
      },
      {
        title: "Telefono y WhatsApp",
        content: "Pulsa el numero de telefono de un pedido para ver opciones de contacto.",
        steps: ["Llamar abre el marcador del telefono", "WhatsApp abre una conversacion directa"],
        tip: "Al marcar un pedido como Listo para recoger, se ofrece enviar un aviso automatico por WhatsApp",
      },
      {
        title: "Toggle de datos sensibles",
        content: "El toggle 'Ver/Ocultar datos' junto a la barra de busqueda muestra u oculta los importes y numeros de telefono en las tarjetas y modales.",
        tip: "Los datos estan ocultos por defecto para proteger la privacidad de los clientes",
      },
      {
        title: "Marcar como pagado",
        content: "Cada tarjeta tiene un boton € Pago / Pagado en la zona de acciones (junto al pipeline y al picker de estado). Tambien puedes cambiarlo desde el modal de detalle y la vista de Produccion.",
        steps: ["Pulsa el boton € Pago para marcar como pagado, o Pagado para desmarcar", "Confirma el cambio en el dialogo que aparece", "El cambio se guarda en Notion automaticamente"],
        tip: "El badge PAGADO en el nombre del pedido es solo informativo — usa el boton de la zona de acciones para cambiar el estado de pago",
      },
      {
        title: "Imprimir",
        content: "El boton de impresora en la cabecera imprime la lista de pedidos filtrada actual.",
        tip: "La impresion usa un formato optimizado para A4",
      },
    ],
  },
  {
    id: "nuevo", title: "Nuevo Pedido", icon: <I.Plus s={20} />,
    sections: [
      {
        title: "Paso 1: Datos del Pedido",
        content: "El formulario se divide en dos pasos. En el primer paso seleccionarás todos los datos relativos al pedido en sí:",
        steps: [
          "Selecciona un cliente o escribe uno nuevo. Si no existe se creará en Notion.",
          "Agrega productos desde el buscador o lista de frecuentes, y ajusta las unidades.",
          "Añade notas si lo necesitas y marca si el cliente ya lo ha dejado pagado.",
        ],
        tip: "Necesitas al menos un cliente y un producto seleccionado para avanzar al paso 2",
      },
      {
        title: "Pegar pedido (importar de WhatsApp)",
        content: "El boton Pegar pedido permite importar pedidos directamente desde WhatsApp usando IA. Acepta texto, capturas de pantalla y dictado por voz.",
        steps: [
          "Pulsa el boton Pegar pedido debajo de los productos para abrir el modal de importacion",
          "Pega el texto del mensaje de WhatsApp en el area de texto, o arrastra/pega una captura de pantalla",
          "Para capturas: arrastra una imagen al area de drop, pega desde el portapapeles (Cmd+V / Ctrl+V) o selecciona un archivo",
          "Pulsa Analizar para que la IA extraiga los datos del pedido (cliente, productos, cantidades, fecha)",
        ],
        tip: "Si el telefono del remitente coincide con un cliente existente, se selecciona automaticamente. Si no existe, se marcara como NUEVO",
      },
      {
        title: "Dictado por voz",
        content: "El boton Dictar permite transcribir audio reproduciendo un mensaje de voz de WhatsApp cerca del microfono del dispositivo.",
        steps: [
          "Pulsa Dictar para abrir el visualizador de escucha a pantalla completa",
          "Reproduce el audio de WhatsApp cerca del microfono — la transcripcion aparece en tiempo real",
          "Pulsa Parar cuando termine el audio",
          "Revisa y edita el texto transcrito antes de pulsar Analizar",
        ],
        tip: "Requiere permiso de microfono y reconocimiento de voz en Chrome. En Safari el dictado no esta disponible",
      },
      {
        title: "Revisar resultado del analisis",
        content: "Tras analizar, el sistema muestra una preview con los datos extraidos y un badge de confianza (alta, media o baja).",
        steps: [
          "Revisa el cliente, productos y cantidades detectados",
          "Los productos reconocidos del catalogo aparecen marcados; los no reconocidos muestran un aviso",
          "Pulsa Aplicar para pre-rellenar el formulario con los datos extraidos",
          "Ajusta manualmente cualquier dato antes de continuar al paso 2",
        ],
        tip: "Puedes combinar texto e imagen en el mismo analisis para mayor precision",
      },
      {
        title: "Sugerencias inteligentes de fecha",
        content: "Al pasar al paso 2, el sistema analiza la produccion de los proximos 7 dias y sugiere las mejores fechas de entrega basandose en los productos del carrito.",
        steps: [
          "Las sugerencias aparecen como chips encima del selector de fecha",
          "Cada chip muestra el dia, los productos en comun con tu carrito y las unidades previstas",
          "Pulsa un chip para seleccionar esa fecha automaticamente",
          "Si no hay coincidencias de productos, no se muestran sugerencias",
        ],
        tip: "Las sugerencias priorizan dias donde ya se van a producir los mismos productos que has seleccionado, para optimizar la produccion del obrador",
      },
      {
        title: "Paso 2: Fecha de Entrega y Creacion",
        content: "En el segundo paso podras seleccionar exclusivamente la fecha y hora.",
        steps: [
          "Pulsa en Siguiente: Elegir fecha cuando termines con los productos.",
          "Revisa las sugerencias inteligentes de fecha si aparecen, o selecciona manualmente.",
          "Selecciona el dia con los atajos Hoy / Manana / Pasado o usa el calendario.",
          "Si te equivocas, usa el boton 'Volver a datos del pedido' para retroceder e introducir cambios.",
          "Pulsa Crear pedido para enviar todo."
        ],
        tip: "El pedido siempre se crea con estado Sin empezar.",
      },
    ],
  },
  {
    id: "produccion", title: "Produccion", icon: <I.Store s={20} />,
    sections: [
      {
        title: "Seleccionar fecha",
        content: "Elige el dia para ver la produccion agregada.",
        steps: ["Usa los botones Hoy / Mañana / Pasado o el calendario"],
      },
      {
        title: "Filtros: Pendiente vs Todo el dia",
        content: "Controla que pedidos se incluyen en el recuento.",
        steps: ["Pendiente — resta los pedidos ya Listo para recoger y Recogido", "Todo el dia — muestra la produccion total sin descontar"],
        tip: "Usa Pendiente para saber cuanto queda por preparar",
      },
      {
        title: "Barra de resumen",
        content: "Muestra el total de productos distintos y unidades pendientes.",
        steps: ["Pulsa Desplegar/Contraer para expandir o colapsar todos los productos a la vez"],
      },
      {
        title: "Productos y pedidos",
        content: "Cada producto muestra la cantidad total y los pedidos que lo contienen.",
        steps: ["Pulsa un producto para ver los pedidos asociados", "Pulsa un pedido para abrir su detalle completo"],
        tip: "El badge de cada producto muestra el total de unidades",
      },
      {
        title: "Planificar produccion",
        content: "Encima de los filtros hay un desplegable para introducir la carga de produccion del dia. El sistema compara tu plan con los pedidos existentes y calcula automaticamente cuantas unidades quedan disponibles para venta directa (excedente = plan − pedidos). El plan se guarda solo, se comparte entre dispositivos y es el que usa el bot cuando le preguntas que sobra hoy.",
        steps: [
          "Pulsa la barra verde Planificar produccion para abrir el desplegable",
          "El chevron del header indica el estado: abajo = cerrado, arriba = abierto",
          "Pulsa de nuevo el header para cerrar el desplegable en cualquier momento",
        ],
        tip: "Pulsa el boton circular con la i (ℹ) en el header para ver una explicacion detallada dentro de la propia seccion",
      },
      {
        title: "Anadir productos al plan",
        content: "Dentro del desplegable abierto puedes buscar productos del catalogo o usar los accesos rapidos.",
        steps: [
          "Escribe en el buscador para filtrar productos del catalogo",
          "Pulsa un resultado para anadirlo con cantidad 1",
          "Si no hay productos aun, aparecen pills de acceso rapido con los productos frecuentes",
          "Cuando ya hay productos, los accesos rapidos aparecen como pills pequenas debajo de la lista",
        ],
      },
      {
        title: "Ajustar cantidades",
        content: "Cada producto tiene un stepper (+/−) para modificar las unidades planificadas.",
        steps: [
          "Pulsa + para aumentar la cantidad planificada",
          "Pulsa − para reducir. Si llega a 0, el producto se elimina del plan",
          "El numero central muestra la cantidad actual con animacion",
          "Si el producto tiene pedidos, veras el texto X en pedidos debajo del nombre",
        ],
        tip: "Junto al stepper aparece un badge de excedente cuando hay pedidos para ese producto",
      },
      {
        title: "Interpretar los badges de excedente",
        content: "Cada producto con pedidos muestra un badge de color junto al stepper que indica la diferencia entre lo planificado y lo reservado.",
        steps: [
          "Badge verde (+N) — sobran N unidades para venta directa",
          "Badge rojo (−N) — faltan N unidades para cubrir los pedidos",
          "Badge gris (0) — la produccion cubre exactamente los pedidos, sin excedente",
        ],
        tip: "Ejemplo: si planificas 6 brownies y hay 3 en pedidos, el badge mostrara +3 en verde (3 disponibles para venta)",
      },
      {
        title: "Resumen con el desplegable cerrado",
        content: "Al cerrar el desplegable, el header muestra un resumen compacto con los totales del plan.",
        steps: [
          "El subtitulo del header muestra: X plan · Y pedidos · Z disp.",
          "Debajo del header se despliega la lista de productos con Plan, Pedidos y badge de excedente",
          "Pulsa en cualquier parte del header para volver a abrir y editar",
        ],
      },
      {
        title: "Persistencia de datos",
        content: "Los datos del plan se guardan automaticamente en tu navegador (localStorage) para cada dia.",
        steps: [
          "Cada dia tiene su propio plan independiente",
          "Los datos se mantienen al recargar la pagina o cerrar el navegador",
          "Los planes de mas de 7 dias se eliminan automaticamente para no acumular datos",
          "Al cambiar de fecha en el selector, se carga el plan correspondiente a ese dia",
        ],
        tip: "Los datos solo se guardan en tu navegador, no en Notion. Si cambias de dispositivo o borras datos del navegador, los planes se pierden",
      },
    ],
  },
  {
    id: "seguimiento", title: "Seguimiento", icon: <I.Phone s={20} />,
    sections: [
      {
        title: "Pagina publica para clientes",
        content: "Los clientes pueden consultar el estado de sus pedidos en la pagina de seguimiento.",
        steps: ["El cliente introduce su numero de telefono", "Se muestran sus pedidos con estado, fecha y productos", "La pagina es accesible en pedidos.example.com/seguimiento"],
        tip: "No requiere login ni contrasena — solo el numero de telefono",
      },
      {
        title: "Incrustar en WordPress",
        content: "La pagina de seguimiento puede incrustarse en tu web de WordPress como iframe.",
        tip: "En modo iframe se ocultan automaticamente el logo y el fondo para integrarse con tu web",
      },
    ],
  },
  {
    id: "bot", title: "Bot Telegram", icon: <I.Send s={20} />,
    sections: [
      {
        title: "Que es y como entrar",
        content: "El bot de Telegram (@obrador_alertas_bot) es el asistente del obrador: responde preguntas sobre pedidos, produccion y clientes, crea pedidos y envia avisos automaticos. Se usa desde el grupo 'Vynia — Alertas'.",
        steps: [
          "Pide a Javi el enlace de invitacion al grupo de Telegram",
          "Escribe al bot con lenguaje normal, como a una persona",
          "Tambien acepta notas de voz (max 2 min) y fotos de pedidos de WhatsApp",
        ],
        tip: "No hace falta aprender comandos: 'que pedidos hay manana?' funciona tal cual",
      },
      {
        title: "Consultas y comandos rapidos",
        content: "Pregunta lo que necesites: pedidos de un dia, facturacion (la caja del mostrador de SumUp, de un dia o de un periodo como 'junio'), produccion, excedente, horario, historial de un cliente, ventas de un producto o metricas del mes.",
        steps: [
          "/hoy y /manana — pedidos del dia",
          "/produccion — que hay que hornear hoy",
          "/facturacion, /caja o /tpv — caja del mostrador de hoy (o 'cuanto se facturo en junio?' para un periodo)",
          "/sobra — excedente con texto listo para tu difusion de WhatsApp",
          "/dormidos — clientes que llevan tiempo sin pedir",
          "/horario — horario de la semana",
          "/ceo — metricas del mes de ENCARGOS (nuevos clientes, ticket medio...)",
          "/albaran — registrar la foto de un albaran de recepcion",
          "/receta — subir el PDF de una receta para el recetario",
          "/cierre — registrar la hoja de fin de jornada (produccion del dia)",
          "/informe — ver el informe del dia (o /informe 2026-07-08 para otro dia), con boton para fijar el snapshot",
          "/ingrediente — dar de alta un ingrediente nuevo en trazabilidad (añade ❄ o 'refrigerado' si va en frio)",
          "/proveedor — dar de alta un proveedor nuevo en trazabilidad",
          "/fallo — reportar una averia o algo que no funciona (ej: '/fallo las tarjetas salen sin nombre de producto'): Javi recibe el aviso y el sistema de averias lo revisa",
        ],
        tip: "Las consultas libres tambien valen: 'cuantos bollos se vendieron el mes pasado?', 'cuantos encargos hubo en junio?'",
      },
      {
        title: "Crear pedidos desde el bot",
        content: "Tres formas: escribirlo ('Apunta pedido de Maria: 2 brownies para el sabado'), dictarlo por nota de voz, o reenviar una captura de WhatsApp con el pedido del cliente. En las capturas, el bot lee el telefono de la cabecera del chat y localiza al cliente aunque no aparezca su nombre.",
        steps: [
          "Si falta algo (la fecha, el nombre...), el bot te dice lo que ya ha leido y te pregunta SOLO lo que falta — respondele sin repetir el pedido ('para el lunes')",
          "El bot responde con un resumen del pedido y botones de confirmacion",
          "El bot NO apunta como nota lo que dijo el cliente. Si quieres una nota, pulsa '📝 Añadir nota', escribela y se mostrara en el resumen; si no, confirma directamente (o responde 'no' a la pregunta de la nota)",
          "Pulsa Confirmar para crearlo o Descartar para cancelar — nada se crea sin confirmar",
          "Tras crearlo, te da un enlace de WhatsApp con la confirmacion lista para enviar al cliente",
          "Hogazas: si pides 'una hogaza' (rustica o de miel) el bot coge SIEMPRE la normal; para la de 1 kg dilo expresamente ('1 kg de hogaza' / 'un kilo')",
          "Unos segundos despues de crearlo, el bot re-verifica que los productos quedaron bien guardados en Notion; si algo fallo y no lo puede arreglar solo, te avisa en el chat para que lo revises en la app",
        ],
        tip: "Los pedidos creados por el bot llevan la nota 'Nota creada por el bot' (seguida de lo que añadas al confirmar) — buscala en Notas para distinguirlos",
      },
      {
        title: "Cambiar estados y pagos",
        content: "Puedes gestionar pedidos existentes sin abrir la app.",
        steps: [
          "'Marca el 2458 como recogido' — cambia el estado con confirmacion",
          "'El 2450 esta pagado' — marca el pago",
          "Al marcar Listo para recoger, el bot da el enlace de WhatsApp para avisar al cliente",
        ],
      },
      {
        title: "Recepcion de albaranes y recetas",
        content: "El bot tambien recoge documentos para la trazabilidad: albaranes de proveedor (foto) y recetas (PDF). Los lee y los deja como borrador para que se revisen en la web; el bot solo captura y acusa recibo.",
        steps: [
          "Albaran: escribe /albaran y despues manda la foto — mejor como archivo/documento sin comprimir, asi se leen bien los numeros de lote (si la mandas como foto normal, Telegram le baja la calidad)",
          "El bot responde 'Albaran recibido y leido (N lineas)' → revisalo en la web, pestaña Recepciones",
          "Receta: escribe /receta y despues manda el PDF (como archivo/documento)",
          "El bot responde 'Receta recibida y leida' → revisala en la web, pestaña Recetas",
          "Cierre del dia: escribe /cierre y manda la foto de la hoja de fin de jornada (pedidos y sobrante por producto)",
          "El bot responde 'Hoja del dia … recibida y leida (N productos)' → revisala en la web, pestaña Cierres, y confirma para generar las producciones del dia",
          "Si ese dia ya estaba cerrado, el bot te dice 'Ese dia ya esta cerrado' y no guarda nada: para repetir la foto hay que descartar el cierre antes, y eso lo hace Javi",
          "Informe del dia: escribe /informe (o /informe 2026-07-08 para otro dia) → el bot te da el informe formateado; pulsa '🔒 Fijar' para congelar el snapshot del dia",
          "Atajo sin comando: manda la foto con un pie de texto que diga que es ('el cierre de hoy', 'albaran de Mercadona') y el bot la enruta sola. Si mandas una foto sin pie y no parece un pedido, te pregunta con botones si es albaran o cierre",
          "Alta rapida de catalogo: /ingrediente Harina de teff ❄ (el ❄ o 'refrigerado' = va en frio) o /proveedor Molino del Sur → el bot pide confirmacion y lo crea; los alergenos se completan despues en la web",
        ],
        tip: "Cada comando espera UN documento: /albaran → una foto, /receta → un PDF, /cierre → una foto/hoja. Reenviar el mismo fichero NO duplica nada. Si algo no se lee bien, queda guardado igual para revisar a mano; solo tienes que repetir el comando",
      },
      {
        title: "Mensajes automaticos",
        content: "El bot avisa solo, sin que nadie le pregunte.",
        steps: [
          "07:00 — resumen del dia (solo dias de apertura): pedidos, encargos previstos, caja del mostrador de ayer, produccion, recogidas con enlace de aviso (con hora exacta, o con la franja si la nota dice 'por la mañana' / 'por la tarde' / 'a mediodia'), y las notas escritas en los pedidos de hoy",
          "07:00 — recordatorio de trazabilidad: foto de cada albaran que llegue (/albaran) y la hoja de fin de jornada al terminar (/cierre); si el informe de ayer tiene huecos (temperaturas, cierre sin confirmar...), lo avisa",
          "A la hora de cierre — pedidos sin recoger, con enlace de recordatorio por cliente. Si no queda ninguno, un breve \"Todo recogido\" (asi se sabe que el aviso funciona)",
          "Dias 1 y 15 — radar de clientes dormidos",
          "Dia 1 — cierre de mes con las metricas completas",
          "02:00 y 03:30 — resultado del backup y de la revision nocturna de datos",
        ],
        tip: "Si un dia laborable NO llega el resumen de las 07:00, algo falla: avisa a Javi",
      },
      {
        title: "Setup y administracion (Javi)",
        content: "Configuracion tecnica del bot para administradores.",
        steps: [
          "Autorizar un usuario nuevo: cuando escriba al bot en privado, llegara su user_id al grupo — añadirlo a TG_USERS en api/_telegram.js (la unica fuente de ids: de ahi salen todas las allow-lists) y desplegar",
          "Quien puede que: cualquier miembro del grupo puede CONSULTAR (pedidos, produccion, caja, informe…), pero crear o modificar pedidos, albaranes, cierres y altas solo lo pueden hacer las personas de TG_USERS (hoy Javi y Elena). Al resto el bot les responde que esa accion esta reservada",
          "Re-registrar el webhook (tras cambiar comandos o rotar el secreto): snippet de consola documentado en CLAUDE.md, seccion Alertas Telegram",
          "Logs: Vercel → proyecto de Vercel de la app → Logs, filtrar tg.message",
          "Manual completo: BD Referencias de Notion → 'Bot Telegram Vynia — Instrucciones y manual de uso'",
        ],
      },
    ],
  },
  {
    id: "general", title: "General", icon: <I.Gear s={20} />,
    sections: [
      {
        title: "Modo Live vs Demo",
        content: "El boton LIVE/DEMO en la cabecera alterna entre datos reales y datos de prueba.",
        steps: ["LIVE — conectado a Notion (datos reales)", "DEMO — datos de ejemplo sin conexion"],
        tip: "El modo Demo se activa automaticamente si no hay conexion con la API",
      },
      {
        title: "Sincronizacion y recarga",
        content: "La app se sincroniza con Notion de varias formas.",
        steps: ["Automaticamente al volver a la pestaña del navegador", "Cada 2 minutos mientras la pestaña esta activa", "Manualmente con el boton de recarga en la cabecera", "Un cambio hecho desde otro movil o desde el bot aparece solo en menos de 2 minutos, sin recargar"],
      },
      {
        title: "Si la app da un error",
        content: "No todos los errores significan lo mismo, y desde v2.62 la app los trata distinto.",
        steps: [
          "Si el aviso habla de sesion o te devuelve a la pantalla de acceso: pide un enlace nuevo por email, tu sesion ha caducado",
          "Si es otro error (no carga, no guarda): NO te va a echar. Espera unos segundos y vuelve a intentarlo; suele ser un corte momentaneo",
          "Antes cualquier fallo del sistema de acceso te sacaba de la app aunque tu sesion estuviera bien, y habia que pedir un enlace por email para volver a entrar. Eso ya no pasa",
        ],
        tip: "Si un error se repite varias veces seguidas, reportalo con /fallo desde Telegram: asi queda registrado y Javi lo ve.",
      },
      {
        title: "Version y changelog",
        content: "Pulsa el numero de version bajo el logo para ver las notas de la ultima actualizacion.",
      },
      {
        title: "Tooltips (ayuda rapida)",
        content: "Todos los botones tienen textos de ayuda.",
        steps: ["En escritorio: pasa el cursor por encima", "En movil: manten pulsado ~0.4 segundos"],
        tip: "El tooltip desaparece solo tras 1.5 segundos en movil",
      },
      {
        title: "Banner de actualizacion",
        content: "Cuando hay una nueva version desplegada, aparece un banner en la parte inferior.",
        steps: ["Pulsa Actualizar para recargar con la ultima version"],
      },
      {
        title: "Horario del negocio",
        content: "Configura los dias y horas de apertura de tu obrador para que las sugerencias de fecha de entrega sean mas precisas.",
        steps: [
          "Abre el menu hamburguesa y pulsa Horario del negocio",
          "Activa o desactiva cada dia de la semana con el toggle",
          "Para los dias abiertos, ajusta la hora de apertura y cierre. Si tu obrador tiene horario partido (manana y tarde), pulsa Anadir segundo tramo para configurar el segundo horario.",
          "Los cambios se guardan automaticamente y se sincronizan entre dispositivos",
          "Al crear un nuevo pedido, las sugerencias inteligentes de fecha excluiran automaticamente los dias cerrados",
        ],
        tip: "Si no configuras el horario, el sistema asume que abres todos los dias (comportamiento por defecto). Los dias marcados como cerrados se muestran tachados en el selector de fecha, pero puedes seleccionarlos manualmente si lo necesitas.",
      },
    ],
  },
];

export default HELP_CONTENT;
