// Scrapeo diario de contactos nuevos para Piloto LATAM — combina 2
// fuentes en un solo endpoint (Vercel Hobby limita a 12 funciones
// serverless, así que se consolidan aquí en vez de un archivo por
// fuente). Antes se llamaba cron-scrape-apollo.js; se renombró el
// 2026-09-07 al agregar Hunter como segunda fuente.
//
// 1. Apollo (_apollo.js) — descubre PERSONAS por seniority/país en LatAm,
//    búsqueda gratis + 1 crédito por correo revelado. Fuente principal
//    cuando hay créditos disponibles (se renuevan el 28 de septiembre).
// 2. Hunter.io (_hunter.js) — busca por DOMINIO de empresa ya conocido
//    (lista en _hunterDominios.js). Agregado el 2026-09-07 porque Apollo
//    se quedó sin créditos y Hunter sí da acceso a su API en el plan
//    gratis (Snov.io, Lusha, Kaspr y Adapt.io no la dan sin pagar).
//
// Las 2 fuentes corren en la misma invocación y sus resultados se suman;
// si una se queda sin crédito/dominios pendientes, la otra sigue.
const { getDb } = require("./_mongo");
const { buscarPersonas, buscarPersonasAlianzas, obtenerCreditosLead, NIVELES_APOLLO } = require("./_apollo");
const { procesarPersonasApollo } = require("./_leadsProcessorEmpresa");
const { procesarDominiosHunter } = require("./_leadsProcessorHunter");
const { actualizarTopeCampania } = require("./_smartlead");
const { reciclarLeadsAntiguos } = require("./_leadsReciclaje");

// 25, no 100: cada candidato NUEVO hace 2 llamadas de red en serie
// (revelar correo + Smartlead) y cuando la mayoría de la página son
// nuevos (territorio recién alcanzado por la progresión de niveles) 100
// candidatos se pasan de los 60s que da Vercel — causó un
// FUNCTION_INVOCATION_TIMEOUT real el 2026-09-09. El workflow de GitHub
// Actions ya reintenta hasta 10 veces por día (hasta 250 candidatos de
// margen con este tamaño), así que bajar esto no reduce el volumen diario
// alcanzable, solo evita que una sola corrida se pase del límite.
const PER_PAGE = 25;

// Las cuentas de envío son compartidas entre Google Maps, Piloto LATAM
// y (desde el 2026-09-21) también Alianzas. Pedido explícito del usuario
// el 2026-09-09: "la prioridad en volumen de correos a enviar era
// primero piloto latam y luego google maps".
//
// Rebalanceado el 2026-09-22 tras quedar en 5 cuentas sanas (se cayeron
// ia@ y advisory@, se agregó info@qi-vanta.com) — pool real de 5×40=200/
// día. Antes GM normal=50/ampliado=100 + LATAM=190 ya sumaban 290,
// arriba del pool viejo de 240; con Alianzas encima (compartiendo 3 de
// las 5 cuentas) la sobre-suscripción era peor. Nuevo reparto, respetando
// la prioridad LATAM > GM > Alianzas y sumando exacto 200: LATAM 130
// (fuera de este archivo, vía Smartlead directo), GM normal 50/ampliado
// 70, Alianzas 20 (puesto directo en Smartlead, no cambia dinámicamente
// desde aquí). Ver BUG REAL del 2026-09-18: con el ampliado en 240 (el
// cupo COMPLETO), Google Maps se comió todo el pool y Piloto LATAM mandó
// CERO ese día pese a tener cientos de leads en progreso — "sin leads
// NUEVOS que agregar" no es lo mismo que "sin nada que enviar".
const TOPE_GOOGLE_MAPS_NORMAL = 50;
const TOPE_GOOGLE_MAPS_AMPLIADO = 70;

// Progresión automática de niveles (país + banda de tamaño de empresa) —
// pedido explícito del usuario el 2026-09-08: "cuando termines de
// recorrer todo méxico menos de 1000 empleados brincaremos de 1000 a
// 2000, luego de 2 mil a 3 mil, y luego iremos a otros países de latam".
// NIVELES_APOLLO (en _apollo.js) ya trae el orden completo — México
// primero, cada país en sus 3 bandas de tamaño. Cuando un nivel se agota
// (la búsqueda ya no encuentra candidatos ahí), se avanza solo al
// siguiente, sin que haga falta pedirlo de nuevo cada vez.
//
// Registra el saldo real de créditos de Apollo antes y después de
// revelar, y lo guarda en Mongo (colección "auditoriaCreditosApollo") —
// pedido explícito del usuario el 2026-09-08: "como garantizas que no se
// gastarán en balde" tras el episodio de los 2,541 créditos sin
// explicación clara. Esto convierte la garantía en algo verificable con
// datos de Apollo mismos, no en una promesa del código.
async function correrApollo(db, opciones = {}) {
  const esAlianza = Boolean(opciones.alianzas);
  const cursorId = esAlianza ? "cursorAlianzas" : "cursorLatam";
  let campana = esAlianza
    ? { campaignId: process.env.SMARTLEAD_CAMPAIGN_ID_ALIANZAS_NUEVOS || "4093546", campaignKey: "alianzas", campaignName: "Alianzas" }
    : {};
  const buscar = esAlianza ? buscarPersonasAlianzas : buscarPersonas;
  const estadoCol = db.collection("estadoApollo");
  const estadoGuardado = await estadoCol.findOne({ _id: cursorId });
  // nivelIndex no existía antes del 2026-09-08 (progresión país+tamaño) —
  // si el documento es de antes, usa 0 (México, banda 1-1000) sin tronar.
  const estado = { nivelIndex: estadoGuardado?.nivelIndex ?? 0, pagina: estadoGuardado?.pagina ?? 1 };
  const nivel = NIVELES_APOLLO[estado.nivelIndex % NIVELES_APOLLO.length];

  // 2026-12-10: España tiene su propia campaña (horario de Madrid, copy en
  // español de España). Alianzas se queda en LATAM: se salta el nivel España.
  if (nivel.pais === "spain") {
    if (esAlianza) {
      const siguienteIndex = (estado.nivelIndex + 1) % NIVELES_APOLLO.length;
      await estadoCol.updateOne({ _id: cursorId }, { $set: { nivelIndex: siguienteIndex, pagina: 1 } }, { upsert: true });
      return { nivel, saltado: "Alianzas no capta en España", avanzoDeNivel: true, siguienteNivel: NIVELES_APOLLO[siguienteIndex], correosEnviados: 0, detenidoPorErrores: false };
    }
    campana = { campaignId: "4812903", campaignKey: "espana", campaignName: "Qi-Vanta | España | Nuevos" };
  }

  const creditosAntes = await obtenerCreditosLead().catch((err) => {
    console.error("No se pudo consultar créditos de Apollo antes de la corrida:", err.message);
    return null;
  });

  const { totalEncontrados, personas } = await buscar({
    page: estado.pagina,
    perPage: PER_PAGE,
    paises: [nivel.pais],
    rangosEmpleados: [nivel.banda],
  });

  if (!personas.length) {
    // Se agotó este nivel (país+tamaño) — avanza al siguiente de la lista.
    const siguienteIndex = (estado.nivelIndex + 1) % NIVELES_APOLLO.length;
    await estadoCol.updateOne({ _id: cursorId }, { $set: { nivelIndex: siguienteIndex, pagina: 1 } }, { upsert: true });
    const siguienteNivel = NIVELES_APOLLO[siguienteIndex];
    return {
      nivel, totalEncontrados, sinCandidatosEnNivel: true, avanzoDeNivel: true,
      siguienteNivel, correosEnviados: 0, detenidoPorErrores: false,
    };
  }

  const stats = await procesarPersonasApollo(db.collection("leads"), personas, campana);

  // Si quedaron candidatos nuevos sin procesar en esta página (tope de
  // MAX_NUEVOS_POR_CORRIDA en _leadsProcessorEmpresa.js), NO avanza de
  // página — la próxima corrida vuelve a pedir la misma página, el dedup
  // por apolloId salta a los que ya se procesaron y sigue con los que
  // faltaron, sin perder ninguno.
  if (!stats.detenidoPorErrores && !stats.quedaronPendientes) {
    await estadoCol.updateOne({ _id: cursorId }, { $set: { nivelIndex: estado.nivelIndex, pagina: estado.pagina + 1 } }, { upsert: true });
  }

  const creditosDespues = await obtenerCreditosLead().catch((err) => {
    console.error("No se pudo consultar créditos de Apollo después de la corrida:", err.message);
    return null;
  });

  const creditosGastados = creditosAntes && creditosDespues ? creditosDespues.consumed - creditosAntes.consumed : null;
  const intentosQuePudieronCobrar = stats.revelados + (stats.sinCorreoApollo || 0); // revelar sin correo aún puede cobrar 1 crédito "demográfico" según Apollo, por eso se incluye
  await db.collection("auditoriaCreditosApollo").insertOne({
    fecha: new Date(),
    campaignKey: esAlianza ? "alianzas" : campana.campaignKey || "piloto_latam",
    nivel,
    paginaUsada: estado.pagina,
    creditosAntes,
    creditosDespues,
    creditosGastados,
    correosEnviados: stats.correosEnviados,
    intentosQuePudieronCobrar,
    cuadra: creditosGastados === null ? null : creditosGastados <= intentosQuePudieronCobrar,
  });

  return { nivel, paginaUsada: estado.pagina, totalEncontrados, creditosGastados, ...stats };
}

module.exports = async function handler(req, res) {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    res.status(401).json({ error: "No autorizado." });
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    const db = await getDb();

    // Prioridad explícita: la ventana actual de Apollo se destina primero a
    // partners tecnológicos para Alianzas; Piloto LATAM no consume esos
    // créditos mientras haya esta prioridad activa.
    const apollo = await correrApollo(db, { alianzas: true }).catch((err) => {
      console.error("Error en fase Apollo/Alianzas:", err);
      return { error: err.message, correosEnviados: 0, detenidoPorErrores: true };
    });

    const hunter = process.env.HUNTER_API_KEY
      ? await procesarDominiosHunter(db).catch((err) => {
          console.error("Error en fase Hunter:", err);
          return { error: err.message, correosEnviados: 0, detenidoPorCuota: true, sinDominiosPendientes: false };
        })
      : { sinLlaveConfigurada: true, correosEnviados: 0, detenidoPorCuota: true, sinDominiosPendientes: false };

    const correosEnviados = (apollo.correosEnviados || 0) + (hunter.correosEnviados || 0);
    const hunterAgotado = Boolean(hunter.detenidoPorCuota || hunter.sinDominiosPendientes || hunter.sinLlaveConfigurada);
    const detenidoPorErrores = Boolean(apollo.detenidoPorErrores) && hunterAgotado;

    const topeGoogleMapsDeseado = detenidoPorErrores ? TOPE_GOOGLE_MAPS_AMPLIADO : TOPE_GOOGLE_MAPS_NORMAL;
    const ajusteGoogleMaps = await actualizarTopeCampania(process.env.SMARTLEAD_CAMPAIGN_ID, topeGoogleMapsDeseado).catch((err) => {
      console.error("No se pudo ajustar el tope de Google Maps:", err.message);
      return { error: err.message };
    });

    // Reciclaje de leads viejos — pedido explícito del usuario el
    // 2026-09-10: cuando Apollo (créditos agotados, no solo "sin
    // candidatos en este nivel") Y Hunter se quedan sin nada nuevo,
    // reescribe a los leads más antiguos ya contactados ofreciéndoles un
    // servicio de Qi-Vanta distinto al que ya recibieron. Solo Piloto
    // LATAM (confirmado explícitamente con el usuario) — Google Maps
    // sigue teniendo ciudades/giros nuevos que explorar vía Apify.
    const reciclaje = detenidoPorErrores
      ? await reciclarLeadsAntiguos(db).catch((err) => {
          console.error("Error en fase de reciclaje:", err);
          return { error: err.message };
        })
      : { omitido: true, motivo: "Apollo/Hunter todavía tienen candidatos nuevos, no hace falta reciclar." };

    console.log("Piloto LATAM — Apollo:", JSON.stringify(apollo), "| Hunter:", JSON.stringify(hunter), "| Tope Google Maps:", JSON.stringify(ajusteGoogleMaps), "| Reciclaje:", JSON.stringify(reciclaje));
    res.status(200).json({ apollo, hunter, correosEnviados, detenidoPorErrores, ajusteGoogleMaps, reciclaje });
  } catch (err) {
    console.error("Error en cron-scrape-empresas:", err);
    res.status(500).json({ error: err.message || "Error en el scrapeo diario de Piloto LATAM." });
  }
};
