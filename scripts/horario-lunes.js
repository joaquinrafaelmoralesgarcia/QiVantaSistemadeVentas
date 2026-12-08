// Ejecucion manual del ajuste "lunes solo desde la 1pm". La logica vive en
// api/_horarioLunes.js; en produccion la dispara el cron de Vercel.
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
const { ajustarHorarioLunes } = require("../api/_horarioLunes");

ajustarHorarioLunes().then((r) => {
  console.log(JSON.stringify(r, null, 2));
  if (r.errores) process.exitCode = 1;
});
