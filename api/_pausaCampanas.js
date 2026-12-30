// Pausa solicitada hasta el 11 de enero de 2027, hora de Ciudad de México.
const FIN_PAUSA = Date.parse("2027-01-11T00:00:00-06:00");

function enviosEnPausa(fecha = new Date()) {
  return fecha.getTime() < FIN_PAUSA;
}

function exigirEnviosHabilitados() {
  if (enviosEnPausa()) throw new Error("Envíos en pausa hasta el 11 de enero de 2027 (CDMX).");
}

module.exports = { enviosEnPausa, exigirEnviosHabilitados };
