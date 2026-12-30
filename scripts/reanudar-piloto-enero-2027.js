// Reactiva únicamente Piloto LATAM, que estaba activa al solicitar la pausa.
const { enviosEnPausa } = require("../api/_pausaCampanas");
const ID = "4093533";

async function main() {
  const ahora = new Date();
  const fecha = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ahora);
  const parte = (tipo) => fecha.find((p) => p.type === tipo).value;
  const hora = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", hour: "numeric", hourCycle: "h23" }).format(ahora));
  if (enviosEnPausa(ahora) || parte("year") !== "2027" || parte("month") !== "01" || parte("day") !== "11" || hora < 13) {
    console.log("Fuera de la fecha y hora de reanudación.");
    return;
  }
  const key = process.env.SMARTLEAD_API_KEY;
  if (!key) throw new Error("Falta SMARTLEAD_API_KEY.");
  const base = `https://server.smartlead.ai/api/v1/campaigns/${ID}`;
  const consulta = await fetch(`${base}?api_key=${encodeURIComponent(key)}`);
  if (!consulta.ok) throw new Error(`Consulta Smartlead HTTP ${consulta.status}`);
  const campana = await consulta.json();
  if (campana.status !== "PAUSED") {
    console.log(`Se conserva el estado ${campana.status}.`);
    return;
  }
  const respuesta = await fetch(`${base}/status?api_key=${encodeURIComponent(key)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "START" }),
  });
  if (!respuesta.ok) throw new Error(`Reanudación Smartlead HTTP ${respuesta.status}`);
  console.log("Se solicitó reactivar Piloto LATAM.");
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
