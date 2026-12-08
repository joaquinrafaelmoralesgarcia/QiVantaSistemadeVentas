// Lunes solo por la tarde. Pedido del usuario el 2026-12-07: "si has envios
// los lunes pero mas tarde 1pm en adelante".
//
// Smartlead tiene UNA sola ventana horaria para todos los dias (08:00-19:00),
// no una por dia. El horario base es martes a viernes; esto agrega el lunes
// (dia 1) solo cuando ya es lunes >= 13:00 en CDMX y lo quita en cualquier
// otro momento. Idempotente: solo escribe si el horario actual no coincide.
//
// Lo dispara el cron de Vercel (vercel.json -> /api/cron-monitor-campanas?
// accion=horario-lunes, lunes 19:00 UTC y martes 01:30 UTC). Primero se puso
// en GitHub Actions, pero el 2026-12-07 GitHub no lo disparo ni una vez.
const BASE = "https://server.smartlead.ai/api/v1";
const CAMPANAS = { "4093533": "Piloto LATAM", "4093546": "Alianzas" };
const HORA_LUNES = 13;

async function api(metodo, ruta, body) {
  const res = await fetch(`${BASE}${ruta}?api_key=${encodeURIComponent(process.env.SMARTLEAD_API_KEY)}`, {
    method: metodo, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`${metodo} ${ruta} -> ${res.status} ${txt.slice(0, 200)}`);
  try { return JSON.parse(txt); } catch { return txt; }
}

function ahoraCdmx(fecha = new Date()) {
  const partes = new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(fecha);
  return { dia: partes.find((p) => p.type === "weekday").value, hora: Number(partes.find((p) => p.type === "hour").value) };
}

async function ajustarHorarioLunes(fecha = new Date()) {
  const { dia, hora } = ahoraCdmx(fecha);
  // Tope 19h = fin de la ventana de envio; despues hay que QUITAR el lunes o
  // el lunes siguiente saldria desde las 08:00.
  const dias = dia === "Mon" && hora >= HORA_LUNES && hora < 19 ? [1, 2, 3, 4, 5] : [2, 3, 4, 5];
  const resultado = { cdmx: `${dia} ${hora}h`, diasDeseados: dias, campanas: [], errores: 0 };
  for (const [id, nombre] of Object.entries(CAMPANAS)) {
    try {
      const c = await api("GET", `/campaigns/${id}`);
      const h = c.scheduler_cron_value || {};
      const actuales = [...(h.days || [])].map(Number).sort();
      if (JSON.stringify(actuales) === JSON.stringify(dias)) { resultado.campanas.push(`${nombre}: sin cambio`); continue; }
      await api("POST", `/campaigns/${id}/schedule`, {
        timezone: h.tz || "America/Mexico_City",
        days_of_the_week: dias,
        start_hour: h.startHour || "08:00",
        end_hour: h.endHour || "19:00",
        min_time_btw_emails: c.min_time_btwn_emails || 10,
        max_new_leads_per_day: c.max_leads_per_day || 100,
      });
      resultado.campanas.push(`${nombre}: ${JSON.stringify(actuales)} -> ${JSON.stringify(dias)}`);
    } catch (e) { resultado.errores++; resultado.campanas.push(`${nombre}: ERROR ${e.message}`); }
  }
  return resultado;
}

module.exports = { ajustarHorarioLunes };
