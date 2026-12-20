-- Migración 190: relé apagado durante la carga
-- Fecha: 2026-12-20
--
-- El menú de opciones de la máquina ofrece Apagar o Encender. Con una nota en
-- curso la máquina sigue 'en_uso' aunque le corten la corriente (Apagar, un
-- apagón), así que el estado no basta: esta columna guarda el en_uso_desde de
-- la carga durante la cual el relé se sabe apagado. Una carga nueva trae otro
-- en_uso_desde y la marca vieja deja de valer sola.

BEGIN;

ALTER TABLE maquinas ADD COLUMN IF NOT EXISTS rele_apagado_para TIMESTAMPTZ;

COMMIT;
