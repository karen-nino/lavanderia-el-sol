-- Migración 181: orden de los tipos de ficha
-- Fecha: 2026-12-04
--
-- Los tipos de ficha (mig. 179) salían por nombre en la página Fichas, Por
-- turno y Ajustes. La usuaria pidió este orden en Zapopan: Secadora Amarilla,
-- Lavadora Cuadrada, Lavadora Redonda, Secadora Blanca y Secadora Doble.
-- Los demás tipos conservan el orden por nombre; uno nuevo va al final.

ALTER TABLE fichas_tipos ADD COLUMN IF NOT EXISTS orden INTEGER NOT NULL DEFAULT 0;

UPDATE fichas_tipos ft
   SET orden = n.orden
  FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY sucursal ORDER BY nombre) AS orden
          FROM fichas_tipos) n
 WHERE n.id = ft.id;

UPDATE fichas_tipos ft
   SET orden = o.orden
  FROM (VALUES ('secadora amarilla', 1), ('lavadora cuadrada', 2), ('lavadora redonda', 3),
               ('secadora blanca', 4), ('secadora doble', 5)) AS o(nombre, orden)
 WHERE ft.sucursal = 'zapopan' AND LOWER(ft.nombre) = o.nombre;
