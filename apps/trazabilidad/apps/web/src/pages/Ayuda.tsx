// Manual de uso dentro de la propia app.
//
// Escrito para Elena, no para quien construyó el modelo: el circuito primero
// («qué hago cada día»), y después una sección por pestaña. Cada sección tiene
// su ancla (#recepciones, #cierres…) para poder enlazarla desde la pantalla
// correspondiente.
//
// Es texto, no datos: se puede imprimir y colgar en el obrador.
import { useEffect, useState } from 'react';
import { SEGUNDOS_LECTURA_TIPICOS } from '../lib/lectura';
import { Link, useLocation } from 'react-router-dom';
import { BRAND, ESTADO } from '../constants/brand';
import { N, SECCIONES } from '../constants/secciones';
import { btnSecundarioStyle, cardStyle, h2Style, inputStyle, mutedTextStyle } from '../styles/shared';
import { TituloPantalla } from '../components/ui';
import { I } from '../components/Icons';
import { useMarca } from '../auth/MarcaProvider';

const URL_BOT = 'https://t.me/TU_BOT_O_GRUPO'; // marcador: aquí va el enlace de invitación del bot (no se publica el real)

// Texto de lectura: cuerpo cómodo, ancho de línea limitado.
const proseStyle = { fontSize: '15.5px', lineHeight: 1.6, maxWidth: '75ch' };

function Seccion({
  id,
  titulo,
  children,
}: {
  id: string;
  titulo: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} style={{ ...cardStyle, scrollMarginTop: '5rem', marginBottom: '1.25rem' }}>
      <h2 style={h2Style}>{titulo}</h2>
      <div style={proseStyle}>{children}</div>
    </section>
  );
}

// Paso numerado del circuito diario.
function Paso({ n, titulo, children }: { n: number; titulo: string; children: React.ReactNode }) {
  return (
    <li style={{ display: 'flex', gap: '0.8rem', alignItems: 'flex-start' }}>
      <span
        aria-hidden
        style={{
          flexShrink: 0,
          width: 28,
          height: 28,
          borderRadius: '50%',
          background: BRAND.accent,
          color: BRAND.secundario,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontWeight: 700,
          fontSize: '0.9rem',
        }}
      >
        {n}
      </span>
      <span>
        <strong>{titulo}</strong>
        <div style={{ marginTop: '0.15rem' }}>{children}</div>
      </span>
    </li>
  );
}

function Aviso({ children, color = ESTADO.atencion }: { children: React.ReactNode; color?: string }) {
  return (
    <p
      style={{
        ...cardStyle,
        padding: '0.7rem 1rem',
        margin: '0.6rem 0',
        borderLeft: `3px solid ${color}`,
        fontSize: '0.92rem',
      }}
    >
      {children}
    </p>
  );
}

export function Ayuda() {
  const { tieneBot, tieneHistorico } = useMarca();
  const [buscar, setBuscar] = useState('');

  // Llegar desde otra pantalla con «Cómo funciona esto» trae el ancla en la
  // URL, pero React Router no hace el scroll por su cuenta: al montar la
  // página el navegador ya no dispara el salto nativo.
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash]);

  const secciones = [
    { id: 'circuito', nombre: 'El día a día' },
    { id: 'recepciones', nombre: N('recepciones') },
    { id: 'cierres', nombre: N('cierres') },
    { id: 'controles', nombre: N('controles') },
    { id: 'incidencias', nombre: N('incidencias') },
    { id: 'lotes', nombre: N('lotes') },
    { id: 'informes', nombre: N('informes') },
    { id: 'catalogo', nombre: N('catalogo') },
    { id: 'recetas', nombre: N('recetas') },
    ...(tieneHistorico ? [{ id: 'historico', nombre: 'Histórico' }] : []),
    ...(tieneBot ? [{ id: 'bot', nombre: 'El bot de Telegram' }] : []),
    { id: 'problemas', nombre: 'Si algo va mal' },
  ];

  const filtradas = buscar.trim()
    ? secciones.filter((s) => s.nombre.toLowerCase().includes(buscar.trim().toLowerCase()))
    : secciones;

  return (
    <>
      <TituloPantalla
        titulo="Ayuda"
        sub="Cómo se usa Traza: el circuito del día y qué se hace en cada pestaña"
      />

      <p style={{ ...cardStyle, ...proseStyle, padding: '0.9rem 1.15rem', margin: '0 0 1rem' }}>
        <strong>Traza es el cuaderno de trazabilidad del obrador.</strong> Guarda de dónde vino cada
        ingrediente, qué se hizo cada día y con qué lotes, para poder responder al inspector de
        sanidad sin buscar en papeles. Lo que tú haces en el obrador se captura con una{' '}
        <strong>foto</strong> ({tieneBot ? 'por el bot de Telegram o desde aquí' : 'desde el móvil o el ordenador, con el botón de subir foto'}
        ); lo que se revisa y se confirma se hace <strong>aquí</strong>.
      </p>

      <nav
        className="no-imprimir"
        style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '1rem', alignItems: 'center' }}
      >
        {filtradas.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className="btn-sec"
            style={{
              ...btnSecundarioStyle,
              // Fase 4 — medir.js contaba estos enlaces de navegación (saltan a
              // un #ancla, son control de índice, no prosa) por debajo de 44px:
              // el minHeight:40 de aquí pisaba el 44 de btnSecundarioStyle.
              minHeight: 44,
              padding: '0.4rem 0.85rem',
              fontSize: '0.85rem',
              textDecoration: 'none',
            }}
          >
            {s.nombre}
          </a>
        ))}
        <input
          type="search"
          value={buscar}
          onChange={(e) => setBuscar(e.target.value)}
          placeholder="Buscar sección…"
          aria-label="Buscar sección de la ayuda"
          // minHeight:44 ya venía de ...inputStyle (no se pisaba); se deja
          // explícito para que quede claro que es intencional, no heredado.
          style={{ ...inputStyle, minHeight: 44, padding: '0.4rem 0.85rem', fontSize: '0.85rem', minWidth: 170 }}
        />
      </nav>

      <Seccion id="circuito" titulo="El día a día">
        <p style={{ marginTop: 0 }}>
          <strong>Dónde está cada pantalla:</strong> en el móvil, las de cada día están en la barra de abajo y el
          resto ({SECCIONES.filter((x) => !x.movil).map((x) => x.nombre).join(', ')}, esta Ayuda y Salir) dentro de{' '}
          <strong>Más</strong>. En el ordenador las pestañas van arriba, y en <strong>Más</strong> está lo que no
          cabe. La Ayuda también es el icono «?» de arriba a la derecha.
        </p>
        <ol className="plana" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', margin: 0 }}>
          <Paso n={1} titulo="Llega mercancía → foto del albarán">
            {tieneBot ? (
              <>
                Por Telegram: manda la foto con un pie que diga «albarán», o escribe{' '}
                <code>/albaran</code> y luego la foto. Mejor <strong>como archivo</strong> (📎 →
                Archivo, no Foto): así no se comprime y se leen los números de lote. También
                puedes subirla desde la pestaña <Link to="/recepciones">{N('recepciones')}</Link>.
              </>
            ) : (
              <>
                En la pestaña <Link to="/recepciones">{N('recepciones')}</Link>, botón <strong>Subir foto del
                albarán</strong>: haz la foto con el móvil o elige una imagen o un PDF.
              </>
            )}
          </Paso>
          <Paso n={2} titulo={`Se repasa en ${N('recepciones')}`}>
            Aquí, en la pestaña <Link to="/recepciones">{N('recepciones')}</Link>, se coteja la foto con
            lo que ha leído la app y se confirma. Al confirmar <strong>se crean los lotes</strong>{' '}
            de cada ingrediente.
          </Paso>
          <Paso n={3} titulo="Al acabar el día → foto de la hoja de jornada">
            {tieneBot ? (
              <>
                Por Telegram, con pie «cierre», o <code>/cierre</code> y la foto. También desde
                la pestaña <Link to="/cierres">{N('cierres')}</Link>.
              </>
            ) : (
              <>
                En la pestaña <Link to="/cierres">{N('cierres')}</Link>, botón <strong>Subir foto de la hoja</strong>.
              </>
            )}
          </Paso>
          <Paso n={4} titulo={`Se repasa en ${N('cierres')}`}>
            En la pestaña <Link to="/cierres">{N('cierres')}</Link> se comprueban productos y cantidades, se añade a
            mano lo que la hoja no recogiera, y se confirma. Al confirmar{' '}
            <strong>se crea el lote interno</strong> de cada producto de ese día.
          </Paso>
          <Paso n={5} titulo="Se fija el informe del día">
            En la pestaña <Link to="/informes">{N('informes')}</Link>, botón <strong>Fijar informe</strong>. Eso
            guarda el día tal cual, para siempre. <strong>Hasta que no lo fijas no se puede
            imprimir</strong> — y el papel del inspector tiene que salir de ahí.
          </Paso>
        </ol>
        <Aviso color={ESTADO.exito}>
          Regla corta: <strong>{tieneBot ? 'fotos al bot' : 'fotos con el botón de subir'}, repasos en la web,
          y fijar el informe al final del día.</strong> Si un día no da tiempo, lo pendiente aparece en{' '}
          {N('hoy')}, en «Te toca».
        </Aviso>
      </Seccion>

      <Seccion id="recepciones" titulo={`${N('recepciones')} — lo que entra de proveedor`}>
        <p>
          Cada albarán que fotografías aparece aquí esperando revisión. Al abrirlo ves la foto al
          lado de lo que la app ha leído: proveedor, fecha, y una línea por producto con su número de
          lote y su caducidad.
        </p>
        <ul>
          <li>
            <strong>Al subir la foto desde aquí</strong>, el albarán se abre enseguida con{' '}
            <strong>«Leyendo el albarán…»</strong> y los productos aparecen solos en unos{' '}
            {SEGUNDOS_LECTURA_TIPICOS} segundos. No hace falta esperar: puedes subir el siguiente, y en la
            lista ese albarán lleva «leyendo…». Mientras lee no se puede confirmar. Si al cabo de unos
            minutos pone <strong>«sin leer»</strong>, la lectura no terminó: añade los productos a mano
            mirando la foto, o descártalo y vuelve a subirla.
          </li>
          <li>
            Si un ingrediente no está en el catálogo, usa <strong>«sugerir ingrediente»</strong> o{' '}
            <strong>«+ crear»</strong> ahí mismo; la app aprende ese nombre para la próxima vez.
          </li>
          <li>
            <strong>Temperatura a la recepción</strong>: si venía algo refrigerado, apunta el rango.
            Si no venía nada de frío, «No aplica».
          </li>
          <li>
            <strong>La fecha es la de recepción de la mercancía</strong>, no la del albarán, si no
            coinciden.
          </li>
          <li>
            Si pones una <strong>caducidad anterior a esa fecha</strong>, la app te avisa: casi
            siempre es un mes o un año mal tecleados. El aviso no te impide guardar —puede ser un
            fresco que llegó pasado—, solo te pide que lo mires.
          </li>
          <li>
            <strong>La compra de Mercadona</strong>: en esta misma pestaña, botón{' '}
            <strong>Subir ticket de Mercadona</strong> (foto del ticket completo, entero y derecho).
            La app lee qué compraste y te deja una línea por producto, pero el ticket <em>no</em> trae
            los números de lote ni las caducidades: esos los escribes tú copiándolos de la etiqueta o
            del envase. {tieneBot ? 'Si quieres que las fotos de las etiquetas queden junto al ticket, el ticket y las etiquetas se mandan por el bot (primero el ticket y luego una etiqueta por producto): desde la web, de momento, solo se sube el ticket.' : 'De momento desde la web solo se sube el ticket, no las fotos de las etiquetas.'}
          </li>
          <li>
            Al <strong>Confirmar</strong> se crean los lotes. A partir de ahí ya no se edita: una
            corrección queda registrada aparte, con su motivo.
          </li>
          <li>
            <strong>«+ Añadir producto»</strong>, debajo de la tabla: para un producto que la app no
            ha leído (el documento salió ilegible, es un ticket de compra, o falta una línea).
            Escribes el texto, eliges el ingrediente y pones nº de lote y caducidad, igual que en
            las demás líneas. No se guarda nada hasta que pulsas <strong>Guardar cambios</strong> o{' '}
            <strong>Confirmar</strong>, y queda anotado que esa línea la añadiste tú.
          </li>
          <li>
            <strong>«Quitar»</strong>, en cada línea: para un producto que venía en el papel pero{' '}
            <em>no llegó en la caja</em>. Te pide el motivo. Si el albarán ya estaba confirmado, la
            línea no se borra: se marca como quitada —con tu motivo— y su lote deja de poder abrirse.
          </li>
          <li>
            <strong>«Ya confirmados»</strong>, debajo de la lista de la izquierda: ahí están los
            albaranes que ya diste por buenos. Los abres para quitarles un producto o para{' '}
            <strong>anular el albarán entero</strong> (por ejemplo si se fotografió dos veces).
          </li>
        </ul>
        <Aviso>
          Si el albarán se leyó mal del todo, <strong>descártalo</strong> (pide un motivo) y vuelve a
          mandar la foto. Es mejor eso que confirmar datos que no cuadran. Y si un lote de ese
          albarán <strong>ya lo abriste o ya lo usaste</strong> para producir, la app no te dejará
          quitarlo ni anularlo: eso ya no es un error de papeleo, es una corrección — dínoslo a Javi
          o corrígelo desde {N('informes')}.
        </Aviso>
      </Seccion>

      <Seccion id="cierres" titulo={`${N('cierres')} — lo que se produce cada día`}>
        <p>
          Aquí llega la foto de la hoja de fin de jornada, con los pedidos y el sobrante de cada
          producto. Repasas y confirmas: se crea el lote interno de cada producto de ese día (por
          ejemplo <code>BOLLITOS-20260609</code>).
        </p>
        <ul>
          <li>
            <strong>Al subir la foto de la hoja</strong>, se abre enseguida con{' '}
            <strong>«Leyendo la hoja…»</strong> y las líneas aparecen solas en unos{' '}
            {SEGUNDOS_LECTURA_TIPICOS} segundos. Mientras lee no se puede cerrar el día. Si pone{' '}
            <strong>«sin leer»</strong>, añade los productos a mano o descarta la hoja y vuelve a subirla.
          </li>
          <li>
            <strong>«+ Añadir producto»</strong>: para lo que la hoja no recogió, o lo que hiciste de
            más (bollos, barras…). Eliges el producto y metes las cantidades.
          </li>
          <li>
            Si una línea no se puede resolver (no se entiende el producto o la cantidad), queda como
            pendiente y sale marcada en el informe: no se inventa nada.
          </li>
          <li>
            <strong>«Cerrar un día a mano»</strong>: para el día que no tienes la foto de la hoja.
            Eliges el día, se abre un cierre vacío y escribes cada producto con sus pedidos y su
            sobrante. Se cierra igual que el de la foto, con <strong>«Cerrar el día»</strong>; aquí cada
            línea tiene que llevar producto y cantidad. No se puede cerrar un día que aún no ha llegado.
          </li>
          <li>
            Un día = un cierre, venga de foto o a mano. Si reenvías la misma foto, no se duplica. Si subes otra hoja para un día
            que ya tiene una esperando revisión, la app te lo dice: descarta la que sobra antes de subir
            la nueva (o cambia la fecha en «Hoja del día» si era de otro día).
          </li>
          <li>
            <strong>«Líneas pendientes de días ya cerrados»</strong>: son las líneas de la hoja que
            no dieron ninguna producción al cerrar (la foto no se leyó bien, o faltaba el producto o
            la cantidad). Mientras sigan ahí, el informe de ese día las cuenta como «producción sin
            registrar». Para cada una tienes dos salidas:
            <ul>
              <li>
                <strong>Dar de alta</strong>: sí se produjo. Eliges el producto y la cantidad y se
                crea el lote interno de ese día. Si te dice que ya hay una producción de ese
                producto ese día, esa línea era la misma: descártala.
              </li>
              <li>
                <strong>Descartar</strong>: era un garabato, un error de lectura o algo ya
                registrado. Te pide el <strong>motivo</strong> (obligatorio). No se borra nada: queda
                anotado quién, cuándo y por qué, y en el informe del día sale como «descartada», ya
                no como hueco.
              </li>
            </ul>
            Para decidir, usa <strong>«Ver la hoja de ese día»</strong> y compara con los pedidos y
            con lo ya registrado que aparecen debajo del día. «¿A qué producto se parece?» solo da
            una pista: no asigna nada. Si el informe de ese día ya estaba fijado, el papel guardado
            no cambia; para que refleje el descarte, vuelve a fijarlo desde {N('informes')}.
          </li>
        </ul>
      </Seccion>

      <Seccion id="controles" titulo={`${N('controles')} — lo que miden los termómetros y el cloro`}>
        <p>
          Cada día apuntas aquí lo que marcan los termómetros de la{' '}
          <strong>nevera</strong>, el <strong>arcón congelador</strong> y la{' '}
          <strong>vitrina</strong>, y el <strong>cloro del agua</strong>. Eliges el día, escribes
          los números y le das a guardar: un solo botón para los cuatro.
        </p>
        <ul>
          <li>
            <strong>Lo que no midas, déjalo en blanco.</strong> La app no se inventa un número
            nunca. Un día sin medir se ve como «sin medir», que es la verdad.
          </li>
          <li>
            <strong>Si sale un valor raro, se guarda igual</strong> y te lo marca en naranja. Ese es
            justo el registro que importa: si el arcón estaba a −8°, tiene que constar que estaba a
            −8°, no lo que debería marcar.
          </li>
          <li>
            <strong>Te equivocaste al teclear</strong>: botón «Corregir». Te pide el valor bueno y
            el motivo. El apunte de antes no se borra —se quedan los dos, con tu explicación— porque
            un registro que se puede borrar no vale ante el inspector.
          </li>
          <li>Un control ya anotado no se puede escribir dos veces el mismo día: se corrige.</li>
          <li>
            <strong>Cloro: hora de la toma y examen organoléptico.</strong> Junto al cloro puedes
            apuntar a qué hora tomaste el agua y si el examen organoléptico (aspecto, olor y sabor)
            es <em>conforme</em> o <em>no conforme</em>. Son opcionales y van siempre con la medición
            de cloro. Si marcas «no conforme», cuenta qué pasa en Observaciones. ¿Ya habías anotado
            el cloro sin esos datos? Usa «Corregir» y complétalos.
          </li>
        </ul>
        <Aviso>
          Esto no entra (todavía) en el informe del día que se imprime para sanidad: es una lista
          aparte, que se consulta en su pestaña. Si hace falta que salga en el papel del inspector,
          díselo a Javi.
        </Aviso>
      </Seccion>

      <Seccion id="incidencias" titulo={`${N('incidencias')} — lo que se rompe o se para en el obrador`}>
        <p>
          Cuando pasa algo que altera el día —se funde un fusible, se corta el agua, se avería un
          equipo— apúntalo aquí: <strong>qué pasó</strong>, <strong>a qué hora se resolvió</strong>{' '}
          y si <strong>afectó a la apertura</strong> (si ese día no se pudo abrir o se abrió tarde).
        </p>
        <ul>
          <li>
            <strong>¿Todavía no está resuelta?</strong> Deja la hora en blanco: queda como «sin
            resolver». Cuando se arregle, pulsa «Marcar resuelta» y pon la hora.
          </li>
          <li>
            <strong>Te equivocaste</strong>: botón «Corregir». Guarda la versión buena y pide el
            motivo. Lo de antes no se borra —se quedan las dos— porque un registro que se puede
            borrar no vale ante el inspector.
          </li>
          <li>Puede haber varias incidencias el mismo día. «Imprimir o PDF» saca el periodo que elijas.</li>
        </ul>
      </Seccion>

      <Seccion id="lotes" titulo={`${N('lotes')} — buscar y marcar aperturas`}>
        <p>Dos cosas distintas conviven en esta pestaña:</p>
        <ul>
          <li>
            <strong>Buscar por número de lote</strong> (de proveedor o interno): te dice de dónde
            vino ese lote, en qué elaboraciones entró y qué producciones lo consumieron. Es lo que se
            enseña si hay que retirar un producto.
          </li>
          <li>
            <strong>Buscar por nombre de ingrediente</strong>, en el mismo sitio: escribe «azúcar» o
            «almidón de maíz» y salen todos sus lotes, primero el que antes caduca, y desde ahí
            puedes abrir el envase o corregirle la caducidad. Da igual cómo pongas los acentos.
          </li>
          <li>
            <strong>«¿Qué se hizo un día concreto?»</strong>: pones la fecha y ves lo que se produjo
            ese día, con los lotes de ingrediente que entraron y lo que llegó de proveedor.
          </li>
          <li>
            <strong>«Marcar apertura»</strong>: cuando abres un envase, apunta el día. Si había otro
            lote del mismo ingrediente abierto, la app lo da por agotado automáticamente. La lista de
            abajo va <strong>por orden alfabético de ingrediente</strong> (y dentro de cada uno,
            primero el que antes caduca), para que encuentres el envase que acabas de abrir sin
            rebuscar.
          </li>
          <li>
            <strong>«Corregir caducidad»</strong>: si te equivocaste de mes o de año al apuntarla,
            cámbiala aquí. La app te pide por qué lo cambias y guarda la fecha vieja: nada se borra,
            porque el inspector tiene que poder ver qué ponía antes y quién lo corrigió. Si ese lote
            ya había entrado en alguna producción, te lo dice al guardar.
          </li>
          <li>
            <strong>«Corregir apertura»</strong>: úsalo si te equivocaste de fecha al abrir un envase, o
            si abriste uno sin apuntar que el anterior ya estaba abierto. Pones cuándo se abrió y, si ya
            se acabó, cuándo se agotó (la app propone el día en que abriste el otro envase). Si lo dejas
            sin fecha de apertura, vuelve a «sin abrir». También te pide el motivo y guarda las fechas
            viejas.
          </li>
        </ul>
        {tieneHistorico && (
          <Aviso>
            Si buscas un día anterior a esta app, no saldrá nada aquí: está en el{' '}
            <Link to="/historico">Histórico</Link>.
          </Aviso>
        )}
      </Seccion>

      <Seccion id="informes" titulo={`${N('informes')} — el parte del día y el papel del inspector`}>
        <p>
          El informe de un día reúne todo lo de esa fecha: producciones con su lote interno,
          recepciones, envases abiertos y los <strong>huecos</strong> (temperaturas pendientes,
          recepciones sin confirmar, cierre sin confirmar).
        </p>
        <ul>
          <li>
            <strong>Fijar informe</strong> guarda el día tal cual, con su versión. Es lo que deja
            constancia.
          </li>
          <li>
            <strong>Imprimir o PDF</strong> solo se activa cuando el día está fijado, y{' '}
            <strong>imprime el informe fijado</strong>, no lo que se ve en pantalla.
          </li>
          <li>
            Si después de fijar se corrige algo, la app avisa de que lo de pantalla ya no coincide
            con lo fijado. El papel sigue saliendo del fijado; si quieres que recoja los cambios,
            vuelve a fijar (queda como versión nueva, la anterior no se borra).
          </li>
          <li>
            <strong>Pedidos sin identificar</strong>: pedidos que llegaron de la app de pedidos con
            un nombre que no reconocemos. Vienen <strong>agrupados por nombre</strong>: dices una vez
            a qué producto corresponde ese nombre y se arreglan todos los pedidos que lo llevan — y
            los que lleguen después se identifican solos, sin volver a preguntarte. Si no es un
            producto de verdad, lo anulas: también se recuerda, así que los siguientes con ese mismo
            nombre entran anulados. Si te equivocaste, en <strong>«Nombres que se anulan solos»</strong>{' '}
            lo quitas y esos nombres vuelven a preguntarse (los pedidos ya anulados siguen anulados).
          </li>
        </ul>
        <Aviso color={ESTADO.error}>
          <strong>Por qué no se imprime la pantalla:</strong> un papel que no corresponde a un
          informe guardado no vale como registro. Por eso hay que fijar primero.
        </Aviso>
      </Seccion>

      <Seccion id="catalogo" titulo={`${N('catalogo')} — productos, ingredientes, proveedores y alérgenos`}>
        <p>
          El catálogo tiene tres listas: <strong>productos</strong> (lo que sale del horno y se
          vende), <strong>ingredientes</strong> y <strong>proveedores</strong>.
        </p>
        <p>
          <strong>Cada producto necesita su receta.</strong> Son dos cosas distintas y hace falta
          unirlas: la receta dice cómo se hace, y el producto es lo que aparece en la hoja de fin de
          jornada y en los pedidos. Al cerrar el día, la app guarda en cada producción la receta que
          el producto tenga asignada <em>en ese momento</em> — de ahí sale el árbol de trazabilidad
          del informe.
        </p>
        <ul>
          <li>
            <strong>«+ Nuevo producto»</strong> para dar de alta uno que no esté (por ejemplo, algo
            que empiezas a hacer). Después elige su receta en el desplegable de su tarjeta.
          </li>
          <li>
            Un producto <strong>sin receta</strong> sale marcado en ámbar. Se puede producir igual y
            no se pierde nada, pero <strong>ese día quedará con un hueco en el informe y no se podrá
            fijar</strong>. Si arriba pone «Hay N productos sin receta», eso es lo que hay que
            resolver antes de cerrar.
          </li>
          <li>
            Cambiar la receta de un producto <strong>no toca los días ya cerrados</strong>: cada
            producción se quedó con la receta que tenía cuando se cerró. El cambio vale de ahí en
            adelante.
          </li>
          <li>
            Si la receta que buscas no está en el desplegable, es que aún no está{' '}
            <strong>validada</strong> — ve a {N('recetas')} y termínala. Solo se pueden asignar recetas
            finales; las intermedias cuelgan de ellas.
          </li>
        </ul>
        <p>De cada ingrediente interesan sobre todo <strong>los alérgenos</strong>.</p>
        <ul>
          <li>
            Un ingrediente nuevo <strong>nace sin alérgenos declarados</strong> y aparece marcado en
            ámbar hasta que se completan. Es dato sanitario: nunca se rellena solo.
          </li>
          <li>
            <strong>«Ficha técnica»</strong>: subes el PDF o la foto de la ficha del proveedor y la
            app lee los alérgenos. Te los enseña <strong>con la frase de la ficha al lado</strong>{' '}
            para que veas de dónde sale cada uno. Repasas, quitas o añades lo que haga falta, y solo
            entonces se guardan.
          </li>
          <li>
            La app separa lo que la ficha dice que <strong>contiene</strong> de lo que solo advierte
            como <strong>trazas</strong> («puede contener»). Las trazas van a la nota, no a la lista
            de alérgenos, salvo que tú decidas lo contrario.
          </li>
          <li>
            La ficha se guarda: si el inspector pregunta de dónde salió un alérgeno, hay documento
            que lo respalda.
          </li>
        </ul>
        <Aviso color={ESTADO.error}>
          <strong>La app nunca guarda alérgenos sola.</strong> Que la lea ella es para no tener que
          teclearlos — no para no mirarlos. Una alergia mal apuntada hace daño de verdad.
        </Aviso>
      </Seccion>

      <Seccion id="recetas" titulo={N('recetas')}>
        <p>
          Las recetas dicen qué lleva cada producto, y son lo que permite saber qué lotes de
          ingrediente entraron en lo que hiciste. Se pueden subir en PDF ({tieneBot ? 'por el bot o desde aquí' : 'desde aquí'}) o
          crear a mano.
        </p>
        <ul>
          <li>
            Una receta nace en <strong>borrador</strong>: se resuelven sus líneas (qué ingrediente es
            cada una, cuánto) y luego se <strong>valida</strong>.
          </li>
          <li>
            Al validar, la receta <strong>se cierra</strong>: no se edita directamente, porque las
            producciones que la usaron quedaron atadas a ella y el inspector puede pedir ver qué
            llevaba. <strong>Antes de validar, la app avisa si falta el rendimiento</strong> o alguna
            cantidad; conviene rellenarlos entonces.
          </li>
          <li>
            <strong>Corregir receta</strong> (abre la receta validada y pulsa el botón) es la vía
            para cambiarle algo después —un rendimiento que faltaba, una cantidad, un ingrediente—.
            Te pide <em>por qué</em> y abre una <strong>copia editable</strong>: la receta validada
            sigue valiendo mientras tanto. Cuando la copia esté bien, «Validar corrección»: esa
            versión pasa a ser la vigente, los productos que tenían asignada la anterior pasan a
            usar la nueva, y la anterior queda guardada en el histórico. Si te arrepientes,
            «Cancelar corrección» y todo sigue como estaba. No hace falta borrar nada.
          </li>
          <li>
            Una corrección <strong>no cambia lo que la app guardó de días ya cerrados</strong>, pero
            si esos días aún no tienen el informe fijado, su trazabilidad se verá con la receta
            nueva; los informes ya fijados no cambian y el día mostrará un aviso de que difiere.
            Si cambias <em>ingredientes</em> de una receta con producción reciente, fija antes los
            informes de esos días.
          </li>
          <li>
            <strong>Duplicar</strong> sirve para variantes con otro nombre y para las
            sub-elaboraciones (por ejemplo las partes del Brookie).
          </li>
        </ul>
      </Seccion>

      {tieneHistorico && (
      <Seccion id="historico" titulo="Histórico (Nutrigestión)">
        <p>
          Todo lo registrado en el sistema anterior, hasta julio de 2026: lo que se produjo, lo que
          entró de proveedor y los registros diarios de temperaturas y tareas. Se puede filtrar por
          fechas y descargar en CSV.
        </p>
        <Aviso>
          Está <strong>aparte a propósito</strong>: son registros de otro sistema y no se mezclan con
          los de esta app, para que ante una inspección quede claro qué viene de dónde.
        </Aviso>
      </Seccion>
      )}

      {tieneBot && (
      <Seccion id="bot" titulo="El bot de Telegram">
        <p>
          El bot del grupo «Vynia — Alertas» es la parte que se usa con las manos ocupadas. Para
          trazabilidad:
        </p>
        <ul>
          <li>
            <code>/albaran</code> + foto — o la foto directamente con pie «albarán».
          </li>
          <li>
            <code>/cierre</code> + foto de la hoja — o la foto con pie «cierre».
          </li>
          <li>
            <code>/receta</code> + PDF de la receta.
          </li>
          <li>
            <code>/ingrediente Harina de teff ❄</code> y <code>/proveedor Molino del Sur</code> para
            dar de alta en el catálogo sin entrar aquí.
          </li>
          <li>
            <code>/informe</code> para ver el parte del día, con botón 🔒 Fijar.
          </li>
          <li>
            <code>/fallo</code> + lo que has visto, si algo no funciona bien.
          </li>
        </ul>
        <p style={mutedTextStyle}>
          Si la foto llega sin pie, el bot pregunta con botones si es albarán o cierre. Cada mañana a
          las 07:00 manda el recordatorio del día.{' '}
          <a href={URL_BOT} target="_blank" rel="noreferrer" style={{ color: BRAND.primario, fontWeight: 600 }}>
            Manual completo del bot
          </a>
          .
        </p>
      </Seccion>
      )}

      <Seccion id="problemas" titulo="Si algo va mal">
        <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          <div>
            <dt style={{ fontWeight: 700 }}>Un producto no me sale en el cierre</dt>
            <dd style={{ margin: '0.15rem 0 0 0' }}>
              Usa <strong>«+ Añadir producto»</strong>. Si el producto no está en el desplegable, no
              está en el catálogo todavía.
            </dd>
          </div>
          <div>
            <dt style={{ fontWeight: 700 }}>No puedo imprimir el informe</dt>
            <dd style={{ margin: '0.15rem 0 0 0' }}>
              Falta fijarlo. El botón Imprimir o PDF se activa después de <strong>Fijar informe</strong>.
            </dd>
          </div>
          <div>
            <dt style={{ fontWeight: 700 }}>Busco un día y sale vacío</dt>
            <dd style={{ margin: '0.15rem 0 0 0' }}>
              {tieneHistorico ? (
                <>
                  O ese día no se registró nada todavía, o es anterior a esta app — mira en el{' '}
                  <Link to="/historico">Histórico</Link>.
                </>
              ) : (
                <>Ese día no se registró nada todavía en esta app.</>
              )}
            </dd>
          </div>
          <div>
            <dt style={{ fontWeight: 700 }}>La app leyó mal el albarán</dt>
            <dd style={{ margin: '0.15rem 0 0 0' }}>
              Corrige a mano en la pantalla de revisión, o descarta el borrador y manda la foto otra
              vez (mejor como archivo, no como foto).
            </dd>
          </div>
          <div>
            <dt style={{ fontWeight: 700 }}>Confirmé algo que estaba mal</dt>
            <dd style={{ margin: '0.15rem 0 0 0' }}>
              No se borra: se corrige dejando constancia de quién, cuándo y por qué. Avisa a Javi.
            </dd>
          </div>
          <div>
            <dt style={{ fontWeight: 700 }}>Algo no funciona</dt>
            <dd style={{ margin: '0.15rem 0 0 0' }}>
              {tieneBot ? (
                <>
                  Cuéntalo por Telegram con <code>/fallo</code> y lo que has visto (qué pantalla, qué
                  esperabas). Llega directo al sistema de averías.
                </>
              ) : (
                <>Cuéntale a Javi qué pantalla era y qué esperabas ver.</>
              )}
            </dd>
          </div>
        </dl>
      </Seccion>

      <p className="no-imprimir" style={{ marginTop: '1.5rem' }}>
        <button
          type="button"
          className="icon-pop btn-sec"
          style={btnSecundarioStyle}
          onClick={() => window.print()}
        >
          {I.Imprimir({ s: 17 })}
          Imprimir esta ayuda
        </button>
      </p>
    </>
  );
}
