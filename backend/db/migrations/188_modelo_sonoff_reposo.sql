-- Migración 188: casilla "Su Sonoff se desconecta cuando no se usa" del modelo
-- Fecha: 2026-12-19
--
-- Las Speed Queen SC30MD de Retiro (L8 y L9) pierden la conexión de su Sonoff
-- mientras están libres y la recuperan al usarse. Con la casilla, Gestión de
-- Máquinas las muestra "En reposo" (gris) en vez de "Sin conexión" mientras
-- están libres. No va con los modelos de fichas sin Sonoff.
-- Se marca el modelo SC30MD de la marca Speed Queen.

BEGIN;

ALTER TABLE modelos_maquina ADD COLUMN IF NOT EXISTS sonoff_reposo BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE modelos_maquina mo
   SET sonoff_reposo = TRUE
  FROM marcas_maquina mm
 WHERE mm.id = mo.marca_id
   AND LOWER(TRIM(mm.nombre)) = 'speed queen'
   AND LOWER(TRIM(mo.nombre)) = 'sc30md'
   AND NOT mo.solo_fichas AND NOT mo.fichas_con_tiempo;

COMMIT;
