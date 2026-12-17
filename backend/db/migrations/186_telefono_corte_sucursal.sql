-- Migración 186: WhatsApp del corte de caja por sucursal
-- Fecha: 2026-12-17
--
-- Ajustes → Corte de caja: cada sucursal puede tener un teléfono al que se
-- manda el corte al cerrar la caja. Al cerrar, la app abre WhatsApp en ese
-- chat con el resumen escrito (wa.me) y ofrece compartir también el JPG del
-- corte. Vacío = no se ofrece nada. Los cortes que cierra el sistema solo no
-- se mandan.

ALTER TABLE sucursales
  ADD COLUMN IF NOT EXISTS telefono_corte TEXT;
