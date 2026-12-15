-- Migración 185: lo que el cliente ya pagó cuando una nota cobrada baja de total
-- Fecha: 2026-12-14
--
-- Si una nota PAGADA baja de total con su caja abierta, vuelve a PENDIENTE y el
-- trigger borra quién, cuándo y en qué caja se cobró. Si luego el total volvía
-- al de antes, la nota pedía el importe completo otra vez (cobro doble). Aquí se
-- guarda ese cobro: con el total de vuelta queda PAGADA sola y, si sube más, lo
-- cobrado pasa a abono. Se borra al liquidarla.

ALTER TABLE notas
  ADD COLUMN IF NOT EXISTS cobro_previo         NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS cobro_previo_forma   VARCHAR(20),
  ADD COLUMN IF NOT EXISTS cobro_previo_por     INT REFERENCES usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cobro_previo_en      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cobro_previo_caja_id INT REFERENCES cajas(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION registrar_pago_nota() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.estado_pago = 'PAGADO' THEN
    IF (TG_OP = 'INSERT') OR (OLD.estado_pago IS DISTINCT FROM 'PAGADO') THEN
      IF NEW.pagado_en IS NULL THEN
        NEW.pagado_en := NOW();
      END IF;
      -- Caja abierta de la sucursal de la nota. Si no hay ninguna, queda NULL:
      -- el cobro ocurrió fuera de toda sesión y así se puede reportar.
      IF NEW.caja_id IS NULL THEN
        SELECT c.id INTO NEW.caja_id
          FROM cajas c
         WHERE c.estado = 'abierta' AND c.sucursal = NEW.sucursal
         LIMIT 1;
      END IF;
    END IF;
    -- Liquidada: el cobro de antes del cambio ya no cuenta.
    NEW.cobro_previo         := NULL;
    NEW.cobro_previo_forma   := NULL;
    NEW.cobro_previo_por     := NULL;
    NEW.cobro_previo_en      := NULL;
    NEW.cobro_previo_caja_id := NULL;
  ELSE
    -- Se revierte el pago: la nota deja de pertenecer a esa caja. El corte ya
    -- cerrado NO cambia, porque sus cifras quedaron congeladas.
    NEW.pagado_en  := NULL;
    NEW.caja_id    := NULL;
    NEW.pagado_por := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
