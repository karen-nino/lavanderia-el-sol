/**
 * Historial de encendidos a mano (`maquina_encendidos_manuales`, mig. 183):
 * cuánto estuvo prendida una máquina sin nota. Con una nota en curso no se
 * abre renglón: ese tiempo ya lo cuenta la vuelta de la nota.
 */

/**
 * Abre el renglón de un encendido a mano, si no hay uno abierto y ninguna nota
 * en curso usa la máquina.
 * @param {object} db pool o client
 * @param {number} maquinaId
 * @param {{ origen: 'app'|'fuera', usuarioId?: number|null }} datos
 */
export async function abrirEncendidoManual(db, maquinaId, { origen, usuarioId = null }) {
  await db.query(
    `INSERT INTO maquina_encendidos_manuales (maquina_id, origen, usuario_id)
     SELECT $1, $2, $3
      WHERE NOT EXISTS (SELECT 1 FROM maquina_encendidos_manuales
                         WHERE maquina_id = $1 AND apagada_at IS NULL)
        AND NOT EXISTS (
          SELECT 1 FROM notas n
           WHERE n.estado IN ('EN_ESPERA', 'LAVANDO', 'SECANDO')
             AND EXISTS (SELECT 1 FROM nota_cargas nc
                          WHERE nc.nota_id = n.id
                            AND (nc.lavadora_id = $1 OR nc.secadora_id = $1)))
     ON CONFLICT (maquina_id) WHERE apagada_at IS NULL DO NOTHING`,
    [maquinaId, origen, usuarioId]
  );
}

/**
 * Cierra (ahora) los encendidos a mano abiertos de estas máquinas. Sin ids,
 * cierra todos los abiertos.
 * @param {object} db pool o client
 * @param {number[]|null} maquinaIds
 */
export async function cerrarEncendidosManuales(db, maquinaIds = null) {
  if (maquinaIds == null) {
    await db.query('UPDATE maquina_encendidos_manuales SET apagada_at = NOW() WHERE apagada_at IS NULL');
    return;
  }
  const ids = maquinaIds.map(Number).filter(Number.isInteger);
  if (ids.length === 0) return;
  await db.query(
    `UPDATE maquina_encendidos_manuales SET apagada_at = NOW()
      WHERE apagada_at IS NULL AND maquina_id = ANY($1)`,
    [ids]
  );
}
