-- Migración 189: corte previo al arrancar las que arrancan con corriente
-- Fecha: 2026-12-20
--
-- La Girbau de Zapopan (casilla "Arranca sola al recibir corriente") arranca
-- cuando la corriente LLEGA. Si el relé ya estaba prendido, el "on" de Iniciar
-- no le cambia nada y no arranca. Al iniciar, la app apaga el relé unos
-- segundos y lo prende, una sola vez por arranque: esta columna guarda el
-- en_uso_desde del arranque que ya recibió el corte.
-- Las que están en uso hoy se dan por cortadas, para no apagarlas a media carga.

BEGIN;

ALTER TABLE maquinas ADD COLUMN IF NOT EXISTS arranque_cortado_para TIMESTAMPTZ;

UPDATE maquinas SET arranque_cortado_para = en_uso_desde
 WHERE estado = 'en_uso' AND en_uso_desde IS NOT NULL;

COMMIT;
