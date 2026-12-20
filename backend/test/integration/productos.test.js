import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import {
  pool, limpiarBase, seedSucursal, seedUsuario, seedProducto, seedMaquina,
  seedCliente, seedEtiquetas, seedAjustes, auth,
} from '../helpers.js';

let admin;
let adminMain; // borrar notas es solo del Admin Main

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  adminMain = await seedUsuario({ rol: 'admin_main', sucursal: 'centro', nombre: 'Main' });
  // limpiarBase vacía el catálogo de tamaños de bolsa: sin él no se da de alta una bolsa.
  await seedEtiquetas('tamanos_bolsa', ['Chica', 'Grande', 'Jumbo']);
});

describe('POST /api/productos — validaciones', () => {
  it('crea un producto de granel y calcula los derivados y el stock en medidas', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({
        nombre: 'Suavizante', tipo_liquido: 'granel', precio_unitario: 5, precio_botella: 40,
        volumen_envase_ml: 20000, botella_ml: 800, medida_ml: 200,
        stock_bidones: 1, stock_botellas: 10,
      });
    expect(res.status).toBe(201);
    expect(res.body.nombre).toBe('Suavizante');
    expect(res.body.sucursal).toBe('centro');
    expect(res.body.archivado).toBe(false);
    expect(res.body.tipo_liquido).toBe('granel');
    expect(Number(res.body.medidas_por_botella)).toBe(4);   // 800 / 200
    expect(Number(res.body.botellas_por_bidon)).toBe(25); // 20000 / 800
    // Stock en medidas: 10 botellas × 4 = 40 rellenadas; 1 bidón = 100 a granel.
    expect(Number(res.body.stock_actual)).toBe(40);
    expect(Number(res.body.stock_granel_medidas)).toBe(100);
  });

  it('crea un producto de marca (sin bidón)', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({
        nombre: 'Ariel', tipo_liquido: 'marca', precio_unitario: 8, precio_botella: 60,
        botella_ml: 1000, medida_ml: 200, stock_botellas: 5,
      });
    expect(res.status).toBe(201);
    expect(res.body.tipo_liquido).toBe('marca');
    expect(Number(res.body.medidas_por_botella)).toBe(5);      // 1000 / 200
    expect(Number(res.body.stock_actual)).toBe(25);          // 5 × 5
    expect(Number(res.body.stock_granel_medidas)).toBe(0);
  });

  it('acepta medidas por botella y deriva el tamaño de la medida', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({
        nombre: 'Cloro', tipo_liquido: 'granel', precio_unitario: 4, precio_botella: 30,
        volumen_envase_ml: 20000, botella_ml: 800, medidas_por_botella: 4, // sin medida_ml
        stock_botellas: 5,
      });
    expect(res.status).toBe(201);
    expect(Number(res.body.medida_ml)).toBe(200);            // 800 / 4
    expect(Number(res.body.medidas_por_botella)).toBe(4);
    expect(Number(res.body.stock_actual)).toBe(20);        // 5 × 4
  });

  it('sin nombre → 400', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({ precio_unitario: 30 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/nombre/i);
  });

  it('sin tamaño de botella/medida → 400', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({ nombre: 'Suavizante', tipo_liquido: 'granel' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/botella y de la medida|mL/i);
  });

  it('granel sin volumen de bidón → 400', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({ nombre: 'Suavizante', tipo_liquido: 'granel', botella_ml: 800, medida_ml: 200 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/bidón/i);
  });
});

describe('movimientos de stock (rellenar / entrada / salida / historial)', () => {
  async function crearGranel(overrides = {}) {
    const res = await request(app).post('/api/productos').set(auth(admin.token)).send({
      nombre: 'Suavizante', tipo_liquido: 'granel', precio_unitario: 5, precio_botella: 40,
      volumen_envase_ml: 20000, botella_ml: 800, medida_ml: 200,
      stock_bidones: 1, stock_botellas: 0, ...overrides,
    });
    return res.body;
  }

  it('rellenar mueve líquido del bidón a botellas rellenadas', async () => {
    const p = await crearGranel(); // 100 medidas a granel, 0 rellenadas
    const res = await request(app).post(`/api/productos/${p.id}/rellenar`).set(auth(admin.token))
      .send({ botellas: 15 });
    expect(res.status).toBe(200);
    // 15 botellas × 4 = 60 medidas movidas.
    expect(Number(res.body.stock_actual)).toBe(60);        // rellenadas
    expect(Number(res.body.stock_granel_medidas)).toBe(40);  // quedan en el bidón (10 botellas)
  });

  describe('rellenar con el bidón vacío (rindió más o menos que la referencia)', () => {
    const rellenar = (id, body) => request(app).post(`/api/productos/${id}/rellenar`).set(auth(admin.token)).send(body);
    const historial = async (id) => (await request(app).get(`/api/productos/${id}/movimientos`).set(auth(admin.token))).body;

    it('rindió 24 de 25: el bidón queda en 0 y la botella que faltó sale a granel', async () => {
      const p = await crearGranel(); // 1 bidón = 100 medidas = 25 botellas
      const res = await rellenar(p.id, { botellas: 24, bidon_vacio: true });
      expect(res.status).toBe(200);
      expect(Number(res.body.stock_granel_medidas)).toBe(0);
      expect(Number(res.body.stock_actual)).toBe(96);
      const [ajuste, relleno] = await historial(p.id);
      expect(ajuste).toMatchObject({ tipo: 'salida', destino: 'granel', cantidad_medidas: 4, descripcion: 'El bidón rindió 1 botella(s) menos' });
      expect(relleno).toMatchObject({ tipo: 'rellenar', cantidad_medidas: 96 });
    });

    it('rindió 26 de 25: se puede pasar de la referencia y la de más entra a granel', async () => {
      const p = await crearGranel();
      const res = await rellenar(p.id, { botellas: 26, bidon_vacio: true });
      expect(res.status).toBe(200);
      expect(Number(res.body.stock_granel_medidas)).toBe(0);
      expect(Number(res.body.stock_actual)).toBe(104);
      const [ajuste] = await historial(p.id);
      expect(ajuste).toMatchObject({ tipo: 'entrada', destino: 'granel', cantidad_medidas: 4, descripcion: 'El bidón rindió 1 botella(s) más' });
    });

    it('con bidones cerrados, solo se vacía el abierto: los demás quedan completos', async () => {
      const p = await crearGranel({ stock_bidones: 3 });
      const res = await rellenar(p.id, { botellas: 24, bidon_vacio: true });
      expect(res.status).toBe(200);
      expect(Number(res.body.stock_granel_medidas)).toBe(200);
    });

    it('quedaban 5 botellas y salieron 7: sin vaciar no se puede; vaciado, rinde 2 más', async () => {
      const p = await crearGranel();
      await pool.query('UPDATE productos SET stock_granel_medidas = 20 WHERE id = $1', [p.id]);
      expect((await rellenar(p.id, { botellas: 7 })).status).toBe(400);

      const res = await rellenar(p.id, { botellas: 7, bidon_vacio: true });
      expect(res.status).toBe(200);
      expect(Number(res.body.stock_granel_medidas)).toBe(0);
      const [ajuste] = await historial(p.id);
      expect(ajuste).toMatchObject({ tipo: 'entrada', cantidad_medidas: 8, descripcion: 'El bidón rindió 2 botella(s) más' });
    });

    it('más de un bidón entero de diferencia es un error de captura → 400', async () => {
      const p = await crearGranel();
      const res = await rellenar(p.id, { botellas: 60, bidon_vacio: true });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/demasiado/);
    });

    it('sin líquido a granel no hay bidón que vaciar → 400', async () => {
      const p = await crearGranel({ stock_bidones: 0 });
      const res = await rellenar(p.id, { botellas: 3, bidon_vacio: true });
      expect(res.status).toBe(400);
    });
  });

  it('rellenar por encima de lo disponible a granel → 400 (topado)', async () => {
    const p = await crearGranel(); // alcanza para 25 botellas
    const res = await request(app).post(`/api/productos/${p.id}/rellenar`).set(auth(admin.token))
      .send({ botellas: 30 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/alcanza para 25/i);
  });

  it('entrada de bidón sube el granel; salida de botellas valida existencia', async () => {
    const p = await crearGranel({ stock_bidones: 0, stock_botellas: 5 }); // 0 granel, 20 rellenadas

    const entrada = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'granel', cantidad: 1, unidad: 'bidon' });
    expect(entrada.status).toBe(200);
    expect(Number(entrada.body.stock_granel_medidas)).toBe(100);

    const salida = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 2, unidad: 'botella', nota: 'Derrame' });
    expect(salida.status).toBe(200);
    expect(Number(salida.body.stock_actual)).toBe(12); // 20 - 8

    const excede = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 100, unidad: 'botella', nota: 'Merma' });
    expect(excede.status).toBe(400);
    expect(excede.body.message).toMatch(/no hay suficiente/i);
  });

  it('media botella (.5) cuenta como 1 medida en entradas y salidas', async () => {
    // Como el granel real: 800/400 = 2 medidas por botella.
    const p = await crearGranel({ medida_ml: 400, stock_bidones: 0, stock_botellas: 1 }); // 2 rellenadas

    const entrada = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'botellas', cantidad: 0.5, unidad: 'botella' });
    expect(entrada.status).toBe(200);
    expect(Number(entrada.body.stock_actual)).toBe(3);

    const salida = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 0.5, unidad: 'botella' });
    expect(salida.status).toBe(200);
    expect(Number(salida.body.stock_actual)).toBe(2);

    const hist = await request(app).get(`/api/productos/${p.id}/movimientos`).set(auth(admin.token));
    expect(hist.body[0].cantidad_medidas).toBe(1);

    // .3 no da medidas completas: no se redondea a escondidas.
    const parcial = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'botellas', cantidad: 0.3, unidad: 'botella' });
    expect(parcial.status).toBe(400);
    expect(parcial.body.message).toMatch(/medidas completas/);
  });

  it('entrada y salida en medidas sueltas mueven las botellas', async () => {
    const p = await crearGranel({ medida_ml: 400, stock_bidones: 0, stock_botellas: 1 }); // 2 rellenadas

    const entrada = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'botellas', cantidad: 3, unidad: 'medida' });
    expect(entrada.status).toBe(200);
    expect(Number(entrada.body.stock_actual)).toBe(5);

    const salida = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 1, unidad: 'medida', nota: 'Botella a medias' });
    expect(salida.status).toBe(200);
    expect(Number(salida.body.stock_actual)).toBe(4);

    const hist = await request(app).get(`/api/productos/${p.id}/movimientos`).set(auth(admin.token));
    expect(hist.body[0]).toMatchObject({ destino: 'botellas', cantidad_medidas: 1, descripcion: '1 medida(s)' });

    const media = await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 1.5, unidad: 'medida' });
    expect(media.status).toBe(400);
  });

  it('la salida manual guarda su nota, que es opcional', async () => {
    const p = await crearGranel({ stock_bidones: 0, stock_botellas: 5 });

    await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 1, unidad: 'botella' })
      .expect(200);
    await request(app).post(`/api/productos/${p.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'botellas', cantidad: 1, unidad: 'botella', nota: 'Se rompió la botella' })
      .expect(200);
    const hist = await request(app).get(`/api/productos/${p.id}/movimientos?tipo=salidas`).set(auth(admin.token));
    expect(hist.body[0].nota).toBe('Se rompió la botella');
    expect(hist.body[1].nota).toBeNull();
  });

  it('el historial registra cada movimiento (más reciente primero)', async () => {
    const p = await crearGranel();
    await request(app).post(`/api/productos/${p.id}/rellenar`).set(auth(admin.token))
      .send({ botellas: 5 }).expect(200);

    const res = await request(app).get(`/api/productos/${p.id}/movimientos`).set(auth(admin.token));
    expect(res.status).toBe(200);
    // Entrada inicial del bidón + el rellenado.
    expect(res.body.length).toBeGreaterThanOrEqual(2);
    expect(res.body[0].tipo).toBe('rellenar');
    expect(res.body[0].cantidad_medidas).toBe(20); // 5 × 4
  });
});

describe('bolsas (clase = bolsa)', () => {
  it('crea una bolsa; entrada por rollo suma piezas y salida por pieza descuenta', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa chica', tamano_bolsa: 'chica',
      bolsas_por_rollo: 100, precio_unitario: 3, stock_minimo: 20,
    });
    expect(res.status).toBe(201);
    expect(res.body.clase).toBe('bolsa');
    expect(res.body.tamano_bolsa).toBe('Chica'); // tal como está en el catálogo
    expect(Number(res.body.bolsas_por_rollo)).toBe(100);
    expect(Number(res.body.stock_actual)).toBe(0); // nace vacía

    const entrada = await request(app).post(`/api/productos/${res.body.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'piezas', unidad: 'rollo', cantidad: 2 });
    expect(entrada.status).toBe(200);
    expect(Number(entrada.body.stock_actual)).toBe(200); // 2 rollos × 100

    const salida = await request(app).post(`/api/productos/${res.body.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'piezas', unidad: 'pieza', cantidad: 5, nota: 'Uso interno' });
    expect(salida.status).toBe(200);
    expect(Number(salida.body.stock_actual)).toBe(195);
    expect(salida.body.estado_stock).toBe('ok'); // 195 > 20
  });

  it('un tamaño que sí está en el catálogo se acepta aunque no sea de los tres de siempre', async () => {
    await seedEtiquetas('tamanos_bolsa', ['Extra grande']);
    const res = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa', tamano_bolsa: 'extra grande', bolsas_por_rollo: 50,
    });
    expect(res.status).toBe(201);
    expect(res.body.tamano_bolsa).toBe('Extra grande');
  });

  it('renombrar el tamaño en Ajustes renombra la bolsa que lo usa', async () => {
    await seedEtiquetas('tamanos_bolsa', ['Spe']);
    const bolsa = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa', tamano_bolsa: 'spe', bolsas_por_rollo: 50,
    });
    expect(bolsa.body.tamano_bolsa).toBe('Spe');

    const { rows } = await pool.query(`SELECT id FROM tamanos_bolsa WHERE nombre = 'Spe'`);
    const ren = await request(app).put(`/api/etiquetas/tamanos-bolsa/${rows[0].id}`)
      .set(auth(admin.token)).send({ nombre: 'SPE' });
    expect(ren.status).toBe(200);

    const { rows: [p] } = await pool.query('SELECT tamano_bolsa FROM productos WHERE id = $1', [bolsa.body.id]);
    expect(p.tamano_bolsa).toBe('SPE');
  });

  it('tamaño de bolsa inválido → 400', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa', tamano_bolsa: 'mediana', bolsas_por_rollo: 100,
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/tamaño de bolsa/i);
  });
});

describe('GET /api/productos — aislamiento y archivados', () => {
  it('solo lista los activos de la sucursal activa', async () => {
    await seedSucursal('norte', 'Norte');
    await seedProducto({ nombre: 'DelCentro', sucursal: 'centro' });
    await seedProducto({ nombre: 'DelNorte', sucursal: 'norte' });

    const res = await request(app).get('/api/productos').set(auth(admin.token, 'centro'));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nombre).toBe('DelCentro');
  });

  it('los archivados no salen en la lista normal, sí con ?archivados=1', async () => {
    const id = await seedProducto({ nombre: 'Viejo' });
    await request(app).patch(`/api/productos/${id}/archivar`).set(auth(admin.token))
      .send({ archivado: true }).expect(200);

    const normal = await request(app).get('/api/productos').set(auth(admin.token));
    expect(normal.body.map((p) => p.id)).not.toContain(id);

    const archivados = await request(app).get('/api/productos?archivados=1').set(auth(admin.token));
    expect(archivados.body.map((p) => p.id)).toContain(id);
  });
});

describe('PATCH /api/productos/:id/archivar', () => {
  it('archiva y restaura un producto (solo admin)', async () => {
    const id = await seedProducto({ nombre: 'Detergente' });

    const arch = await request(app).patch(`/api/productos/${id}/archivar`).set(auth(admin.token))
      .send({ archivado: true });
    expect(arch.status).toBe(200);
    expect(arch.body.archivado).toBe(true);

    const rest = await request(app).patch(`/api/productos/${id}/archivar`).set(auth(admin.token))
      .send({ archivado: false });
    expect(rest.status).toBe(200);
    expect(rest.body.archivado).toBe(false);
  });

  it('un empleado no puede dar de alta un producto (403)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const res = await request(app).post('/api/productos').set(auth(empleado.token)).send({
      nombre: 'Suavizante', tipo_liquido: 'granel', precio_unitario: 5, precio_botella: 40,
      volumen_envase_ml: 20000, botella_ml: 800, medida_ml: 400, stock_bidones: 1,
    });
    expect(res.status).toBe(403);
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM productos');
    expect(rows[0].n).toBe(0);
  });

  it('un empleado no puede archivar (403)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const id = await seedProducto();
    const res = await request(app).patch(`/api/productos/${id}/archivar`).set(auth(empleado.token))
      .send({ archivado: true });
    expect(res.status).toBe(403);
  });

  it('un producto de otra sucursal → 404', async () => {
    await seedSucursal('norte', 'Norte');
    const ajeno = await seedProducto({ sucursal: 'norte' });
    const res = await request(app).patch(`/api/productos/${ajeno}/archivar`).set(auth(admin.token, 'centro'))
      .send({ archivado: true });
    expect(res.status).toBe(404);
  });
});

describe('DELETE múltiple /api/productos/eliminar-multiples', () => {
  // Un producto usado en una nota (nota_productos) no se puede borrar; queda
  // bloqueado y se archiva en vez de eliminar (lo maneja la UI).
  async function productoUsadoEnNota() {
    const productoId = await seedProducto({ nombre: 'Usado' });
    const clienteId = await seedCliente();
    await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'mediana' }],
      productos: [{ producto_id: productoId, cantidad: 1 }],
    }).expect(201);
    return productoId;
  }

  it('dry-run marca como bloqueado el usado en una nota y borra solo el libre', async () => {
    const libre = await seedProducto({ nombre: 'Libre' });
    const usado = await productoUsadoEnNota();

    const dry = await request(app).post('/api/productos/eliminar-multiples').set(auth(admin.token))
      .send({ ids: [libre, usado], confirmar: false });
    expect(dry.status).toBe(200);
    expect(dry.body.eliminables).toContain(libre);
    expect(dry.body.bloqueados.map((b) => b.id)).toContain(usado);

    const del = await request(app).post('/api/productos/eliminar-multiples').set(auth(admin.token))
      .send({ ids: [libre, usado], confirmar: true });
    expect(del.status).toBe(200);
    expect(del.body.eliminados).toEqual([libre]);
    // El usado sigue existiendo (para el historial de la nota).
    const { rows } = await pool.query('SELECT id FROM productos WHERE id = $1', [usado]);
    expect(rows).toHaveLength(1);
  });

  it('borrar UNO que ya se usó en notas responde el motivo (antes 500) y no lo borra', async () => {
    const usado = await productoUsadoEnNota();
    const res = await request(app).delete(`/api/productos/${usado}`).set(auth(admin.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Desactívalo/);
    const { rows } = await pool.query('SELECT id FROM productos WHERE id = $1', [usado]);
    expect(rows).toHaveLength(1);
  });

  it('borrar uno recién creado, sin notas ni movimientos, sí lo borra', async () => {
    const libre = await seedProducto({ nombre: 'Libre' });
    await request(app).delete(`/api/productos/${libre}`).set(auth(admin.token)).expect(204);
  });

  // Con entradas o salidas registradas, borrarlo se llevaba su historial
  // (CASCADE) y el Reporte diario de días pasados perdía esas filas.
  it('uno con movimientos no se borra (individual ni múltiple) y conserva su historial', async () => {
    const conMov = await seedProducto({ nombre: 'Con entrada' });
    await request(app).post(`/api/productos/${conMov}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'botellas', cantidad: 1, unidad: 'botella' }).expect(200);

    const uno = await request(app).delete(`/api/productos/${conMov}`).set(auth(admin.token));
    expect(uno.status).toBe(409);
    expect(uno.body.message).toMatch(/movimientos/);

    const libre = await seedProducto({ nombre: 'Libre' });
    const varios = await request(app).post('/api/productos/eliminar-multiples').set(auth(admin.token))
      .send({ ids: [libre, conMov], confirmar: true });
    expect(varios.body.eliminados).toEqual([libre]);
    expect(varios.body.bloqueados.map((b) => b.id)).toEqual([conMov]);

    const { rows } = await pool.query('SELECT 1 FROM producto_movimientos WHERE producto_id = $1', [conMov]);
    expect(rows).toHaveLength(1);
  });

  it('sin ids → 400', async () => {
    const res = await request(app).post('/api/productos/eliminar-multiples').set(auth(admin.token))
      .send({ ids: [], confirmar: false });
    expect(res.status).toBe(400);
  });

  it('solo admin (un empleado recibe 403)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const res = await request(app).post('/api/productos/eliminar-multiples').set(auth(empleado.token))
      .send({ ids: [1], confirmar: false });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/productos/reporte-diario', () => {
  // Inserta un movimiento con fecha controlada (hora local MX) para probar la
  // reconstrucción de la existencia al cierre de un día.
  async function insertarMov(productoId, { tipo, destino = 'botellas', medidas, fecha }) {
    await pool.query(
      `INSERT INTO producto_movimientos
         (producto_id, sucursal, usuario_id, tipo, destino, cantidad_medidas, descripcion, created_at)
       VALUES ($1, 'centro', $2, $3, $4, $5, 'test', $6)`,
      [productoId, admin.id, tipo, destino, medidas, fecha]
    );
  }

  async function crearGranel() {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({
        nombre: 'Suavizante', tipo_liquido: 'granel', precio_unitario: 5, precio_botella: 40,
        volumen_envase_ml: 20000, botella_ml: 800, medida_ml: 200,
        stock_bidones: 1, stock_botellas: 12, // 12×4 = 48 medidas rellenadas; 1 bidón = 100 a granel
      });
    expect(res.status).toBe(201);
    return res.body.id;
  }

  it('reconstruye la existencia al cierre de cualquier día y cuenta lo vendido', async () => {
    const id = await crearGranel();
    // Se controla toda la historia: se limpia el movimiento inicial que crea el
    // alta y se arma una línea de tiempo propia, fijando la existencia actual.
    //   20/ago: entran 60 medidas → cierre 60
    //   21/ago: se venden 12    → cierre 48
    //   22/ago: entran 20 medidas → cierre 68  (= existencia actual)
    await pool.query('DELETE FROM producto_movimientos WHERE producto_id = $1', [id]);
    await insertarMov(id, { tipo: 'entrada', medidas: 60, fecha: '2026-08-20 10:00:00-06' });
    await insertarMov(id, { tipo: 'venta',   medidas: 12, fecha: '2026-08-21 12:00:00-06' });
    await insertarMov(id, { tipo: 'entrada', medidas: 20, fecha: '2026-08-22 12:00:00-06' });
    await pool.query('UPDATE productos SET stock_actual = 68, stock_granel_medidas = 100 WHERE id = $1', [id]);

    const dia = async (fecha) => {
      const r = await request(app).get(`/api/productos/reporte-diario?fecha=${fecha}`).set(auth(admin.token));
      expect(r.status).toBe(200);
      return r.body.productos.find((p) => p.id === id);
    };

    const d20 = await dia('2026-08-20');
    expect(d20.medidas_por_botella).toBe(4);
    expect(d20.medidas_por_bidon).toBe(100);
    expect(d20.vendido_medidas).toBe(0);
    expect(d20.fin_botellas_medidas).toBe(60); // 68 − (−12 + 20)
    expect(d20.fin_granel_medidas).toBe(100);

    const d21 = await dia('2026-08-21');
    expect(d21.vendido_medidas).toBe(12);      // 3 botellas
    expect(d21.fin_botellas_medidas).toBe(48); // 68 − 20

    const d22 = await dia('2026-08-22');
    expect(d22.vendido_medidas).toBe(0);
    expect(d22.fin_botellas_medidas).toBe(68); // sin movimientos posteriores
  });

  // Una venta anulada el mismo día devuelve el producto (movimiento 'liberacion'):
  // "Salió" no la cuenta, igual que "Queda al final".
  it('resta del día lo que se devolvió al anular una venta', async () => {
    const id = await crearGranel();
    await pool.query('DELETE FROM producto_movimientos WHERE producto_id = $1', [id]);
    await insertarMov(id, { tipo: 'venta',      medidas: 12, fecha: '2026-08-21 10:00:00-06' });
    await insertarMov(id, { tipo: 'liberacion', medidas: 4,  fecha: '2026-08-21 18:00:00-06' });
    await pool.query('UPDATE productos SET stock_actual = 40 WHERE id = $1', [id]);

    const r = await request(app).get('/api/productos/reporte-diario?fecha=2026-08-21').set(auth(admin.token));
    expect(r.status).toBe(200);
    const p = r.body.productos.find((x) => x.id === id);
    expect(p.vendido_medidas).toBe(8);   // 12 vendidas − 4 devueltas
    expect(p.devuelto_medidas).toBe(4);
    expect(p.fin_botellas_medidas).toBe(40);
  });

  // Lo que se devuelve hoy pudo venderse ayer: ese día no salió producto, entró.
  it('un día que solo tuvo devoluciones sale en negativo y lo explica', async () => {
    const id = await crearGranel();
    await pool.query('DELETE FROM producto_movimientos WHERE producto_id = $1', [id]);
    await insertarMov(id, { tipo: 'venta',      medidas: 8, fecha: '2026-08-20 10:00:00-06' });
    await insertarMov(id, { tipo: 'liberacion', medidas: 8, fecha: '2026-08-21 10:00:00-06' });

    const r = await request(app).get('/api/productos/reporte-diario?fecha=2026-08-21').set(auth(admin.token));
    const p = r.body.productos.find((x) => x.id === id);
    expect(p.vendido_medidas).toBe(-8);
    expect(p.devuelto_medidas).toBe(8);
  });

  // El caso real: venta de mostrador cobrada y borrada el mismo día.
  it('una venta de mostrador borrada el mismo día deja de contar como salida', async () => {
    const id = await crearGranel();
    const venta = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'PRODUCTOS', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      productos: [{ producto_id: id, cantidad: 1 }],   // 1 botella = 4 medidas
    });
    expect(venta.status).toBe(201);

    const conVenta = await request(app).get('/api/productos/reporte-diario').set(auth(admin.token));
    expect(conVenta.body.productos.find((x) => x.id === id).vendido_medidas).toBe(4);

    await request(app).delete(`/api/notas/${venta.body.id}`).set(auth(adminMain.token)).expect(204);

    const despues = await request(app).get('/api/productos/reporte-diario').set(auth(admin.token));
    const p = despues.body.productos.find((x) => x.id === id);
    expect(p.vendido_medidas).toBe(0);    // la venta se deshizo: no salió nada
    expect(p.devuelto_medidas).toBe(4);
    // Y "queda al final" coincide con la existencia intacta.
    const { rows } = await pool.query('SELECT stock_actual FROM productos WHERE id = $1', [id]);
    expect(p.fin_botellas_medidas).toBe(Number(rows[0].stock_actual));
  });

  it('sin fecha usa el día de hoy (200)', async () => {
    await crearGranel();
    const res = await request(app).get('/api/productos/reporte-diario').set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('fecha');
    expect(Array.isArray(res.body.productos)).toBe(true);
  });

  it('incluye las bolsas, contadas en piezas', async () => {
    await crearGranel();
    const bolsa = await request(app).post('/api/productos').set(auth(admin.token))
      .send({ nombre: 'Bolsa', clase: 'bolsa', tamano_bolsa: 'chica', bolsas_por_rollo: 100, precio_unitario: 2 });
    await request(app).post(`/api/productos/${bolsa.body.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'piezas', unidad: 'rollo', cantidad: 1 });
    await request(app).post(`/api/productos/${bolsa.body.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'salida', destino: 'piezas', unidad: 'pieza', cantidad: 3 });

    const res = await request(app).get('/api/productos/reporte-diario').set(auth(admin.token));
    expect(res.status).toBe(200);
    const p = res.body.productos.find((x) => x.id === bolsa.body.id);
    expect(p.clase).toBe('bolsa');
    expect(p.se_vende_por_unidad).toBe(true);
    expect(p.medidas_por_botella).toBe(1);
    expect(p.entrada_botellas_medidas).toBe(100);
    expect(p.salida_botellas_medidas).toBe(3);
    expect(p.inicio_botellas_medidas).toBe(0);
    expect(p.fin_botellas_medidas).toBe(97);
    // Las bolsas van al final, después de los líquidos.
    expect(res.body.productos.at(-1).id).toBe(bolsa.body.id);
  });

  it('también lo ve un empleado (200)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const res = await request(app).get('/api/productos/reporte-diario').set(auth(empleado.token));
    expect(res.status).toBe(200);
  });
});

describe('tipo de granel en el producto (mig. 136)', () => {
  const granel = (extra = {}) => ({
    nombre: 'OXXI', tipo_liquido: 'granel', forma: 'liquido',
    volumen_envase_ml: 20000, botella_ml: 1000, medida_ml: 100, ...extra,
  });

  it('el granel líquido guarda su tipo y se le puede quitar', async () => {
    const { rows } = await pool.query(`INSERT INTO tipos_granel (nombre) VALUES ('Jabón') RETURNING id`);
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send(granel({ tipo_granel_id: rows[0].id }));
    expect(res.status).toBe(201);
    expect(res.body.tipo_granel_id).toBe(rows[0].id);

    const edit = await request(app).put(`/api/productos/${res.body.id}`).set(auth(admin.token))
      .send(granel({ tipo_granel_id: '' }));
    expect(edit.status).toBe(200);
    expect(edit.body.tipo_granel_id).toBeNull();
  });

  it('el polvo no lleva tipo aunque lo mande', async () => {
    const { rows } = await pool.query(`INSERT INTO tipos_granel (nombre) VALUES ('Jabón') RETURNING id`);
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send({ nombre: 'TRATA', tipo_liquido: 'granel', forma: 'polvo', precio_botella: 10, tipo_granel_id: rows[0].id });
    expect(res.status).toBe(201);
    expect(res.body.tipo_granel_id).toBeNull();
  });

  it('un tipo que no existe → 400', async () => {
    const res = await request(app).post('/api/productos').set(auth(admin.token))
      .send(granel({ tipo_granel_id: 99999 }));
    expect(res.status).toBe(400);
  });
});

// La existencia va en medidas y se lee con los tamaños del producto: con
// existencia o algo apartado, los tamaños no se cambian.
describe('editar los tamaños de un producto con existencia', () => {
  const datos = (extra = {}) => ({
    nombre: 'OXXI', tipo_liquido: 'granel', forma: 'liquido',
    volumen_envase_ml: 20000, botella_ml: 800, medida_ml: 200, ...extra,
  });
  async function conBotellas(n) {
    const res = await request(app).post('/api/productos').set(auth(admin.token)).send(datos({ stock_botellas: n }));
    expect(res.status).toBe(201);
    return res.body.id;
  }
  const stock = async (id) =>
    Number((await pool.query('SELECT stock_actual FROM productos WHERE id = $1', [id])).rows[0].stock_actual);

  it('con existencia, cambiar la medida se rechaza y la existencia no se mueve', async () => {
    const id = await conBotellas(10);
    const antes = await stock(id);
    const res = await request(app).put(`/api/productos/${id}`).set(auth(admin.token)).send(datos({ medida_ml: 100 }));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Registra una salida/);
    expect(await stock(id)).toBe(antes);
  });

  it('con existencia sí se cambian el nombre y los precios', async () => {
    const id = await conBotellas(10);
    const res = await request(app).put(`/api/productos/${id}`).set(auth(admin.token))
      .send(datos({ nombre: 'OXXI PLUS', precio_unitario: 9 }));
    expect(res.status).toBe(200);
    expect(res.body.nombre).toBe('OXXI PLUS');
  });

  it('sin existencia los tamaños se pueden corregir', async () => {
    const id = await conBotellas(0);
    const res = await request(app).put(`/api/productos/${id}`).set(auth(admin.token)).send(datos({ medida_ml: 100 }));
    expect(res.status).toBe(200);
    expect(Number(res.body.medida_ml)).toBe(100);
  });
});

// Lo apartado en una nota ya salió: cuenta en Salidas el día que se apartó y
// no queda en "Queda al final"; al descontarse otro día no vuelve a contar.
describe('GET /api/productos/reporte-diario — apartados', () => {
  const crearMarca = () => seedProducto({
    nombre: 'Suavizante', tipo_liquido: 'marca', botella_ml: 1, medida_ml: 1,
    precio_unitario: null, precio_botella: 30, stock_actual: 5,
  });
  /** Venta de mostrador (se descuenta al momento) o, sin pagar, Por Encargo (queda apartado). */
  const vender = async (id, cantidad, estado_pago) => {
    if (estado_pago === 'PAGADO') {
      return request(app).post('/api/notas').set(auth(admin.token)).send({
        tipo_servicio: 'PRODUCTOS', estado_pago, forma_pago: 'EFECTIVO',
        productos: [{ producto_id: id, cantidad }],
      });
    }
    await seedAjustes({ tope_carga_grande: 100 });
    return request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: await seedCliente(), tipo_prenda: 'ROPA', estado_pago,
      cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana', productos: [{ producto_id: id, cantidad }] }],
    });
  };

  it('5 piezas, se venden 2 y 1 se aparta: salieron 3 y quedan 2', async () => {
    const id = await crearMarca();
    expect((await vender(id, 2, 'PAGADO')).status).toBe(201);
    expect((await vender(id, 1, 'PENDIENTE')).status).toBe(201);

    const res = await request(app).get('/api/productos/reporte-diario').set(auth(admin.token));
    const p = res.body.productos.find((x) => x.id === id);
    expect(p.vendido_vigente_medidas).toBe(2);
    expect(p.apartado_medidas).toBe(1);
    expect(p.fin_botellas_medidas).toBe(2);

    // El detalle de Salidas trae la venta y el apartado.
    const hoy = res.body.fecha;
    const movs = await request(app).get(`/api/productos/${id}/movimientos?fecha=${hoy}&tipo=salidas`).set(auth(admin.token));
    expect(movs.body.map((m) => m.tipo).sort()).toEqual(['apartado', 'venta']);
  });

  it('dice en qué notas está lo apartado', async () => {
    const id = await crearMarca();
    await vender(id, 2, 'PAGADO');
    const nota = (await vender(id, 1, 'PENDIENTE')).body;
    const res = await request(app).get(`/api/productos/${id}/apartados`).set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nota_id).toBe(nota.id);
    expect(Number(res.body[0].cantidad)).toBe(1);
  });

  it('lo apartado ayer y cobrado hoy salió ayer, no hoy', async () => {
    const id = await crearMarca();
    const nota = (await vender(id, 1, 'PENDIENTE')).body;
    await pool.query("UPDATE nota_productos SET created_at = now() - interval '1 day' WHERE nota_id = $1", [nota.id]);
    await request(app).patch(`/api/notas/${nota.id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);

    const hoy = (await request(app).get('/api/productos/reporte-diario').set(auth(admin.token))).body;
    const p = hoy.productos.find((x) => x.id === id);
    expect(p.vendido_vigente_medidas).toBe(0);
    expect(p.apartado_medidas).toBe(0);
    expect(p.inicio_botellas_medidas).toBe(4); // ya no estaba libre al empezar el día
    expect(p.fin_botellas_medidas).toBe(4);

    const ayer = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const r = (await request(app).get(`/api/productos/reporte-diario?fecha=${ayer}`).set(auth(admin.token))).body;
    expect(r.productos.find((x) => x.id === id).apartado_medidas).toBe(1);
  });
});

describe('GET /api/productos/reporte-diario — notas de antes del historial', () => {
  it('un renglón descontado sin movimiento de venta no queda como apartado en días viejos', async () => {
    const id = await seedProducto({
      nombre: 'Suavizante', tipo_liquido: 'marca', botella_ml: 1, medida_ml: 1,
      precio_unitario: null, precio_botella: 30, stock_actual: 5,
    });
    const venta = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'PRODUCTOS', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      productos: [{ producto_id: id, cantidad: 1 }],
    });
    // Como las de antes del historial: se puso hace 5 días, sin movimiento, y el
    // relleno lo marcó descontado hoy.
    await pool.query('DELETE FROM producto_movimientos WHERE nota_id = $1', [venta.body.id]);
    await pool.query("UPDATE nota_productos SET created_at = now() - interval '5 days' WHERE nota_id = $1", [venta.body.id]);

    const hace3 = new Date(Date.now() - 3 * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const r = (await request(app).get(`/api/productos/reporte-diario?fecha=${hace3}`).set(auth(admin.token))).body;
    // Sin el arreglo contaba como apartado ese día y "Queda" salía en 3.
    expect(r.productos.find((x) => x.id === id).fin_botellas_medidas).toBe(4);
  });
});
