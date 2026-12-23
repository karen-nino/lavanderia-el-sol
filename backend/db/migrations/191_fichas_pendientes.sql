-- Migración 191: fichas que no entraron por el Sonoff
-- Fecha: 2026-12-23
--
-- Si eWeLink no contesta al meter las fichas (Iniciar, Más fichas), la máquina
-- queda en 'error' y hasta ahora solo se podía completar a mano. Estas columnas
-- guardan cuántas faltan para que un admin las reintente desde la app:
--   fichas_pendientes           cuántas no entraron (se suman si fallan dos envíos)
--   fichas_pendientes_para      el en_uso_desde de esa vuelta; otra vuelta las invalida sola
--   fichas_pendientes_arranque  no entró ni la primera del arranque: la máquina no arrancó

BEGIN;

ALTER TABLE maquinas
  ADD COLUMN IF NOT EXISTS fichas_pendientes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fichas_pendientes_para TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fichas_pendientes_arranque BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
