-- Migración 187: lo que hay que devolverle al cliente cuando una nota cobrada baja de total
-- Fecha: 2026-12-18
--
-- Antes la nota volvía a PENDIENTE (el corte dejaba de contar lo cobrado y había
-- que volver a liquidarla). Ahora sigue PAGADA por el total nuevo y aquí queda la
-- diferencia por devolver, hasta que alguien marca "Ya lo devolví".

ALTER TABLE notas
  ADD COLUMN IF NOT EXISTS por_devolver NUMERIC(10,2);

-- Solo una nota PAGADA tiene algo por devolver: si se revierte el pago, se borra.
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
    NEW.pagado_en    := NULL;
    NEW.caja_id      := NULL;
    NEW.pagado_por   := NULL;
    NEW.por_devolver := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
