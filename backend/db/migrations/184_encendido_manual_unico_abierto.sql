-- Migración 184: un solo encendido a mano abierto por máquina
-- Fecha: 2026-12-05
--
-- Dos revisiones del Sonoff al mismo tiempo (botón de refrescar y el barrido)
-- podían abrir dos renglones para el mismo encendido y contar el tiempo doble.

/* Si ya hay duplicados, se queda el más viejo abierto. */
UPDATE maquina_encendidos_manuales e
   SET apagada_at = e.encendida_at
 WHERE e.apagada_at IS NULL
   AND EXISTS (SELECT 1 FROM maquina_encendidos_manuales o
                WHERE o.maquina_id = e.maquina_id AND o.apagada_at IS NULL
                  AND (o.encendida_at, o.id) < (e.encendida_at, e.id));
DELETE FROM maquina_encendidos_manuales WHERE apagada_at = encendida_at;

CREATE UNIQUE INDEX IF NOT EXISTS uq_encendido_manual_abierto
  ON maquina_encendidos_manuales (maquina_id) WHERE apagada_at IS NULL;
