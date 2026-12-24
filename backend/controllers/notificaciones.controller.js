import pool from '../db/pool.js';

// ── GET /notificaciones ─────────────────────────────────────
/** Notificaciones de la sucursal de las últimas 24 h, de la más nueva a la más vieja. */
export const getNotificaciones = async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT n.id, n.tipo, n.mensaje, n.maquina_id, n.nota_folio, n.created_at,
              m.nombre AS maquina_nombre,
              TRIM(u.nombre || ' ' || COALESCE(u.apellido, '')) AS usuario_nombre
         FROM notificaciones n
         LEFT JOIN maquinas m ON m.id = n.maquina_id
         LEFT JOIN usuarios u ON u.id = n.usuario_id
        WHERE n.sucursal = $1
          AND n.created_at >= NOW() - INTERVAL '24 hours'
          AND NOT EXISTS (
            SELECT 1 FROM notificacion_descartes d
             WHERE d.notificacion_id = n.id AND d.usuario_id = $2
          )
          /* «Cobro pendiente» ya resuelto: su nota quedó pagada o se canceló. Las
             viejas no guardaban el folio: se toma del mensaje. */
          AND NOT (n.tipo = 'pago_desmarcado' AND COALESCE((
            SELECT x.estado_pago = 'PAGADO' OR x.estado = 'CANCELADA'
              FROM notas x
             WHERE x.sucursal = n.sucursal
               AND x.folio = COALESCE(n.nota_folio, substring(n.mensaje from '^La nota (\\S+) '))
               AND x.created_at <= n.created_at
             ORDER BY x.created_at DESC LIMIT 1
          ), FALSE))
          /* De una misma nota solo cuenta el último «Cobro pendiente». */
          AND NOT (n.tipo = 'pago_desmarcado' AND EXISTS (
            SELECT 1 FROM notificaciones y
             WHERE y.tipo = 'pago_desmarcado' AND y.sucursal = n.sucursal
               AND (y.created_at, y.id) > (n.created_at, n.id)
               AND COALESCE(y.nota_folio, substring(y.mensaje from '^La nota (\\S+) '))
                 = COALESCE(n.nota_folio, substring(n.mensaje from '^La nota (\\S+) '))
          ))
        ORDER BY n.created_at DESC`,
      [req.sucursal, req.user.id]
    );
    res.json(rows);
  } catch (err) {
    console.error('getNotificaciones error:', err);
    res.status(500).json({ message: 'No se pudieron cargar los avisos. Intenta de nuevo.' });
  }
};

// ── POST /notificaciones/:id/descartar ──────────────────────
/** Descarta la notificación solo para este usuario (no se borra). */
export const descartarNotificacion = async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: 'No se reconoció el aviso.' });
  try {
    const { rowCount } = await pool.query(
      'SELECT 1 FROM notificaciones WHERE id = $1 AND sucursal = $2',
      [id, req.sucursal]
    );
    if (rowCount === 0) return res.status(404).json({ message: 'Notificación no encontrada.' });

    await pool.query(
      `INSERT INTO notificacion_descartes (notificacion_id, usuario_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [id, req.user.id]
    );
    res.status(204).send();
  } catch (err) {
    console.error('descartarNotificacion error:', err);
    res.status(500).json({ message: 'No se pudo descartar el aviso. Intenta de nuevo.' });
  }
};

// ── POST /notificaciones/descartar-todas ────────────────────
/** Descarta, solo para este usuario, todo lo que hoy ve en la campana. */
export const descartarTodas = async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO notificacion_descartes (notificacion_id, usuario_id)
       SELECT n.id, $2 FROM notificaciones n
        WHERE n.sucursal = $1
          AND n.created_at >= NOW() - INTERVAL '24 hours'
       ON CONFLICT DO NOTHING`,
      [req.sucursal, req.user.id]
    );
    res.status(204).send();
  } catch (err) {
    console.error('descartarTodas error:', err);
    res.status(500).json({ message: 'No se pudieron descartar los avisos. Intenta de nuevo.' });
  }
};
