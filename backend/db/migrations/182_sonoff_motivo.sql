-- Migración 182: motivo de la última falla del Sonoff
-- Fecha: 2026-12-04
--
-- La pastilla de Gestión de Máquinas decía "Sin conexión" para cualquier falla.
-- sonoff_detalle guarda el texto para leer; sonoff_motivo guarda el código del
-- driver ('fuera_de_linea', 'ewelink_4002', 'ewelink_412'…) para que la pastilla
-- distinga sucursal cerrada, fuera de línea, no contestó, cuenta, límite, etc.
-- NULL = sin falla o falla de antes de esta migración.

ALTER TABLE maquinas ADD COLUMN IF NOT EXISTS sonoff_motivo VARCHAR(40);

/* Las fallas que ya están guardadas, deducidas de su texto. */
UPDATE maquinas SET sonoff_motivo = CASE
    WHEN sonoff_detalle LIKE 'El Sonoff está fuera de línea%' THEN 'fuera_de_linea'
    WHEN sonoff_detalle LIKE 'El Sonoff no contestó a tiempo%' THEN 'ewelink_4002'
    WHEN sonoff_detalle LIKE 'Se acabó el límite de llamadas%' THEN 'ewelink_412'
  END
 WHERE sonoff_estado = 'error';
