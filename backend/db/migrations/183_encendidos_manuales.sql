-- Migración 183: historial de encendidos a mano
-- Fecha: 2026-12-05
--
-- El detalle de la máquina (Gestión de Máquinas) solo mostraba el tiempo de
-- las vueltas de las notas. Un encendido a mano (botón Encender o prendida
-- desde eWeLink/el interruptor) solo dejaba maquinas.encendida_manual_at, que
-- se borra al apagarla. Aquí queda cada encendido con su inicio y su fin.
-- origen: 'app' = botón Encender de la app; 'fuera' = se prendió por fuera
-- (eWeLink, interruptor) y el barrido la adoptó. apagada_at NULL = sigue.

CREATE TABLE IF NOT EXISTS maquina_encendidos_manuales (
  id            SERIAL PRIMARY KEY,
  maquina_id    INTEGER NOT NULL REFERENCES maquinas(id) ON DELETE CASCADE,
  origen        VARCHAR(10) CHECK (origen IN ('app', 'fuera')),
  usuario_id    INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  encendida_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  apagada_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_encendidos_manuales_maquina
  ON maquina_encendidos_manuales (maquina_id, encendida_at);

/* Los encendidos a mano que siguen vivos hoy (sin nota en curso) empiezan su renglón. */
INSERT INTO maquina_encendidos_manuales (maquina_id, encendida_at)
SELECT m.id, m.encendida_manual_at
  FROM maquinas m
 WHERE m.encendida_manual_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM maquina_encendidos_manuales e
                    WHERE e.maquina_id = m.id AND e.apagada_at IS NULL)
   AND NOT EXISTS (
     SELECT 1 FROM notas n
      WHERE n.estado IN ('EN_ESPERA', 'LAVANDO', 'SECANDO')
        AND EXISTS (SELECT 1 FROM nota_cargas nc
                     WHERE nc.nota_id = n.id
                       AND (nc.lavadora_id = m.id OR nc.secadora_id = m.id)));
