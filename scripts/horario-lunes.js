// Lunes solo por la tarde. Pedido del usuario el 2026-12-07: "si has envios
// los lunes pero mas tarde 1pm en adelante" (antes, el mismo dia: "no envies
// campañas los lunes solo de martes a viernes").
//
// Smartlead tiene UNA sola ventana horaria para todos los dias de la semana
// (08:00-19:00), no una por dia. Por eso el horario base es martes a viernes
// y este script agrega el lunes (dia 1) solo cuando ya es lunes >= 13:00 en
// CDMX, y lo quita en cualquier otro momento. Es idempotente: se puede
// correr cuantas veces sea; solo escribe si el horario actual no coincide.
// Si otro script regresa el horario a [2,3,4,5] un lunes en la tarde, la
// siguiente corrida vuelve a meter el lunes.
//
//   node scripts/horario-lunes.js
const fs = require("fs");
const path = require("path");
const envPath = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "").trim();
  }
}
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

function ahoraCdmx() {
  const partes = new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date());
  return { dia: partes.find((p) => p.type === "weekday").value, hora: Number(partes.find((p) => p.type === "hour").value) };
}

(async () => {
  const { dia, hora } = ahoraCdmx();
  const lunesTarde = dia === "Mon" && hora >= HORA_LUNES;
  const dias = lunesTarde ? [1, 2, 3, 4, 5] : [2, 3, 4, 5];
  console.log(`CDMX ${dia} ${hora}h -> dias deseados ${JSON.stringify(dias)}`);
  let fallos = 0;
  for (const [id, nombre] of Object.entries(CAMPANAS)) {
    try {
      const c = await api("GET", `/campaigns/${id}`);
      const h = c.scheduler_cron_value || {};
      const actuales = [...(h.days || [])].map(Number).sort();
      if (JSON.stringify(actuales) === JSON.stringify(dias)) { console.log(`${nombre}: sin cambio`); continue; }
      await api("POST", `/campaigns/${id}/schedule`, {
        timezone: h.tz || "America/Mexico_City",
        days_of_the_week: dias,
        start_hour: h.startHour || "08:00",
        end_hour: h.endHour || "19:00",
        min_time_btw_emails: c.min_time_btwn_emails || 10,
        max_new_leads_per_day: c.max_leads_per_day || 100,
      });
      console.log(`${nombre}: ${JSON.stringify(actuales)} -> ${JSON.stringify(dias)}`);
    } catch (e) { fallos++; console.error(`${nombre}: ERROR ${e.message}`); }
  }
  if (fallos) process.exitCode = 1;
})();
