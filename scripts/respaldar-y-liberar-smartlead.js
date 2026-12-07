// Respalda en Mongo (coleccion smartlead_respaldo) cada lead de Smartlead y
// despues libera cupo de leads del plan. Pedido del usuario el 2026-12-06:
// "guarda todo lo necesario en mongo para futuras busquedas y seguimiento y
// libera borrando todo lo que puedas de smartlead". El plan de $39 tiene un
// tope de ~2,000 leads activos en la cuenta (habia 2,017) y Smartlead
// rechazaba toda importacion nueva.
//
// Que se borra:
//   - Campanas "ZZ Canario ..." completas (pruebas de entrega; su resultado
//     ya vive en Mongo, coleccion canario_resultados).
//   - Google Maps y Laboratorios: todos los leads (pausadas, Apify cancelado).
//   - Piloto LATAM y Alianzas: solo leads COMPLETED o BLOCKED SIN categoria
//     (sin respuesta/interes marcado). Se conservan INPROGRESS y cualquier
//     lead con categoria, para no cortar seguimientos ni conversaciones.
// Nada se borra sin estar antes respaldado en Mongo.
//
//   node scripts/respaldar-y-liberar-smartlead.js --dry   # solo cuenta
//   node scripts/respaldar-y-liberar-smartlead.js         # respalda y borra
const fs = require("fs");
const path = require("path");
for (const line of fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, "").trim();
}
try { require("dns").setServers(["8.8.8.8", "1.1.1.1"]); } catch {}
const { MongoClient } = require("mongodb");

const DRY = process.argv.includes("--dry");
const B = "https://server.smartlead.ai/api/v1";
const K = process.env.SMARTLEAD_API_KEY;
const PRINCIPALES = { "4093533": "piloto_latam", "4093546": "alianzas" };
const SE_VACIAN = { "4093547": "google_maps", "4093548": "laboratorios" };
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(metodo, ruta) {
  for (let intento = 0; intento < 5; intento++) {
    const res = await fetch(`${B}${ruta}${ruta.includes("?") ? "&" : "?"}api_key=${K}`, { method: metodo });
    if (res.status === 429) { await pausa(3000 * (intento + 1)); continue; }
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    if (!res.ok) throw new Error(`${metodo} ${ruta.split("?")[0]} -> ${res.status} ${txt.slice(0, 150)}`);
    await pausa(250);
    return json;
  }
  throw new Error(`${metodo} ${ruta} -> 429 persistente`);
}

async function leadsDe(id) {
  const todos = [];
  for (let offset = 0; ; offset += 100) {
    const r = await api("GET", `/campaigns/${id}/leads?offset=${offset}&limit=100`);
    const d = r.data || [];
    todos.push(...d);
    if (d.length < 100) break;
  }
  return todos;
}

(async () => {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const resp = client.db(process.env.MONGODB_DB || "qivanta_chatbot").collection("smartlead_respaldo");
  await resp.createIndex({ campaignId: 1, email: 1 }, { unique: true });
  const r = { respaldados: 0, canariosBorrados: 0, campanasVaciasBorradas: 0, leadsBorrados: 0, conservados: 0, otrasCampanas: [], errores: 0 };

  async function respaldar(c, l) {
    const lead = l.lead || {};
    await resp.updateOne({ campaignId: String(c.id), email: (lead.email || "").toLowerCase() }, { $set: {
      campaignId: String(c.id), campaignName: c.name, campaignKey: PRINCIPALES[c.id] || SE_VACIAN[c.id] || "canario",
      email: (lead.email || "").toLowerCase(), nombre: lead.first_name || "", empresa: lead.company_name || "",
      smartleadLeadId: lead.id, campaignLeadMapId: l.campaign_lead_map_id, status: l.status,
      leadCategoryId: l.lead_category_id ?? null, customFields: lead.custom_fields || {},
      creadoEnSmartlead: l.created_at, respaldadoEn: new Date(),
    } }, { upsert: true });
    r.respaldados++;
  }

  const campanas = await api("GET", "/campaigns");
  console.log(`${DRY ? "SIMULACION" : "EJECUTANDO"} — ${campanas.length} campanas en Smartlead`);
  let i = 0;
  for (const c of campanas) {
    i++;
    if (i % 20 === 0) console.log(`AVANCE ${Math.round((i * 100) / campanas.length)}% (${i}/${campanas.length}) ${JSON.stringify(r)}`);
    const id = String(c.id);
    const esCanario = /^ZZ Canario/i.test(c.name || "");
    try {
      if (esCanario) {
        const ls = await leadsDe(id);
        for (const l of ls) if (!DRY) await respaldar(c, l);
        if (!DRY) await api("DELETE", `/campaigns/${id}`);
        if (ls.length) r.canariosBorrados++; else r.campanasVaciasBorradas++;
        continue;
      }
      if (!PRINCIPALES[id] && !SE_VACIAN[id]) { r.otrasCampanas.push(`${id} ${c.status} ${c.name}`); continue; }
      const ls = await leadsDe(id);
      for (const l of ls) {
        const borrable = SE_VACIAN[id] || (["COMPLETED", "BLOCKED"].includes(l.status) && l.lead_category_id == null);
        if (!DRY) await respaldar(c, l);
        if (!borrable) { r.conservados++; continue; }
        if (!DRY) await api("DELETE", `/campaigns/${id}/leads/${l.lead.id}`);
        r.leadsBorrados++;
      }
      console.log(`${c.name}: ${ls.length} leads revisados`);
    } catch (e) { r.errores++; console.error(`ERROR campana ${id}: ${e.message}`); }
    if ((r.canariosBorrados + r.campanasVaciasBorradas) % 100 === 0 && esCanario) console.log(JSON.stringify(r));
  }
  console.log(JSON.stringify(r, null, 2));
  await client.close();
})().catch((e) => { console.error("ERR", e.message); process.exit(1); });
