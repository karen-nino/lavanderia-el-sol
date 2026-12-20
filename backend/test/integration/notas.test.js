import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { liberarMaquinasCierreDelDia } from '../../jobs/cierreDelDia.js';
import {
  pool, limpiarBase, seedSucursal, seedUsuario, seedMaquina,
  seedCliente, seedProducto, seedAjustes, seedEtiquetas, auth,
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
  // Los precios de los servicios Por Encargo (Chica 120, Grande 150, Edredón
  // 180) van de entrada, como en la aplicación: sin ellos no se puede crear la
  // nota. Cada prueba que necesite otros los sobreescribe con seedAjustes.
  await seedAjustes();
});

describe('POST /api/notas — validaciones', () => {
  const base = { tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE' };

  it('tipo_servicio inválido → 400', async () => {
    const res = await request(app).post('/api/notas').set(auth(admin.token))
      .send({ ...base, tipo_servicio: 'NOPE' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/tipo de servicio válido/i);
  });

  it('estado_pago inválido → 400', async () => {
    const res = await request(app).post('/api/notas').set(auth(admin.token))
      .send({ ...base, tipo_servicio: 'AUTOSERVICIO', estado_pago: 'X' });
    expect(res.status).toBe(400);
  });

  // Por Encargo sin cliente es la nota de mostrador.
  it('Por Encargo sin cliente_id se crea a nombre de Mostrador', async () => {
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO',
      tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      tiempo_entrega: 'DOS_DIAS',
      cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(201);
    expect(res.body.cliente_id).toBeNull();
    // El teléfono del ticket se captura aparte, a nivel nota: nace vacío.
    expect(res.body.telefono ?? null).toBeNull();
  });

  // Y el teléfono que se le captura para mandarle el ticket o el aviso vive en
  // la nota, no en un cliente inventado.
  it('a una nota de mostrador se le puede guardar un teléfono', async () => {
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO',
      tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      tiempo_entrega: 'DOS_DIAS',
      cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    const res = await request(app)
      .patch(`/api/notas/${creada.body.id}/telefono`)
      .set(auth(admin.token))
      .send({ telefono: '33 1234 5678' });
    expect(res.status).toBe(200);
    expect(res.body.telefono).toBe('3312345678');
  });

  it('cargas vacías → 400', async () => {
    const res = await request(app).post('/api/notas').set(auth(admin.token))
      .send({ ...base, tipo_servicio: 'AUTOSERVICIO', cargas: [] });
    expect(res.status).toBe(400);
  });

  it('carga sin tipo de lavado ni secado → 400', async () => {
    const res = await request(app).post('/api/notas').set(auth(admin.token))
      .send({ ...base, tipo_servicio: 'AUTOSERVICIO', cargas: [{ tipo_prenda: 'ROPA' }] });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/notas — Autoservicio (happy path)', () => {
  it('crea la nota con tipo de lavado, sin máquina y todavía sin cobrar nada', async () => {
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO',
      tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });

    expect(res.status).toBe(201);
    expect(res.body.tipo_servicio).toBe('AUTOSERVICIO');
    // Nace En Espera SIN máquina: la física se asigna después en Salidas.
    expect(res.body.estado).toBe('EN_ESPERA');
    expect(res.body.folio).toMatch(/^\d{4}$/);
    expect(res.body.cargas).toHaveLength(1);
    expect(res.body.cargas[0].lavadora_id).toBeNull();
    expect(res.body.cargas[0].lavadora_tipo).toBe('mediana');
    // Autoservicio no se tarifa al crear: la máquina se cobra al asignarla en Salidas.
    expect(Number(res.body.precio_total)).toBe(0);

    const detalle = await request(app).get(`/api/notas/${res.body.id}`).set(auth(admin.token));
    expect(detalle.status).toBe(200);
    expect(detalle.body.folio).toBe(res.body.folio);
    expect(detalle.body.cargas[0].lavadora_tipo_previsto).toBe('mediana');

    const lista = await request(app).get('/api/notas').set(auth(admin.token));
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
  });
});

// El alta de Autoservicio elige la máquina (no su tipo): la nota nace tarifada,
// con la máquina asignada y sin arrancar.
describe('POST /api/notas — Autoservicio con máquina elegida en el alta', () => {
  const crearCon = (cargas) => request(app).post('/api/notas').set(auth(admin.token)).send({
    tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE', cargas,
  });

  it('cobra la tarifa de la máquina elegida y la deja asignada sin arrancar', async () => {
    await seedAjustes({ precio_carga_mediana: 70, precio_carga_secadora: 45 });
    const lavadora = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const secadora = await seedMaquina({ nombre: 'S1', tipo: 'secadora', tamano: 'mediana' });

    const res = await crearCon([{ lavadora_id: lavadora }, { secadora_id: secadora }]);

    expect(res.status).toBe(201);
    // Nace En Espera: elegir la máquina no la arranca, eso se hace en Salidas.
    expect(res.body.estado).toBe('EN_ESPERA');
    expect(res.body.cargas).toHaveLength(2);
    expect(res.body.cargas[0].lavadora_id).toBe(lavadora);
    // La marca de "usada" nace puesta, igual que al asignar desde Salidas: es
    // lo que distingue una máquina puesta de un tipo esperando máquina.
    expect(res.body.cargas[0].lavadora_usada_id).toBe(lavadora);
    expect(Number(res.body.cargas[0].precio_lavadora)).toBe(70);
    expect(Number(res.body.cargas[1].precio_secadora)).toBe(45);
    expect(Number(res.body.precio_total)).toBe(115);

    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lavadora]);
    expect(rows[0].estado).toBe('disponible');
  });

  it('la lavadora jumbo cobra su tarifa', async () => {
    await seedAjustes({ precio_carga_mediana: 70, precio_carga_jumbo: 90 });
    const jumbo = await seedMaquina({ nombre: 'L8', tipo: 'lavadora_jumbo', tamano: 'jumbo' });
    const res = await crearCon([{ lavadora_id: jumbo }]);
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(90);
  });

  it('se puede cobrar sin pasar por Salidas: la máquina ya está puesta', async () => {
    await seedAjustes({ precio_carga_mediana: 70 });
    const lavadora = await seedMaquina({ nombre: 'L2', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const nota = await crearCon([{ lavadora_id: lavadora }]);

    const cobro = await request(app).patch(`/api/notas/${nota.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });
    expect(cobro.status).toBe(200);
    expect(cobro.body.estado_pago).toBe('PAGADO');
  });

  it('una máquina que ya no está libre se rechaza con su nombre', async () => {
    const ocupada = await seedMaquina({
      nombre: 'L3', tipo: 'lavadora_mediana', tamano: 'mediana', estado: 'en_uso',
    });
    const res = await crearCon([{ lavadora_id: ocupada }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/L3 ya no está disponible/i);
  });

  it('una máquina que otra nota ya tiene apuntada se rechaza', async () => {
    // Apuntarla no la aparta —en Salidas se puede compartir y se la queda quien
    // inicie primero—, pero el alta la COBRA: venderla dos veces deja a un
    // cliente esperando a que el otro termine.
    const lavadora = await seedMaquina({ nombre: 'L9', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const primera = await crearCon([{ lavadora_id: lavadora }]);
    expect(primera.status).toBe(201);

    const segunda = await crearCon([{ lavadora_id: lavadora }]);
    expect(segunda.status).toBe(400);
    expect(segunda.body.message).toMatch(/L9 ya está apartada/i);
  });

  it('una secadora no vale como lavadora', async () => {
    const secadora = await seedMaquina({ nombre: 'S2', tipo: 'secadora', tamano: 'mediana' });
    const res = await crearCon([{ lavadora_id: secadora }]);
    expect(res.status).toBe(400);
  });

  it('una máquina vacía —sin máquina y sin tipo— no se acepta', async () => {
    const res = await crearCon([{ tipo_prenda: 'ROPA' }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/lavadora o una secadora/i);
  });
});

describe('lecturas del modelo por cargas (invariantes que deben sobrevivir el refactor)', () => {
  async function crearAutoservicio() {
    const lavadoraId = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO',
      tipo_prenda: 'ROPA',
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    const cargaId = crea.body.cargas[0].id;
    await request(app).patch(`/api/notas/${crea.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${crea.body.id}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lavadoraId });
    return { notaId: crea.body.id, lavadoraId };
  }

  it('getNotaById devuelve las cargas con la info de su lavadora', async () => {
    const { notaId, lavadoraId } = await crearAutoservicio();
    const res = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.cargas).toHaveLength(1);
    expect(res.body.cargas[0].lavadora_id).toBe(lavadoraId);
    expect(res.body.cargas[0].lavadora_nombre).toBe('Lavadora 1');
    expect(res.body.cargas[0].lavadora_estado).toBe('en_uso');
  });

  it('getNotas marca hay_lavadora_activa cuando una lavadora corre', async () => {
    await crearAutoservicio();
    const res = await request(app).get('/api/notas').set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].hay_lavadora_activa).toBe(true);
    expect(res.body[0].hay_secadora_activa).toBe(false);
    expect(res.body[0].maquinas_nombres).toContain('Lavadora 1');
    // La lista dice qué máquina está usando la nota.
    expect(res.body[0].maquinas_en_uso).toEqual(['Lavadora 1']);
  });

});

describe('POST /api/notas — Por Encargo', () => {
  it('nace En Espera con el tipo de máquina elegido, sin máquina asignada', async () => {
    const clienteId = await seedCliente({ nombre: 'Ana', apellido: 'López' });

    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO',
      cliente_id: clienteId,
      tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      tiempo_entrega: 'DOS_DIAS',
      cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });

    expect(res.status).toBe(201);
    expect(res.body.tipo_servicio).toBe('POR_ENCARGO');
    expect(res.body.estado).toBe('EN_ESPERA');
    expect(res.body.estado_pago).toBe('PENDIENTE');
    expect(res.body.cliente_id).toBe(clienteId);
    // No se reserva máquina: la carga guarda el tipo previsto. El precio es el del
    // servicio Chica (120), no la tarifa de la máquina.
    expect(res.body.cargas).toHaveLength(1);
    expect(res.body.cargas[0].lavadora_id).toBeNull();
    expect(res.body.cargas[0].lavadora_tipo).toBe('mediana');
    expect(Number(res.body.precio_total)).toBe(120);

    const detalle = await request(app).get(`/api/notas/${res.body.id}`).set(auth(admin.token));
    expect(detalle.body.cliente_nombre).toBe('Ana');
    // El detalle expone el tipo previsto para asignar la máquina en Salidas.
    expect(detalle.body.cargas[0].lavadora_tipo_previsto).toBe('mediana');
    expect(detalle.body.cargas[0].lavadora_id).toBeNull();
  });

  it('asignar-carga-maquina pone la máquina en la carga (y rechaza una secadora)', async () => {
    const clienteId = await seedCliente();
    const lavMed = await seedMaquina({ nombre: 'Lav Mediana', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const sec = await seedMaquina({ nombre: 'Sec 1', tipo: 'secadora', tamano: 'mediana' });

    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    const cargaId = nota.body.cargas[0].id;

    // Una secadora nunca entra en el hueco de lavadora.
    const malo = await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: cargaId, slot: 'lavadora', maquina_id: sec });
    expect(malo.status).toBe(400);

    const ok = await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: cargaId, slot: 'lavadora', maquina_id: lavMed });
    expect(ok.status).toBe(200);
    expect(ok.body.cargas[0].lavadora_id).toBe(lavMed);
    expect(ok.body.cargas[0].lavadora_nombre).toBe('Lav Mediana');
    // La máquina queda asignada En Espera (no se arranca sola).
    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lavMed]);
    expect(rows[0].estado).toBe('disponible');
    expect(ok.body.estado).toBe('EN_ESPERA');
  });

  // El tamaño no ata la asignación: se cobra el tope de la carga, congelado al crearla.
  it('asignar-carga-maquina acepta una jumbo en una carga mediana, sin mover el precio', async () => {
    const clienteId = await seedCliente();
    const lavJum = await seedMaquina({ nombre: 'Lav Jumbo', tipo: 'lavadora_jumbo', tamano: 'jumbo' });

    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    const antes = Number(nota.body.precio_total);

    const ok = await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token))
      .send({ carga_id: nota.body.cargas[0].id, slot: 'lavadora', maquina_id: lavJum });
    expect(ok.status).toBe(200);
    expect(ok.body.cargas[0].lavadora_id).toBe(lavJum);
    expect(Number(ok.body.precio_total)).toBe(antes);
  });

  // El edredón va en la lavadora que esté libre, también en Por Encargo.
  it('asignar-carga-maquina acepta una mediana para un edredón', async () => {
    const clienteId = await seedCliente();
    const lavMed = await seedMaquina({ nombre: 'Lav Mediana', tipo: 'lavadora_mediana', tamano: 'mediana' });

    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'jumbo', tipo_prenda: 'EDREDON', lavadora_tipo: 'jumbo' }],
    });
    expect(nota.status).toBe(201);

    const res = await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token))
      .send({ carga_id: nota.body.cargas[0].id, slot: 'lavadora', maquina_id: lavMed });
    expect(res.status).toBe(200);
    expect(res.body.cargas[0].lavadora_id).toBe(lavMed);
  });

  it('tiempo_entrega inválido → 400', async () => {
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', tiempo_entrega: 'NORMAL',
      cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cuándo se entrega/i);
  });

  it('cliente de otra sucursal → 400', async () => {
    await seedSucursal('norte', 'Norte');
    const ajeno = await seedCliente({ sucursal: 'norte' });
    const res = await request(app).post('/api/notas').set(auth(admin.token, 'centro')).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: ajeno, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cliente/i);
  });
});

// Lo cobrado en un corte cerrado no se deshace: la nota puede subir (lo cobrado
// pasa a abono de aquel corte), pero no bajar, porque ese corte ya cuenta la venta.
describe('un cobro congelado en su corte no se deshace por un cambio', () => {
  async function notaPagadaEnCorteCerrado() {
    // Autoservicio cobra la BOTELLA, así que sin `precio_botella` el producto
    // valdría 0 y quitarlo no movería el total (que es lo que se prueba).
    const productoId = await seedProducto({ nombre: 'Jabón', stock_actual: 50, precio_botella: 30 });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA',
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
      productos: [{ producto_id: productoId, cantidad: 1 }],
    });
    expect(nota.status).toBe(201);
    // Su cobro queda atado a una caja ya cerrada.
    const { rows: caja } = await pool.query(
      `INSERT INTO cajas (usuario_apertura_id, estado, monto_inicial, abierta_at, cerrada_at, sucursal)
       VALUES ($1, 'cerrada', 0, NOW() - INTERVAL '1 day', NOW() - INTERVAL '12 hours', 'centro')
       RETURNING id`, [admin.id]
    );
    await pool.query('UPDATE notas SET caja_id = $1 WHERE id = $2', [caja[0].id, nota.body.id]);
    return { notaId: nota.body.id, productoId };
  }

  it('quitar un producto se rechaza con 409 y el pago no se mueve', async () => {
    const { notaId, productoId } = await notaPagadaEnCorteCerrado();
    const res = await request(app).delete(`/api/notas/${notaId}/productos/${productoId}`)
      .set(auth(admin.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/corte cerrado/i);

    const { rows } = await pool.query('SELECT estado_pago, caja_id FROM notas WHERE id = $1', [notaId]);
    expect(rows[0].estado_pago).toBe('PAGADO');
    expect(rows[0].caja_id).not.toBeNull();
  });

  it('subir el total deja lo cobrado como abono de aquel corte y la nota debe la diferencia', async () => {
    const { notaId, productoId } = await notaPagadaEnCorteCerrado();
    const { rows: [antes] } = await pool.query(
      'SELECT precio_total, caja_id, pagado_en FROM notas WHERE id = $1', [notaId]
    );
    const res = await request(app).patch(`/api/notas/${notaId}/productos/${productoId}`)
      .set(auth(admin.token)).send({ cantidad: 2 });
    expect(res.status).toBe(200);

    const { rows: [nota] } = await pool.query(
      'SELECT precio_total, estado_pago, caja_id FROM notas WHERE id = $1', [notaId]
    );
    expect(nota.estado_pago).toBe('PENDIENTE');
    expect(Number(nota.precio_total)).toBe(Number(antes.precio_total) + 30);

    const { rows: abonos } = await pool.query(
      'SELECT monto, caja_id, forma_pago, created_at FROM nota_abonos WHERE nota_id = $1', [notaId]
    );
    expect(abonos).toHaveLength(1);
    expect(Number(abonos[0].monto)).toBe(Number(antes.precio_total));
    expect(abonos[0].caja_id).toBe(antes.caja_id);
    expect(abonos[0].forma_pago).toBe('EFECTIVO');
    expect(abonos[0].created_at.getTime()).toBe(antes.pagado_en.getTime());
  });

  // Tras subir, lo pagado vive como abono de aquel corte: bajar de ahí no se
  // puede, y el aviso no pide revertir un abono que ya no se revierte.
  it('después de subir, bajar de lo ya pagado se rechaza como corte cerrado', async () => {
    const { notaId, productoId } = await notaPagadaEnCorteCerrado();
    await request(app).patch(`/api/notas/${notaId}/productos/${productoId}`)
      .set(auth(admin.token)).send({ cantidad: 2 }).expect(200);
    const res = await request(app).delete(`/api/notas/${notaId}/productos/${productoId}`)
      .set(auth(admin.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/corte cerrado/i);
  });

  // Borrar la nota entera era la única puerta que seguía abierta: el corte de
  // aquel día conserva la venta y Ventas, que suma notas vivas, la perdía.
  it('borrar la nota entera también se rechaza con 409', async () => {
    const { notaId } = await notaPagadaEnCorteCerrado();
    const res = await request(app).delete(`/api/notas/${notaId}`).set(auth(adminMain.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/corte cerrado/i);

    const { rows } = await pool.query('SELECT estado_pago FROM notas WHERE id = $1', [notaId]);
    expect(rows).toHaveLength(1);              // la nota sigue ahí
    expect(rows[0].estado_pago).toBe('PAGADO');
  });

  it('con la caja de ese cobro abierta, la nota sí se borra', async () => {
    const { notaId } = await notaPagadaEnCorteCerrado();
    await pool.query("UPDATE cajas SET estado = 'abierta', cerrada_at = NULL WHERE id = (SELECT caja_id FROM notas WHERE id = $1)", [notaId]);
    await request(app).delete(`/api/notas/${notaId}`).set(auth(adminMain.token)).expect(204);
    const { rows } = await pool.query('SELECT id FROM notas WHERE id = $1', [notaId]);
    expect(rows).toHaveLength(0);
  });

  it('con la caja de ese cobro ABIERTA sí se puede', async () => {
    const { notaId, productoId } = await notaPagadaEnCorteCerrado();
    await pool.query("UPDATE cajas SET estado = 'abierta', cerrada_at = NULL WHERE id = (SELECT caja_id FROM notas WHERE id = $1)", [notaId]);
    const res = await request(app).delete(`/api/notas/${notaId}/productos/${productoId}`)
      .set(auth(admin.token));
    expect(res.status).toBe(204);
    const { rows } = await pool.query('SELECT estado_pago, por_devolver FROM notas WHERE id = $1', [notaId]);
    expect(rows[0].estado_pago).toBe('PAGADO');
    expect(Number(rows[0].por_devolver)).toBeGreaterThan(0);
  });
});

// La pantalla usa este campo para NO prometer "Por Entregar" al cerrar una
// máquina. Tiene que ver todo lo que sobrevive a ese cierre, no solo lo que
// falta asignar: una máquina puesta y sin arrancar, o detenida a media vuelta,
// deja la nota en proceso igual.
describe('trabajo pendiente de una nota', () => {
  async function conCarga(extra = {}) {
    const lavadoraId = await seedMaquina({ nombre: `L-${Math.random().toString(36).slice(2, 7)}`, tipo: 'lavadora_mediana' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: await seedCliente(), tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'mediana', ...extra }],
    });
    return { notaId: nota.body.id, cargaId: nota.body.cargas[0].id, lavadoraId };
  }
  const pendiente = async (notaId) => {
    const lista = await request(app).get('/api/notas').set(auth(admin.token));
    return lista.body.find(n => n.id === notaId).trabajo_pendiente;
  };

  it('una máquina que la carga compró y no tiene puesta cuenta como pendiente', async () => {
    const { notaId } = await conCarga({ secadora_tipo: 'mediana' });
    expect(await pendiente(notaId)).toBe(true);
  });

  it('una máquina puesta y sin arrancar también', async () => {
    const { notaId, cargaId, lavadoraId } = await conCarga();
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: lavadoraId }).expect(200);
    expect(await pendiente(notaId)).toBe(true);
  });

  it('la máquina que está CORRIENDO no cuenta: es la que se va a cerrar', async () => {
    const { notaId, cargaId, lavadoraId } = await conCarga();
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lavadoraId }).expect(200);
    expect(await pendiente(notaId)).toBe(false);
  });

  it('un ciclo DETENIDO vuelve a dejar trabajo, aunque la máquina ya había arrancado', async () => {
    const { notaId, cargaId, lavadoraId } = await conCarga();
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lavadoraId });
    await request(app).patch(`/api/maquinas/${lavadoraId}/detener-ciclo`).set(auth(admin.token)).expect(200);
    expect(await pendiente(notaId)).toBe(true);
  });
});

describe('encadenar el secado es cosa de Autoservicio', () => {
  async function conLavadoraPuesta(tipo_servicio) {
    const lavadoraId = await seedMaquina({ nombre: `L-${tipo_servicio}`, tipo: 'lavadora_mediana' });
    const extra = tipo_servicio === 'POR_ENCARGO' ? { cliente_id: await seedCliente() } : {};
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio, tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE', ...extra,
      cargas: [{ lavadora_tipo: 'mediana', secadora_tipo: 'mediana' }],
    });
    expect(nota.status).toBe(201);
    await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token))
      .send({ carga_id: nota.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId })
      .expect(200);
    const lista = await request(app).get('/api/notas').set(auth(admin.token));
    const fila = lista.body.find(n => n.id === nota.body.id);
    return { lavadoraId, marcadas: fila.lavadoras_con_secado_ids };
  }

  it('en Autoservicio la lavadora con secado pendiente queda marcada', async () => {
    const { lavadoraId, marcadas } = await conLavadoraPuesta('AUTOSERVICIO');
    expect(marcadas.map(Number)).toContain(lavadoraId);
  });

  // La ropa se queda en el local: la lavadora cierra su carga y la secadora se
  // asigna y arranca aparte, desde Salidas.
  it('en Por Encargo no se marca ninguna, aunque la carga lleve secado', async () => {
    const { marcadas } = await conLavadoraPuesta('POR_ENCARGO');
    expect(marcadas).toEqual([]);
  });
});

describe('quién se queda con la máquina: la primera que inicia', () => {
  // Pagada por omisión: en autoservicio no se arranca una carga sin cobrar.
  // Las que solo apartan la máquina para cancelarse después van sin pagar,
  // porque una nota ya cobrada no se cancela sin revertir el pago primero.
  const crearConTipo = ({ pagada = true } = {}) =>
    request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA',
      ...(pagada ? { estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' } : { estado_pago: 'PENDIENTE' }),
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
  const asignarACarga = (notaId, cargaId, maquinaId) =>
    request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: maquinaId });
  const iniciar = (notaId, maquinaId) =>
    request(app).patch(`/api/notas/${notaId}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: maquinaId });

  it('dos notas pueden tener asignada la misma lavadora mientras esté libre', async () => {
    const lav = await seedMaquina({ nombre: 'L-compartida', tipo: 'lavadora_mediana' });
    const a = (await crearConTipo()).body;
    const b = (await crearConTipo()).body;
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);
  });

  it('la primera en iniciar se la queda; la otra recibe 409 con el folio', async () => {
    const lav = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana' });
    const a = (await crearConTipo()).body;
    const b = (await crearConTipo()).body;
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);

    await iniciar(a.id, lav).expect(200);           // A llegó primero

    const res = await iniciar(b.id, lav);           // B llega tarde
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/ya la está usando la nota/i);
    expect(res.body.message).toMatch(new RegExp(a.folio));   // dice quién la tiene
    expect(res.body.message).toMatch(/cámbiala/i);           // y qué hacer
  });

  it('dos "Iniciar" simultáneos: solo uno arranca', async () => {
    const lav = await seedMaquina({ nombre: 'L-race', tipo: 'lavadora_mediana' });
    const a = (await crearConTipo()).body;
    const b = (await crearConTipo()).body;
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);

    const res = await Promise.all([iniciar(a.id, lav), iniciar(b.id, lav)]);
    expect(res.filter(r => r.status === 200)).toHaveLength(1);
    expect(res.filter(r => r.status === 409)).toHaveLength(1);
  });

  // Tener la máquina asignada no es lo mismo que estarla usando: si no se
  // distinguen, la nota que solo la tenía asignada apaga la lavadora de la que
  // sí la está usando (con Sonoff, a media lavada).
  it('cancelar la nota que NO la arrancó no apaga la lavadora de la que sí', async () => {
    const lav = await seedMaquina({ nombre: 'L-cancel', tipo: 'lavadora_mediana' });
    const a = (await crearConTipo()).body;
    const b = (await crearConTipo({ pagada: false })).body;   // se va a cancelar
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);
    await iniciar(a.id, lav).expect(200);

    await request(app).patch(`/api/notas/${b.id}/estado`).set(auth(admin.token))
      .send({ estado: 'CANCELADA' }).expect(200);

    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lav]);
    expect(rows[0].estado).toBe('en_uso');   // A sigue lavando
  });

  it('eliminar la nota que NO la arrancó tampoco la apaga', async () => {
    const lav = await seedMaquina({ nombre: 'L-borrar', tipo: 'lavadora_mediana' });
    const a = (await crearConTipo()).body;
    const b = (await crearConTipo()).body;
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);
    await iniciar(a.id, lav).expect(200);

    await request(app).delete(`/api/notas/${b.id}`).set(auth(adminMain.token)).expect(204);

    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lav]);
    expect(rows[0].estado).toBe('en_uso');
  });

  // Al arrancar el secado, la lavadora de esa carga se da por terminada y se
  // libera. Si la carga solo la tenía asignada y quien la está usando es otra
  // nota, liberarla cortaba esa lavada a media (y con Sonoff, apagaba la
  // máquina físicamente).
  it('arrancar mi secadora no libera la lavadora que usa otra nota', async () => {
    const lav = await seedMaquina({ nombre: 'L-ajena', tipo: 'lavadora_mediana' });
    const sec = await seedMaquina({ nombre: 'S-propia', tipo: 'secadora' });

    const a = (await crearConTipo()).body;   // la va a usar de verdad
    // B tiene la misma lavadora asignada (aún libre) y además su secadora.
    const b = (await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA',
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana', secadora_tipo: 'mediana' }],
    })).body;
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);
    await request(app).patch(`/api/notas/${b.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: b.cargas[0].id, slot: 'secadora', maquina_id: sec }).expect(200);

    await iniciar(a.id, lav).expect(200);    // A se queda la lavadora
    await iniciar(b.id, sec).expect(200);    // B arranca solo su secadora

    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lav]);
    expect(rows[0].estado).toBe('en_uso');   // la lavada de A sigue viva
    const notaA = await pool.query('SELECT estado FROM notas WHERE id = $1', [a.id]);
    expect(notaA.rows[0].estado).toBe('LAVANDO');
    // Y B no se cuenta como lavando: solo tiene la lavadora asignada.
    const notaB = await pool.query('SELECT estado FROM notas WHERE id = $1', [b.id]);
    expect(notaB.rows[0].estado).toBe('SECANDO');
  });

  it('la nota que perdió puede cambiar a otra lavadora y arrancarla', async () => {
    const lav = await seedMaquina({ nombre: 'L-ocupada', tipo: 'lavadora_mediana' });
    const otra = await seedMaquina({ nombre: 'L-libre', tipo: 'lavadora_mediana' });
    const a = (await crearConTipo()).body;
    const b = (await crearConTipo()).body;
    await asignarACarga(a.id, a.cargas[0].id, lav).expect(200);
    await asignarACarga(b.id, b.cargas[0].id, lav).expect(200);
    await iniciar(a.id, lav).expect(200);

    await request(app).patch(`/api/notas/${b.id}/cambiar-maquina`).set(auth(admin.token))
      .send({ maquina_actual_id: lav, maquina_nueva_id: otra }).expect(200);
    await iniciar(b.id, otra).expect(200);
  });
});

// Un cobro vale para el costo que tenía la nota en ese momento: si después se
// le agrega (o se le quita) una máquina o un producto y el total se mueve, el
// pago deja de corresponder y la nota vuelve a PENDIENTE para cobrarla por el
// importe nuevo.
describe('un cambio de costo desmarca el pago', () => {
  it('agregar una máquina cobrada a una nota PAGADA la deja PENDIENTE', async () => {
    const creada = await crearNotaEncargo('PAGADO');
    expect(creada.body.estado_pago).toBe('PAGADO');
    const total = Number(creada.body.precio_total);

    const secadoraId = await seedMaquina({ nombre: 'S-cambio', tipo: 'secadora' });
    const res = await request(app).patch(`/api/notas/${creada.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [secadoraId], cobrar: true });

    expect(res.status).toBe(200);
    expect(Number(res.body.precio_total)).toBeGreaterThan(total);
    expect(res.body.estado_pago).toBe('PENDIENTE');
    expect(res.body.forma_pago).toBeNull();
    // Sale del corte de caja hasta que se vuelva a cobrar.
    expect(res.body.pagado_en).toBeNull();
  });

  it('una máquina SIN cobro no mueve el total y respeta el pago', async () => {
    const creada = await crearNotaEncargo('PAGADO');
    const total = Number(creada.body.precio_total);

    const secadoraId = await seedMaquina({ nombre: 'S-gratis', tipo: 'secadora' });
    const res = await request(app).patch(`/api/notas/${creada.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [secadoraId], cobrar: false });

    expect(res.status).toBe(200);
    expect(Number(res.body.precio_total)).toBe(total);
    expect(res.body.estado_pago).toBe('PAGADO');
  });

  it('una nota PENDIENTE sigue pendiente (no hay pago que deshacer)', async () => {
    const creada = await crearNotaEncargo('PENDIENTE');
    const secadoraId = await seedMaquina({ nombre: 'S-pend', tipo: 'secadora' });
    const res = await request(app).patch(`/api/notas/${creada.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [secadoraId], cobrar: true });
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PENDIENTE');
  });

  it('deja aviso en la campana con los dos importes', async () => {
    const creada = await crearNotaEncargo('PAGADO');
    const secadoraId = await seedMaquina({ nombre: 'S-aviso', tipo: 'secadora' });
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [secadoraId], cobrar: true }).expect(200);

    const avisos = await request(app).get('/api/notificaciones').set(auth(admin.token));
    const aviso = (avisos.body ?? []).find(n => n.tipo === 'pago_desmarcado');
    expect(aviso).toBeTruthy();
    expect(aviso.mensaje).toMatch(/PENDIENTE de cobro/);
  });

  it('si el total sube y vuelve a bajar a lo abonado, la nota queda PAGADA otra vez', async () => {
    const creada = await crearNotaEncargo('PENDIENTE');
    const id = creada.body.id;
    const total = Number(creada.body.precio_total);
    await request(app).post(`/api/notas/${id}/abonos`).set(auth(admin.token))
      .send({ monto: total, forma_pago: 'TRANSFERENCIA' }).expect(201);

    const sube = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: 5 });
    expect(sube.status).toBe(200);
    expect(sube.body.estado_pago).toBe('PENDIENTE');

    const baja = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: 0 });
    expect(baja.status).toBe(200);
    expect(Number(baja.body.precio_total)).toBe(total);
    expect(baja.body.estado_pago).toBe('PAGADO');
    expect(baja.body.forma_pago).toBe('TRANSFERENCIA');
    expect(baja.body.pagado_por).toBe(admin.id);
    expect(baja.body.pagado_en).not.toBeNull();
  });

  it('si baja a lo abonado una nota liquidada aparte, sigue PAGADA y lo liquidado queda por devolver', async () => {
    const creada = await crearNotaEncargo('PENDIENTE');
    const id = creada.body.id;
    const total = Number(creada.body.precio_total);
    await request(app).post(`/api/notas/${id}/abonos`).set(auth(admin.token))
      .send({ monto: 30, forma_pago: 'EFECTIVO' }).expect(201);
    await request(app).patch(`/api/notas/${id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);

    const res = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: 30 - total });
    expect(res.status).toBe(200);
    expect(Number(res.body.precio_total)).toBe(30);
    expect(res.body.estado_pago).toBe('PAGADO');
    expect(Number(res.body.por_devolver)).toBe(total - 30);
  });
});

// Nota Por Encargo de una carga con lavado mediana (tarifa 70). Va Por Encargo
// y no Autoservicio porque agregar una máquina a la nota SOLO existe ahí: en
// Autoservicio se cobra por adelantado, así que una máquina de más es una nota
// nueva, y el endpoint lo rechaza.
async function crearNotaEncargo(estado_pago) {
  await seedAjustes({ precio_carga_mediana: 70, precio_carga_secadora: 45 });
  const clienteId = await seedCliente();
  const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
    tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
    estado_pago, ...(estado_pago === 'PAGADO' ? { forma_pago: 'EFECTIVO' } : {}),
    cargas: [{ lavadora_tipo: 'mediana' }],
  });
  expect(creada.status).toBe(201);
  return creada;
}

// Por Encargo vende servicios (Chica, Grande, Edredón) a su precio de Ajustes;
// la máquina se decide en Salidas sin tocar el cobro, y lo que se compra aparte
// va a nivel nota.
describe('servicios Por Encargo (sin tipo de máquina)', () => {
  it('cobra el precio de cada servicio y no exige tipo de máquina', async () => {
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [
        { tamano: 'chico',  tipo_prenda: 'ROPA' },
        { tamano: 'chico',  tipo_prenda: 'ROPA' },
        { tamano: 'jumbo',  tipo_prenda: 'EDREDON' },
      ],
    });
    expect(res.status).toBe(201);
    // 120 + 120 + 180, los precios que siembra seedAjustes.
    expect(Number(res.body.precio_total)).toBe(420);
    expect(res.body.cargas).toHaveLength(3);
    for (const c of res.body.cargas) {
      expect(c.lavadora_tipo).toBeNull();
      expect(c.secadora_tipo).toBeNull();
      expect(Number(c.precio_lavadora)).toBe(0);
    }
    // La nota nace En Espera: no hay máquina que arrancar.
    expect(res.body.estado).toBe('EN_ESPERA');
  });

  // El granel que el mostrador agrega a la nota es MATERIAL del servicio: no se
  // cobra aparte —el precio del servicio ya lo paga— pero gasta de su tope.
  it('el granel de la nota va dentro del servicio y gasta de su tope', async () => {
    const clienteId = await seedCliente();
    const jabon = await seedProducto({ nombre: 'Jabón', stock_actual: 100, precio_unitario: 7 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'grande', tipo_prenda: 'ROPA' }],
      productos: [{ producto_id: jabon, cantidad: 1 }],
      ajuste: -20,
    });
    expect(res.status).toBe(201);
    // Servicio Grande 150 − 20 de ajuste: la medida va dentro y no se cobra.
    expect(Number(res.body.precio_total)).toBe(130);
  });

  // El ajuste entra en el presupuesto: un descuento deja menos para pagar el
  // mismo lavado, así que puede dejar el servicio sin aire.
  it('un descuento baja el presupuesto del servicio', async () => {
    const clienteId = await seedCliente();
    const jabon = await seedProducto({ nombre: 'Jabón', stock_actual: 100, precio_unitario: 7 });
    const cargas = [{ tamano: 'grande', tipo_prenda: 'ROPA' }];
    const productos = [{ producto_id: jabon, cantidad: 20 }];
    // Grande: 140 de jabón (la máquina aún no se asigna). Sin descuento cabe en 150…
    const cabe = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas, productos,
    });
    expect(cabe.status).toBe(201);
    // …y con 20 de descuento ya no: quedan 130 para pagar 140.
    const conDescuento = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas, productos, ajuste: -20,
    });
    expect(conDescuento.status).toBe(400);
    expect(conDescuento.body.message).toMatch(/material de la nota/i);
  });

  // Y si con ellos el material se pasa del precio de los servicios, no se crea:
  // servir $210 de jabón en una nota de $150 sería regalarlo.
  it('el granel que rebasa el precio de los servicios → 400', async () => {
    const clienteId = await seedCliente();
    const jabon = await seedProducto({ nombre: 'Jabón caro', stock_actual: 100, precio_unitario: 70 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }], // servicio de 120
      productos: [{ producto_id: jabon, cantidad: 3 }],   // 210 de material
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/material de la nota/i);
  });

  // El de marca no gasta del tope: se vende por unidad y va encima del servicio.
  it('el producto de marca no cuenta contra el precio de los servicios', async () => {
    const clienteId = await seedCliente();
    const marca = await seedProducto({
      nombre: 'Persil', tipo_liquido: 'marca', precio_unitario: 300, precio_botella: 300,
    });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
      productos: [{ producto_id: marca, cantidad: 1 }],
    });
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(420); // 120 del servicio + 300
  });

  // "Otro ciclo" del renglón de la máquina: se vuelve a poner la MISMA máquina
  // en el hueco que acaba de dejar libre. Entra como una pasada repetida —un
  // solo ciclo— y, si la nota ya había pasado a Por Entregar, vuelve a En
  // Espera: si no, no habría forma de encenderla ni de iniciarla.
  it('otro ciclo: repite la máquina, corre un solo ciclo y reabre la nota', async () => {
    const clienteId = await seedCliente();
    const lav = await seedMaquina({ nombre: 'L-otro', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
    });
    const notaId = nota.body.id;
    const total  = Number(nota.body.precio_total);

    // La máquina se agrega en Salidas, abre su renglón, se arranca y se termina.
    const conMaquina = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [lav], cobrar: false });
    expect(conMaquina.status).toBe(200);
    const cargaMaquina = conMaquina.body.cargas.find(c => String(c.lavadora_id) === String(lav));
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lav }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav }).expect(200);

    // Se marca "Procesado", que es lo único que la pasa a Por Entregar.
    await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'LISTA' }).expect(200);

    // Otro ciclo: la misma máquina, al mismo hueco.
    const otro = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(adminMain.token)).send({ maquina_ids: [lav], cobrar: false, carga_id: cargaMaquina.id });
    expect(otro.status).toBe(200);
    // Vuelve a haber trabajo: la nota deja de estar Por Entregar.
    expect(otro.body.estado).toBe('EN_ESPERA');
    // Y el total no se mueve: en Por Encargo lo que se cobra es el servicio.
    expect(Number(otro.body.precio_total)).toBe(total);

    // La vuelta nueva es una repetición: un solo ciclo.
    const { rows } = await pool.query(
      `SELECT ciclo_unico FROM nota_carga_maquinas
        WHERE carga_id = $1 AND slot = 'lavadora' ORDER BY asignada_at, id`, [cargaMaquina.id]
    );
    expect(rows.map(x => x.ciclo_unico)).toEqual([false, true]);
  });

  // Por Encargo pasa a Por Entregar solo con "Procesado": que las máquinas
  // terminen no quiere decir que la ropa esté lista.
  describe('a Por Entregar solo por "Procesado"', () => {
    // Deja la nota con su lavado terminado y devuelve su id y su estado.
    async function trasLavar(nombre, {
      usuario = admin, sucursal = 'centro', cargas = [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
    } = {}) {
      const clienteId = await seedCliente({ sucursal });
      const lav = await seedMaquina({ nombre: `L-${nombre}`, tipo: 'lavadora_mediana', tamano: 'mediana', sucursal });
      const nota = await request(app).post('/api/notas').set(auth(usuario.token, usuario.sucursal)).send({
        tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: cargas[0].tipo_prenda,
        estado_pago: 'PENDIENTE', cargas,
      });
      expect(nota.status).toBe(201);
      const notaId = nota.body.id;
      await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
        .set(auth(usuario.token, usuario.sucursal)).send({ maquina_ids: [lav], cobrar: false }).expect(200);
      await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
        .set(auth(usuario.token, usuario.sucursal)).send({ maquina_id: lav }).expect(200);
      await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
        .set(auth(usuario.token, usuario.sucursal)).send({ lavadora_id: lav }).expect(200);
      const res = await request(app).get(`/api/notas/${notaId}`).set(auth(usuario.token, usuario.sucursal));
      return { notaId, estado: res.body.estado, lav };
    }

    it('sin ninguna lavadora terminada, "Procesado" se rechaza', async () => {
      const clienteId = await seedCliente();
      const lav = await seedMaquina({ nombre: 'L-sin-terminar', tipo: 'lavadora_mediana', tamano: 'mediana' });
      const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
        tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
        estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
      });
      const notaId = nota.body.id;
      const procesar = () => request(app).patch(`/api/notas/${notaId}/estado`)
        .set(auth(admin.token)).send({ estado: 'LISTA' });

      // Sin máquina…
      let res = await procesar();
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/ninguna lavadora/i);

      // …ni con la lavadora todavía lavando.
      await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
        .set(auth(admin.token)).send({ maquina_ids: [lav], cobrar: false }).expect(200);
      await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
        .set(auth(admin.token)).send({ maquina_id: lav }).expect(200);
      res = await procesar();
      expect(res.status).toBe(409);
    });

    // "Doblado": Por Encargo que lavó y secó y espera "Procesado" (en la base, EN_ESPERA).
    const dobladoEnLista = async (notaId) => {
      const lista = await request(app).get('/api/notas').set(auth(admin.token));
      return lista.body.find(x => x.id === notaId).doblado;
    };
    const secar = async (notaId, nombre) => {
      const sec = await seedMaquina({ nombre: `S-${nombre}`, tipo: 'secadora', tamano: 'mediana' });
      await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
        .set(auth(admin.token)).send({ maquina_ids: [sec], cobrar: false }).expect(200);
      await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
        .set(auth(admin.token)).send({ maquina_id: sec }).expect(200);
      await request(app).patch(`/api/notas/${notaId}/terminar-secado`)
        .set(auth(admin.token)).send({ secadora_id: sec }).expect(200);
    };

    it('solo lavada todavía no es "Doblado" (falta secar)', async () => {
      const { notaId } = await trasLavar('dob1');
      expect(await dobladoEnLista(notaId)).toBe(false);
    });

    it('lavada y secada es "Doblado"; ya procesada, no', async () => {
      const { notaId } = await trasLavar('dob2');
      await secar(notaId, 'dob2');
      const det = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
      expect(det.body.estado).toBe('EN_ESPERA');
      expect(await dobladoEnLista(notaId)).toBe(true);

      await request(app).patch(`/api/notas/${notaId}/estado`)
        .set(auth(admin.token)).send({ estado: 'LISTA' }).expect(200);
      expect(await dobladoEnLista(notaId)).toBe(false);
    });

    // "Edredón": en Retiro, Por Encargo de puro edredón con una lavadora terminada
    // (en la base, EN_ESPERA). El edredón no pasa por secadora: nunca sería "Doblado".
    describe('etiqueta "Edredón"', () => {
      const EDREDON = { tamano: 'jumbo', tipo_prenda: 'EDREDON' };
      let adminRetiro;
      beforeEach(async () => {
        await seedSucursal('retiro', 'Retiro');
        adminRetiro = await seedUsuario({ rol: 'admin', sucursal: 'retiro', nombre: 'Retiro' });
      });
      const enLista = async (usuario, notaId) => {
        const lista = await request(app).get('/api/notas').set(auth(usuario.token, usuario.sucursal));
        return lista.body.find(x => x.id === notaId);
      };

      it('en Retiro, puro edredón ya lavado se ve "Edredón"; procesado, ya no', async () => {
        const { notaId, estado } = await trasLavar('edr1', {
          usuario: adminRetiro, sucursal: 'retiro', cargas: [EDREDON],
        });
        expect(estado).toBe('EN_ESPERA');
        expect((await enLista(adminRetiro, notaId)).edredon).toBe(true);

        await request(app).patch(`/api/notas/${notaId}/estado`)
          .set(auth(adminRetiro.token, 'retiro')).send({ estado: 'LISTA' }).expect(200);
        expect((await enLista(adminRetiro, notaId)).edredon).toBe(false);
      });

      it('en otra sucursal, el mismo edredón sigue En Espera', async () => {
        const { notaId } = await trasLavar('edr2', { cargas: [EDREDON] });
        expect((await enLista(admin, notaId)).edredon).toBe(false);
      });

      it('con edredón y ropa en la misma nota, no', async () => {
        const { notaId } = await trasLavar('edr3', {
          usuario: adminRetiro, sucursal: 'retiro',
          cargas: [EDREDON, { tamano: 'chico', tipo_prenda: 'ROPA' }],
        });
        expect((await enLista(adminRetiro, notaId)).edredon).toBe(false);
      });

      it('con una máquina asignada sin iniciar (p. ej. una secadora), todavía no', async () => {
        const { notaId } = await trasLavar('edr4', {
          usuario: adminRetiro, sucursal: 'retiro', cargas: [EDREDON],
        });
        const sec = await seedMaquina({ nombre: 'S-edr4', tipo: 'secadora', tamano: 'mediana', sucursal: 'retiro' });
        await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
          .set(auth(adminRetiro.token, 'retiro')).send({ maquina_ids: [sec], cobrar: false }).expect(200);
        const nota = await enLista(adminRetiro, notaId);
        expect(nota.estado).toBe('EN_ESPERA');
        expect(nota.edredon).toBe(false);
      });

      it('sin lavadora terminada, todavía no', async () => {
        const clienteId = await seedCliente({ sucursal: 'retiro' });
        const nota = await request(app).post('/api/notas').set(auth(adminRetiro.token, 'retiro')).send({
          tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
          estado_pago: 'PENDIENTE', cargas: [EDREDON],
        });
        expect(nota.status).toBe(201);
        expect((await enLista(adminRetiro, nota.body.id)).edredon).toBe(false);
      });
    });

    it('terminar la última máquina NO la pasa a Por Entregar', async () => {
      const { estado } = await trasLavar('proc');
      expect(estado).toBe('EN_ESPERA');
    });

    it('confirmar "Procesado" sí, y de paso suelta sus máquinas', async () => {
      const { notaId, lav } = await trasLavar('proc2');
      const res = await request(app).patch(`/api/notas/${notaId}/estado`)
        .set(auth(admin.token)).send({ estado: 'LISTA' });
      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('LISTA');
      const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lav]);
      expect(rows[0].estado).toBe('disponible');
    });

    // El cierre del día está para soltar máquinas, no para dar por procesada la
    // ropa de nadie: una nota Por Encargo que se quedó lavando vuelve a En Espera.
    it('el cierre del día tampoco la da por procesada', async () => {
      const { notaId, lav } = await trasLavar('cierre');
      // Se la deja lavando otra vez, como una nota que nadie cerró en la noche.
      await pool.query("UPDATE notas SET estado = 'LAVANDO' WHERE id = $1", [notaId]);
      await pool.query("UPDATE maquinas SET estado = 'en_uso', en_uso_desde = NOW() WHERE id = $1", [lav]);
      await liberarMaquinasCierreDelDia();
      const res = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
      expect(res.body.estado).toBe('EN_ESPERA');
    });
  });

  // "Usado" solo cuenta lo seguro: la máquina gasta del tope cuando se asigna,
  // no por adelantado (las empleadas creían que ese dinero ya se había usado).
  it('la máquina del servicio no gasta del tope hasta asignarse', async () => {
    const clienteId = await seedCliente();
    const caro = await seedProducto({ nombre: 'Jabón caro', stock_actual: 100, precio_unitario: 10 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA',
                 productos: [{ producto_id: caro, cantidad: 1 }] }],
    });
    expect(res.status).toBe(201);
    const { body } = await request(app).get(`/api/notas/${res.body.id}`).set(auth(admin.token));
    expect(body.tope_nota.usado).toBe(10);
  });

  // El edredón va en la lavadora jumbo y sin secado: su costo es otro.
  it('el edredón cuenta su lavadora jumbo y no una secadora', async () => {
    const clienteId = await seedCliente();
    // Edredón: tope 180, lavadora jumbo de edredón 80. Quedan 100.
    const prod = await seedProducto({ nombre: 'Jabón', stock_actual: 100, precio_unitario: 90 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'jumbo', tipo_prenda: 'EDREDON',
                 productos: [{ producto_id: prod, cantidad: 1 }] }],
    });
    expect(res.status).toBe(201); // 80 + 90 = 170 ≤ 180
    expect(Number(res.body.precio_total)).toBe(180);
  });

  it('sin precio configurado para ese servicio → 400 que dice cuál falta', async () => {
    await seedAjustes({ tope_carga_grande: null });
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'grande', tipo_prenda: 'ROPA' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/precio del servicio Grande/i);
  });

  // Las máquinas son INDEPENDIENTES de lo que se vendió: la nota captura los
  // servicios y en Salidas se agregan las máquinas que de verdad se usan, tantas
  // como haga falta. Un servicio sin máquina no es una máquina esperando turno,
  // así que lo que dice si a la nota le falta trabajo son sus máquinas.
  it('la máquina agregada abre su propio renglón, sin tocar el precio', async () => {
    const clienteId = await seedCliente();
    const sec = await seedMaquina({ nombre: 'S-serv', tipo: 'secadora', tamano: 'mediana' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }, { tamano: 'chico', tipo_prenda: 'ROPA' }],
    });
    expect(nota.status).toBe(201);
    expect(Number(nota.body.precio_total)).toBe(240); // dos servicios Chica

    // Sin carga destino: la máquina entra como un renglón más, sin cobro.
    const res = await request(app).patch(`/api/notas/${nota.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [sec], cobrar: false });
    expect(res.status).toBe(200);
    expect(res.body.cargas).toHaveLength(3);
    // El renglón de la máquina no vende nada: sin precio de servicio y en $0.
    const extra = res.body.cargas.find(c => String(c.secadora_id) === String(sec));
    expect(extra.precio_tope ?? null).toBeNull();
    expect(Number(extra.precio_secadora)).toBe(0);
    // Y el total sigue siendo el de los servicios.
    expect(Number(res.body.precio_total)).toBe(240);
  });
});

describe('topes de precio por carga (solo Por Encargo)', () => {
  // Tope de $100 para el tamaño "grande"; lavado mediana tarifa 70.
  async function armar() {
    await seedAjustes({ precio_carga_mediana: 70, tope_carga_grande: 100 });
    const clienteId = await seedCliente();
    return { clienteId };
  }

  it('con tope, el precio de la carga es el tope (100), aunque máquinas cuesten 70', async () => {
    const { clienteId } = await armar();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(201);
    // Precio fijo por carga: la carga grande cuesta su tope (100), no las
    // máquinas (70). El costo interno 70 ≤ 100, así que se crea.
    expect(Number(res.body.precio_total)).toBe(100);
  });

  // Los de MARCA se venden por UNIDAD: el cliente se lleva el envase, así que se
  // cobran ENCIMA del precio del servicio y no gastan de su tope. Lo que sí
  // cuenta es lo que se SIRVE dentro: el granel por medida y la bolsa.
  it('un producto de marca se cobra sobre el tope y no lo rebasa', async () => {
    const { clienteId } = await armar();
    const marca = await seedProducto({
      nombre: 'Ensueño', tipo_liquido: 'marca', precio_unitario: 40, precio_botella: 120,
    });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana',
                 productos: [{ producto_id: marca, cantidad: 1 }] }],
    });
    // Aunque 70 (máquina) + 120 (producto) pasa de 100, la nota SE CREA: contra
    // el tope solo cuentan las máquinas y lo que se sirve dentro.
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(220); // tope 100 + 120 del producto
    // Y se vendió la unidad completa: 4 medidas (800 ml / 200 ml).
    const { rows } = await pool.query(
      `SELECT np.unidad, a.stock_reservado
         FROM nota_productos np JOIN productos a ON a.id = np.producto_id
        WHERE np.producto_id = $1`, [marca]);
    expect(rows[0].unidad).toBe('botella');
    expect(Number(rows[0].stock_reservado)).toBe(4);
  });

  it('un producto que rebasa el tope → 400 y no crea la nota', async () => {
    const { clienteId } = await armar();
    const productoId = await seedProducto({ precio_unitario: 110 }); // 110 > 100
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana',
                 productos: [{ producto_id: productoId, cantidad: 1 }] }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/se cobra en/i);
    // Rollback: ni la nota ni la reserva de stock quedaron.
    const { rows: notas } = await pool.query('SELECT COUNT(*)::int c FROM notas');
    expect(notas[0].c).toBe(0);
    const { rows: prod } = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [productoId]);
    expect(Number(prod[0].stock_reservado)).toBe(0);
  });

  // Regresión: el tope se congela en la carga. Si se leyera de Ajustes en cada
  // recálculo, subir precios re-tarifaría notas ya cobradas y descuadraría el corte.
  it('cambiar el tope en Ajustes NO altera el precio de una nota ya cobrada', async () => {
    await seedAjustes({ precio_carga_mediana: 70, tope_carga_grande: 150 });
    const clienteId = await seedCliente();
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', tipo_prenda: 'ROPA', cliente_id: clienteId,
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana', tamano: 'grande' }],
    });
    expect(creada.status).toBe(201);
    expect(Number(creada.body.precio_total)).toBe(150); // el tope ES el precio

    // El negocio sube el precio de la carga grande.
    await seedAjustes({ tope_carga_grande: 200 });

    // Una acción normal de Salidas sobre la nota vieja dispara el recálculo.
    const secadoraId = await seedMaquina({ nombre: 'S-tope', tipo: 'secadora' });
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [secadoraId], cobrar: false }).expect(200);

    const despues = await request(app).get(`/api/notas/${creada.body.id}`).set(auth(admin.token));
    expect(Number(despues.body.precio_total)).toBe(150); // conserva lo cobrado
    // Y una nota NUEVA sí toma el precio nuevo.
    const nueva = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', tipo_prenda: 'ROPA', cliente_id: clienteId,
      estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', tamano: 'grande' }],
    });
    expect(Number(nueva.body.precio_total)).toBe(200);
  });

  it('el tope no aplica a Autoservicio (solo tipo, sin tamaño)', async () => {
    await seedAjustes({ precio_carga_mediana: 70, tope_carga_grande: 50 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(201); // 70 > 50 pero autoservicio no tiene tope
    // Y todavía en $0: se tarifa al asignar la máquina en Salidas.
    expect(Number(res.body.precio_total)).toBe(0);
  });
});

describe('handlers de máquina — ciclo de vida', () => {
  async function autoservicioLavando() {
    const lavadoraId = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana' });
    const secadoraId = await seedMaquina({ nombre: 'Secadora 1', tipo: 'secadora', tamano: 'mediana' });
    // Crea con tipo (nace en $0), asigna la lavadora (ahí se tarifa), la arranca y
    // la cobra: antes de asignar el servidor no deja cobrarla.
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    const cargaId = crea.body.cargas[0].id;
    await request(app).patch(`/api/notas/${crea.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${crea.body.id}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });
    return { notaId: crea.body.id, lavadoraId, secadoraId };
  }

  it('terminar-lavado pasa la carga a la secadora, cobra el secado y libera la lavadora', async () => {
    const { notaId, lavadoraId, secadoraId } = await autoservicioLavando();

    const res = await request(app).patch(`/api/notas/${notaId}/terminar-lavado`)
      .set(auth(admin.token)).send({ lavadora_id: lavadoraId, secadora_id: secadoraId });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('SECANDO');
    expect(Number(res.body.precio_total)).toBe(115); // 70 lavado + 45 secado

    const { rows } = await pool.query('SELECT id, estado FROM maquinas ORDER BY id');
    expect(rows.find(m => m.id === lavadoraId).estado).toBe('disponible');
    expect(rows.find(m => m.id === secadoraId).estado).toBe('en_uso');
  });

  it('terminar-lavado-final (Autoservicio) finaliza la carga sin secado y cierra la nota', async () => {
    const { notaId, lavadoraId } = await autoservicioLavando();

    const res = await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lavadoraId });
    expect(res.status).toBe(200);
    // Era la única máquina en uso, y en autoservicio no hay nada por entregar.
    expect(res.body.estado).toBe('FINALIZADA');

    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lavadoraId]);
    expect(rows[0].estado).toBe('disponible');
  });

  it('terminar-secado cierra la nota de autoservicio y libera la secadora', async () => {
    const { notaId, lavadoraId, secadoraId } = await autoservicioLavando();
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado`)
      .set(auth(admin.token)).send({ lavadora_id: lavadoraId, secadora_id: secadoraId }).expect(200);
    /* El secado subió el total: se cobra la diferencia antes de cerrar. */
    await request(app).patch(`/api/notas/${notaId}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);

    const res = await request(app).patch(`/api/notas/${notaId}/terminar-secado`)
      .set(auth(admin.token)).send({ secadora_id: secadoraId });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('FINALIZADA');

    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [secadoraId]);
    expect(rows[0].estado).toBe('disponible');
  });

  it('no se puede finalizar una nota pendiente de pago; sí tras liquidarla', async () => {
    const clienteId = await seedCliente();
    const lavadoraId = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    const notaId = creada.body.id;
    // Asignar la lavadora y arrancarla → LAVANDO.
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lavadoraId }).expect(200);

    // → LISTA (Procesado). Exige una lavadora terminada: con el cronómetro
    // eso es finalizarla.
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lavadoraId }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'LISTA' }).expect(200);

    // Finalizar estando PENDIENTE: bloqueado.
    const bloqueada = await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'FINALIZADA' });
    expect(bloqueada.status).toBe(400);
    expect(bloqueada.body.message).toMatch(/pendiente de pago/i);

    // Liquidar y finalizar.
    await request(app).patch(`/api/notas/${notaId}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    const ok = await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'FINALIZADA' });
    expect(ok.status).toBe(200);
    expect(ok.body.estado).toBe('FINALIZADA');
  });

  it('respeta la máquina de estados (transición inválida → 400)', async () => {
    const { notaId } = await autoservicioLavando(); // estado LAVANDO
    const res = await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'FINALIZADA' }); // LAVANDO ↛ FINALIZADA
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no puede pasar a/i);
  });
});

describe('handlers de máquina — asignar / cambiar / quitar', () => {
  // Nota Por Encargo En Espera: se crea con TIPO y luego se asigna la lavadora
  // física en Salidas, que queda disponible (sin iniciar) — el estado que
  // exigen cambiar y quitar máquina.
  async function porEncargoEnEspera() {
    const clienteId = await seedCliente();
    const lavadoraId = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    await request(app).patch(`/api/notas/${res.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: res.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId });
    return { notaId: res.body.id, lavadoraId };
  }

  // Autoservicio también agrega máquinas: cada una se tarifa al asignarla y es
  // un renglón más de la nota.
  it('asignar-maquina agrega una máquina más a una nota de Autoservicio', async () => {
    await seedAjustes({ precio_carga_mediana: 70 });
    const lavadoraId = await seedMaquina({ nombre: 'L-auto', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(nota.status).toBe(201);
    // La máquina que la nota traía elegida va por su ruta y ahí se tarifa.
    const asignada = await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token))
      .send({ carga_id: nota.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId })
      .expect(200);
    expect(Number(asignada.body.precio_total)).toBe(70);

    // Y la de más entra como carga nueva, con su tarifa.
    const otra = await seedMaquina({ nombre: 'S-auto', tipo: 'secadora', tamano: 'mediana' });
    const res = await request(app).patch(`/api/notas/${nota.body.id}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_id: otra, cobrar: true });

    expect(res.status).toBe(200);
    expect(res.body.cargas).toHaveLength(2);
    expect(Number(res.body.precio_total)).toBe(115); // 70 lavado + 45 secado
  });

  it('asignar-maquina agrega una carga nueva y suma su tarifa', async () => {
    const { notaId } = await porEncargoEnEspera();
    const otra = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    const res = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_id: otra, cobrar: true });
    expect(res.status).toBe(200);
    expect(res.body.cargas).toHaveLength(2);
    // El servicio Chica (120) más la máquina agregada con cobrar:true (70). La
    // carga original no cobra su máquina: en Por Encargo se cobra el servicio.
    expect(Number(res.body.precio_total)).toBe(190);
    // La máquina agregada queda asignada pero sin iniciar (disponible).
    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [otra]);
    expect(rows[0].estado).toBe('disponible');
  });

  // Una carga que ya lavó puede volver a lavar (o secar de más) en la misma
  // carga: el hueco lo ocupa la máquina PUESTA, no la que ya se usó. Y esa
  // repetición va sin cobro, así que no puede reescribir lo ya cobrado.
  it('una carga acepta otra lavadora cuando la suya ya se liberó, sin mover el total', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    const nota = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    const cargaId = nota.body.cargas[0].id;
    const totalAntes = Number(nota.body.precio_total);
    expect(totalAntes).toBeGreaterThan(0);

    // Con la lavadora puesta, no cabe otra del mismo tipo a la vez.
    const otra = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    const ocupada = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(adminMain.token)).send({ maquina_id: otra, cobrar: false, carga_id: cargaId });
    expect(ocupada.status).toBe(400);
    expect(ocupada.body.message).toMatch(/ya tiene una lavadora/i);

    // Se libera la lavadora (como al terminar su ciclo): queda el registro
    // histórico en lavadora_usada_id y el hueco vuelve a estar libre.
    await pool.query('UPDATE nota_cargas SET lavadora_id = NULL WHERE id = $1', [cargaId]);
    await pool.query("UPDATE maquinas SET estado = 'disponible' WHERE id = $1", [lavadoraId]);

    const res = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(adminMain.token)).send({ maquina_id: otra, cobrar: false, carga_id: cargaId });
    expect(res.status).toBe(200);
    // Ni carga nueva ni cambio de total: la segunda lavada va en la misma carga
    // y el lavado que sí se cobró sigue cobrado.
    expect(res.body.cargas).toHaveLength(1);
    expect(Number(res.body.precio_total)).toBe(totalAntes);
  });

  // El historial guarda una fila por pasada: relavar en la misma lavadora la
  // lista dos veces (lavadora_usada_id solo sabe de la última).
  it('una carga que repite lavadora la lista dos veces en su historial', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    const nota = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    const carga = nota.body.cargas[0];
    expect(carga.maquinas_usadas).toHaveLength(1);
    expect(carga.maquinas_usadas[0]).toMatchObject({ slot: 'lavadora', nombre: 'Lavadora 1', actual: true });

    // Termina el lavado (la lavadora se suelta) y se vuelve a poner la MISMA.
    await pool.query('UPDATE nota_cargas SET lavadora_id = NULL WHERE id = $1', [carga.id]);
    await pool.query("UPDATE maquinas SET estado = 'disponible' WHERE id = $1", [lavadoraId]);
    const res = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(adminMain.token)).send({ maquina_id: lavadoraId, cobrar: false, carga_id: carga.id });
    expect(res.status).toBe(200);

    const despues = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    const usadas = despues.body.cargas[0].maquinas_usadas;
    expect(usadas).toHaveLength(2);
    expect(usadas.map(u => u.nombre)).toEqual(['Lavadora 1', 'Lavadora 1']);
    // Solo la última es la que el hueco tiene puesta ahora.
    expect(usadas.map(u => u.actual)).toEqual([false, true]);
  });

  // La vuelta extra va sin cobro sobre un lavado ya cobrado: un solo ciclo.
  it('la máquina agregada desde Salidas queda marcada de un solo ciclo', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    const nota = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    const cargaId = nota.body.cargas[0].id;

    // El lavado que la nota compró no está marcado: corre lo que dé su marca.
    const { rows: primera } = await pool.query(
      'SELECT ciclo_unico FROM nota_carga_maquinas WHERE carga_id = $1 AND slot = $2', [cargaId, 'lavadora']
    );
    expect(primera[0].ciclo_unico).toBe(false);

    // Se libera y se agrega otra vuelta desde Salidas.
    await pool.query('UPDATE nota_cargas SET lavadora_id = NULL WHERE id = $1', [cargaId]);
    await pool.query("UPDATE maquinas SET estado = 'disponible' WHERE id = $1", [lavadoraId]);
    await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(adminMain.token)).send({ maquina_id: lavadoraId, cobrar: false, carga_id: cargaId })
      .expect(200);

    const { rows: pasadas } = await pool.query(
      `SELECT ciclo_unico FROM nota_carga_maquinas
        WHERE carga_id = $1 AND slot = $2 ORDER BY asignada_at, id`, [cargaId, 'lavadora']
    );
    expect(pasadas.map(x => x.ciclo_unico)).toEqual([false, true]);
  });

  // El ciclo único es de la vuelta REPETIDA —relavar, secar de más sobre ropa
  // que ya dio su vuelta—, no de ir sin cobro. En Por Encargo TODAS las
  // máquinas se ponen desde Salidas y sin cobro, porque lo que se cobra es el
  // servicio: capar por ahí dejaba el lavado normal del cliente en un ciclo
  // aunque su modelo pidiera dos.
  it('una máquina nueva SIN cobro tampoco queda capada a un ciclo', async () => {
    const { notaId } = await porEncargoEnEspera();
    // Con lugar en el tope: aquí solo importa el ciclo.
    await pool.query('UPDATE nota_cargas SET precio_tope = 1000 WHERE nota_id = $1 AND precio_tope IS NOT NULL', [notaId]);
    const otra = await seedMaquina({ nombre: 'Lavadora sin cobro', tipo: 'lavadora_mediana' });
    const res = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_ids: [otra], cobrar: false });
    expect(res.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT ncm.ciclo_unico
         FROM nota_carga_maquinas ncm JOIN nota_cargas nc ON nc.id = ncm.carga_id
        WHERE nc.nota_id = $1 AND ncm.maquina_id = $2`, [notaId, otra]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].ciclo_unico).toBe(false);
  });

  it('una carga nueva COBRADA no queda capada a un ciclo', async () => {
    const { notaId } = await porEncargoEnEspera();
    const otra = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    const res = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_id: otra, cobrar: true });
    expect(res.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT ncm.ciclo_unico, nc.precio_lavadora
         FROM nota_carga_maquinas ncm JOIN nota_cargas nc ON nc.id = ncm.carga_id
        WHERE nc.nota_id = $1 AND nc.es_adicional ORDER BY ncm.id`, [notaId]
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].precio_lavadora)).toBeGreaterThan(0);
    expect(rows[0].ciclo_unico).toBe(false);
  });

  it('cambiar de máquina corrige la pasada en curso, no agrega otra', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    const otra = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    const res = await request(app).patch(`/api/notas/${notaId}/cambiar-maquina`)
      .set(auth(admin.token)).send({ maquina_actual_id: lavadoraId, maquina_nueva_id: otra });
    expect(res.status).toBe(200);

    const nota = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    const usadas = nota.body.cargas[0].maquinas_usadas;
    expect(usadas).toHaveLength(1);
    expect(usadas[0]).toMatchObject({ nombre: 'Lavadora 2', actual: true });
  });

  it('el historial conserva el nombre de una máquina borrada', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    await pool.query('UPDATE nota_cargas SET lavadora_id = NULL WHERE nota_id = $1', [notaId]);
    await pool.query('DELETE FROM maquinas WHERE id = $1', [lavadoraId]);

    const nota = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    const usadas = nota.body.cargas[0].maquinas_usadas;
    expect(usadas).toHaveLength(1);
    expect(usadas[0]).toMatchObject({ nombre: 'Lavadora 1', maquina_id: null, actual: false });
  });

  it('asignar-maquina exige el flag cobrar', async () => {
    const { notaId } = await porEncargoEnEspera();
    const otra = await seedMaquina({ nombre: 'Lavadora 2' });
    const res = await request(app).patch(`/api/notas/${notaId}/asignar-maquina`)
      .set(auth(admin.token)).send({ maquina_id: otra });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/se cobra/i);
  });

  it('cambiar-maquina reemplaza una lavadora sin iniciar por otra disponible', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    const nueva = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    const res = await request(app).patch(`/api/notas/${notaId}/cambiar-maquina`)
      .set(auth(admin.token)).send({ maquina_actual_id: lavadoraId, maquina_nueva_id: nueva });
    expect(res.status).toBe(200);
    expect(res.body.cargas[0].lavadora_id).toBe(nueva);
    // La anterior vuelve a estar libre, la nueva sigue asignada sin iniciar.
    const { rows } = await pool.query('SELECT id, estado FROM maquinas ORDER BY id');
    expect(rows.find(m => m.id === lavadoraId).estado).toBe('disponible');
    expect(rows.find(m => m.id === nueva).estado).toBe('disponible');
  });

  it('cambiar-maquina rechaza cambiar a una máquina de otro tipo', async () => {
    const { notaId, lavadoraId } = await porEncargoEnEspera();
    const secadora = await seedMaquina({ nombre: 'Secadora 1', tipo: 'secadora', tamano: 'mediana' });
    const res = await request(app).patch(`/api/notas/${notaId}/cambiar-maquina`)
      .set(auth(admin.token)).send({ maquina_actual_id: lavadoraId, maquina_nueva_id: secadora });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/mismo tipo/i);
  });
});

describe('permisos por rol', () => {
  it('un empleado ni un admin pueden eliminar una nota (403); el Admin Main sí (204)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    const notaId = creada.body.id;

    await request(app).delete(`/api/notas/${notaId}`).set(auth(empleado.token)).expect(403);
    await request(app).delete(`/api/notas/${notaId}`).set(auth(admin.token)).expect(403);
    await request(app).delete(`/api/notas/${notaId}`).set(auth(adminMain.token)).expect(204);
  });
});

describe('cargas múltiples', () => {
  it('crea una nota con dos cargas por tipo y luego toma ambas lavadoras', async () => {
    const lav1 = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana' });
    const lav2 = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [
        { lavadora_tipo: 'mediana' },
        { lavadora_tipo: 'mediana' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.cargas).toHaveLength(2);
    expect(res.body.estado).toBe('EN_ESPERA'); // nace sin máquina
    // Las dos cargas nacen en $0: se tarifan al asignarles su máquina.
    expect(Number(res.body.precio_total)).toBe(0);

    // Se asignan las dos lavadoras físicas (Salidas) y se arrancan.
    await request(app).patch(`/api/notas/${res.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: res.body.cargas[0].id, slot: 'lavadora', maquina_id: lav1 });
    await request(app).patch(`/api/notas/${res.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: res.body.cargas[1].id, slot: 'lavadora', maquina_id: lav2 });
    await request(app).patch(`/api/notas/${res.body.id}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lav1 });
    await request(app).patch(`/api/notas/${res.body.id}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lav2 });
    const { rows } = await pool.query('SELECT estado FROM maquinas WHERE id = ANY($1)', [[lav1, lav2]]);
    expect(rows.every(m => m.estado === 'en_uso')).toBe(true);
  });

  it('activar-pendientes con maquina_id arranca solo esa máquina', async () => {
    const clienteId = await seedCliente();
    const lav1 = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const lav2 = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [
        { tamano: 'chico', lavadora_tipo: 'mediana' },
        { tamano: 'chico', lavadora_tipo: 'mediana' },
      ],
    });
    expect(creada.body.estado).toBe('EN_ESPERA');
    // Asignar las dos lavadoras físicas en Salidas (quedan En Espera).
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lav1 });
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: creada.body.cargas[1].id, slot: 'lavadora', maquina_id: lav2 });

    const res = await request(app).patch(`/api/notas/${creada.body.id}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lav1 });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('LAVANDO');
    const { rows } = await pool.query('SELECT id, estado FROM maquinas ORDER BY id');
    expect(rows.find(m => m.id === lav1).estado).toBe('en_uso');
    expect(rows.find(m => m.id === lav2).estado).toBe('disponible');
  });
});

describe('edredón (lavadora jumbo)', () => {
  it('tarifa el lavado de edredón con la tarifa de la lavadora jumbo', async () => {
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
      estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'jumbo' }],
    });
    expect(res.status).toBe(201);
    // El edredón tiene tarifa de lavadora jumbo (precio_edredon_jumbo, 80), pero se
    // cobra el precio del servicio Edredón (180): el tope manda.
    expect(Number(res.body.precio_total)).toBe(180);
    expect(Number(res.body.cargas[0].precio_lavadora)).toBe(80);
  });

  it('acepta edredón con tipo de lavado mediano (ya no exige jumbo)', async () => {
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
      estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(201);
  });

  it('cobra el edredón con el precio de su tamaño (mig. 130)', async () => {
    await pool.query(
      `INSERT INTO tamanos_edredon (nombre, precio, orden) VALUES ('King', 250, 1)
       ON CONFLICT (nombre) DO UPDATE SET precio = EXCLUDED.precio`
    );
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'jumbo', tipo_prenda: 'EDREDON', tamano_edredon: 'King' }],
    });
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(250);
    expect(res.body.cargas[0].tamano_edredon).toBe('King');
  });

  it('un tamaño de edredón sin precio no se puede vender', async () => {
    await pool.query(
      `INSERT INTO tamanos_edredon (nombre, precio, orden) VALUES ('Cubre Colchón', NULL, 1)
       ON CONFLICT (nombre) DO UPDATE SET precio = NULL`
    );
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'jumbo', tipo_prenda: 'EDREDON', tamano_edredon: 'Cubre Colchón' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Edredón Cubre Colchón/);
  });

  it('aplica el tope de edredón (producto 170 > 160)', async () => {
    await seedAjustes({ precio_carga_jumbo: 80, tope_carga_edredon: 160 });
    const clienteId = await seedCliente();
    const productoId = await seedProducto({ precio_unitario: 170 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'EDREDON',
      estado_pago: 'PENDIENTE',
      // La prenda va en la carga (como la manda el frontend): así validarTopesCargas
      // la reconoce como edredón y aplica el tope dedicado.
      cargas: [{ lavadora_tipo: 'jumbo', tipo_prenda: 'EDREDON',
                 productos: [{ producto_id: productoId, cantidad: 1 }] }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/se cobra en/i);
  });
});

describe('productos por medida', () => {
  // En Por Encargo el granel es MATERIAL del servicio: se sirve por medida, el
  // precio del servicio lo paga y no se cobra aparte. Lo que impide regalarlo
  // sin medida es el tope, no el cobro. Aquí la carga no tiene tamaño —nota
  // vieja, sin servicio vendido—, así que no hay tope y se cobra la máquina.
  it('en Por Encargo el granel de la nota no se cobra aparte, pero sí reserva stock', async () => {
    const clienteId = await seedCliente();
    const medida = await seedProducto({ nombre: 'Suavizante', precio_unitario: 15, es_por_medida: true });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'mediana' }],
      productos: [{ producto_id: medida, cantidad: 2 }],
    });
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(70); // solo el lavado
    const { rows } = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [medida]);
    expect(Number(rows[0].stock_reservado)).toBe(2);
  });

  // El de MARCA sí se cobra: se vende por unidad y el cliente se lo lleva.
  it('en Por Encargo el producto de marca de la nota sí se cobra', async () => {
    const clienteId = await seedCliente();
    const marca = await seedProducto({
      nombre: 'Ensueño', tipo_liquido: 'marca', precio_unitario: 40, precio_botella: 40,
    });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
      productos: [{ producto_id: marca, cantidad: 1 }],
    });
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(160); // servicio Chica 120 + 40
  });

  it('en Autoservicio el producto se vende por botella (precio_botella)', async () => {
    const prod = await seedProducto({ nombre: 'Suavizante', precio_botella: 15 });
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
      productos: [{ producto_id: prod, cantidad: 2 }],
    });
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(30); // lavado en $0 (sin máquina) + 2 botellas × 15
    // Se reservan 2 botellas = 8 medidas.
    const { rows } = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(rows[0].stock_reservado)).toBe(8);
  });

  it('al finalizar se consume el stock del producto (en medidas) y se registra la venta', async () => {
    const clienteId = await seedCliente();
    const lavadoraId = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const prod = await seedProducto({ nombre: 'Suavizante', precio_unitario: 15, stock_actual: 40 }); // 40 medidas
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', productos: [{ producto_id: prod, cantidad: 3 }] }],
    });
    const notaId = creada.body.id;
    // Por Encargo → medida: 3 medidas reservadas, stock intacto.
    let r = await pool.query('SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(r.rows[0].stock_actual)).toBe(40);
    expect(Number(r.rows[0].stock_reservado)).toBe(3);

    // Asignar + arrancar → LAVANDO → LISTA → pagar → FINALIZAR.
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`)
      .set(auth(admin.token)).send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lavadoraId }).expect(200);
    // "Procesado" exige una lavadora terminada: con el cronómetro, finalizarla.
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lavadoraId }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado`).set(auth(admin.token)).send({ estado: 'LISTA' }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado`).set(auth(admin.token)).send({ estado: 'FINALIZADA' }).expect(200);

    // El stock se consumió (40 - 3 = 37) y se soltó la reserva.
    r = await pool.query('SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(r.rows[0].stock_actual)).toBe(37);
    expect(Number(r.rows[0].stock_reservado)).toBe(0);

    // Quedó registrada la venta en el historial.
    const movs = await request(app).get(`/api/productos/${prod}/movimientos`).set(auth(admin.token));
    expect(movs.body.some(m => m.tipo === 'venta' && Number(m.cantidad_medidas) === 3 && m.nota_id === notaId)).toBe(true);
  });
});

describe('cancelar nota', () => {
  it('cancelar devuelve el stock reservado y libera las máquinas', async () => {
    const clienteId = await seedCliente();
    const productoId = await seedProducto({ precio_unitario: 30, stock_actual: 10 });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'mediana' }],
      productos: [{ producto_id: productoId, cantidad: 3 }],
    });
    let prod = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [productoId]);
    expect(Number(prod.rows[0].stock_reservado)).toBe(3); // se reservó al crear

    const res = await request(app).patch(`/api/notas/${creada.body.id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('CANCELADA');

    prod = await pool.query('SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [productoId]);
    expect(Number(prod.rows[0].stock_reservado)).toBe(0);  // reserva devuelta
    expect(Number(prod.rows[0].stock_actual)).toBe(10);    // intacto: nunca se consumió
  });
});

describe('aislamiento por sucursal', () => {
  it('una máquina de otra sucursal no es asignable (400)', async () => {
    await seedSucursal('norte', 'Norte');
    const ajena = await seedMaquina({ nombre: 'Ajena', sucursal: 'norte' });

    const creada = await request(app).post('/api/notas').set(auth(admin.token, 'centro')).send({
      tipo_servicio: 'AUTOSERVICIO',
      tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(creada.status).toBe(201);

    // La máquina física se asigna en Salidas: una de otra sucursal no existe
    // desde esta sucursal, así que se rechaza (404, no asignable).
    const res = await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token, 'centro'))
      .send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: ajena });
    expect(res.status).toBe(404);
  });

  it('una nota de otra sucursal no se ve, no se cobra, no se edita ni se borra (404)', async () => {
    await seedSucursal('norte', 'Norte');
    const ajena = await request(app).post('/api/notas').set(auth(admin.token, 'norte')).send({
      tipo_servicio: 'AUTOSERVICIO',
      tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(ajena.status).toBe(201);
    const id = ajena.body.id;
    /* Desde su sucursal sí existe: el 404 de abajo es por la sucursal, no por otra cosa. */
    expect((await request(app).get(`/api/notas/${id}`).set(auth(admin.token, 'norte'))).status).toBe(200);

    /* Parados en 'centro', la nota de 'norte' no existe para ninguna operación por id. */
    const desdeCentro = (rq, token = admin.token) => rq.set(auth(token, 'centro'));
    expect((await desdeCentro(request(app).get(`/api/notas/${id}`))).status).toBe(404);
    expect((await desdeCentro(request(app).patch(`/api/notas/${id}/estado-pago`))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' })).status).toBe(404);
    expect((await desdeCentro(request(app).patch(`/api/notas/${id}/estado`))
      .send({ estado: 'CANCELADA' })).status).toBe(404);
    expect((await desdeCentro(request(app).patch(`/api/notas/${id}/telefono`))
      .send({ telefono: '3300000000' })).status).toBe(404);
    expect((await desdeCentro(request(app).delete(`/api/notas/${id}`), adminMain.token)).status).toBe(404);

    /* Y en su sucursal sigue intacta. */
    const { rows } = await pool.query('SELECT estado, estado_pago FROM notas WHERE id = $1', [id]);
    expect(rows[0].estado).not.toBe('CANCELADA');
    expect(rows[0].estado_pago).toBe('PENDIENTE');
  });
});

describe('bolsas en Por Encargo', () => {
  it('la bolsa (por pieza) se reserva y cuenta dentro del tope de la carga', async () => {
    await seedAjustes({ precio_carga_mediana: 70, tope_carga_chico: 100 });
    const clienteId = await seedCliente();
    // Bolsa chica: se crea y se le carga existencia con una entrada por rollo.
    const bolsa = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa', tamano_bolsa: 'chica', bolsas_por_rollo: 100, precio_unitario: 5,
    });
    await request(app).post(`/api/productos/${bolsa.body.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'piezas', unidad: 'rollo', cantidad: 1 }).expect(200); // 100 piezas

    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana', productos: [{ producto_id: bolsa.body.id, cantidad: 1 }] }],
    });
    expect(res.status).toBe(201);
    // Costo real 70 lavado + 5 bolsa = 75 ≤ tope 100 → se cobra el tope (100),
    // la bolsa cuenta DENTRO del tope (no suma encima).
    expect(Number(res.body.precio_total)).toBe(100);

    // Se reservó 1 pieza y la línea va por pieza a su precio.
    const { rows } = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [bolsa.body.id]);
    expect(Number(rows[0].stock_reservado)).toBe(1);
    const linea = res.body.cargas[0].productos.find(p => p.producto_id === bolsa.body.id);
    expect(linea.unidad).toBe('pieza');
    expect(Number(linea.precio_unitario)).toBe(5);
  });
});

describe('escenario real de creación (repro del error)', () => {
  it('Por Encargo con jabón (medida) y bolsa dentro del tope', async () => {
    await seedAjustes({ precio_carga_mediana: 50, precio_carga_secadora: 45, tope_carga_chico: 150 });
    const clienteId = await seedCliente();
    const jabon = await seedProducto({ nombre: 'Jabón', precio_unitario: 5, stock_actual: 100 });
    const bolsa = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa', tamano_bolsa: 'chica', bolsas_por_rollo: 100, precio_unitario: 5,
    });
    await request(app).post(`/api/productos/${bolsa.body.id}/movimiento`).set(auth(admin.token))
      .send({ tipo: 'entrada', destino: 'piezas', unidad: 'rollo', cantidad: 1 }).expect(200);

    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{
        tamano: 'chico', lavadora_tipo: 'mediana', secadora_tipo: 'mediana',
        productos: [{ producto_id: jabon, cantidad: 1 }, { producto_id: bolsa.body.id, cantidad: 1 }],
      }],
    });
    expect(res.status).toBe(201);
    // real = 50 + 45 + 5(jabón) + 5(bolsa) = 105 ≤ 150 → tope 150
    expect(Number(res.body.precio_total)).toBe(150);
  });
});

describe('producto de carga sin existencia → 400 claro (no 500)', () => {
  it('crear Por Encargo con una bolsa sin stock devuelve 400 con mensaje', async () => {
    await seedAjustes({ precio_carga_mediana: 50 });
    const clienteId = await seedCliente();
    const bolsa = await request(app).post('/api/productos').set(auth(admin.token)).send({
      clase: 'bolsa', nombre: 'Bolsa', tamano_bolsa: 'chica', bolsas_por_rollo: 100, precio_unitario: 5,
    }); // stock 0
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana', productos: [{ producto_id: bolsa.body.id, cantidad: 1 }] }],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/suficiente existencia/i);
    expect(res.body.message).toMatch(/Bolsa chica/i);
  });
});

describe('motivo de cancelación', () => {
  it('guarda el motivo al cancelar la nota', async () => {
    const clienteId = await seedCliente();
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', lavadora_tipo: 'mediana' }],
    });
    const res = await request(app).patch(`/api/notas/${creada.body.id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA', motivo: 'El cliente ya no lo quiere' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('CANCELADA');
    expect(res.body.motivo_cancelacion).toBe('El cliente ya no lo quiere');
  });
});

// Regresión: una nota con varias cargas pasaba a "Por entregar" —y dejaba
// liquidar— en cuanto terminaba la PRIMERA, porque se miraba solo si quedaban
// máquinas en uso y una carga sin arrancar no tiene ninguna.
describe('nota con varias cargas: no está lista hasta terminarlas todas', () => {
  async function notaDeDosCargas() {
    const lav1 = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana' });
    const lav2 = await seedMaquina({ nombre: 'Lavadora 2', tipo: 'lavadora_mediana' });
    // Nace PENDIENTE: el autoservicio se tarifa al asignar la máquina.
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }, { lavadora_tipo: 'mediana' }],
    });
    return { notaId: crea.body.id, cargas: crea.body.cargas, lav1, lav2 };
  }

  const cobrar = (notaId) =>
    request(app).patch(`/api/notas/${notaId}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);

  const asignarYArrancar = async (notaId, cargaId, maquinaId) => {
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: maquinaId }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: maquinaId }).expect(200);
  };

  it('terminar la primera carga NO deja la nota lista si la otra no ha arrancado', async () => {
    const { notaId, cargas, lav1 } = await notaDeDosCargas();
    await asignarYArrancar(notaId, cargas[0].id, lav1);

    const res = await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav1 });
    expect(res.status).toBe(200);
    expect(res.body.estado).not.toBe('LISTA');
  });

  it('al terminar TODAS las cargas la nota se cierra', async () => {
    const { notaId, cargas, lav1, lav2 } = await notaDeDosCargas();

    await asignarYArrancar(notaId, cargas[0].id, lav1);
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav1 }).expect(200);

    await asignarYArrancar(notaId, cargas[1].id, lav2);
    // Ya con las dos máquinas asignadas la nota tiene precio y se puede cobrar.
    await cobrar(notaId);
    const res = await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav2 });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('FINALIZADA'); // autoservicio pagado
  });

  it('una carga apenas asignada (sin arrancar) también retiene la nota', async () => {
    const { notaId, cargas, lav1, lav2 } = await notaDeDosCargas();
    await asignarYArrancar(notaId, cargas[0].id, lav1);
    // La segunda queda asignada pero nadie le dio "Iniciar".
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargas[1].id, slot: 'lavadora', maquina_id: lav2 }).expect(200);

    const res = await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav1 });
    expect(res.body.estado).not.toBe('LISTA');
  });
});

// En autoservicio el cliente está en el local y se lleva su ropa él mismo: no
// hay nada "por entregar", así que la nota se cierra sola al terminar sus
// cargas. Por Encargo y Edredón sí esperan en Por Entregar a que la recojan.
describe('cierre automático de la nota al terminar sus cargas', () => {
  const arrancar = async (notaId, cargaId, maquinaId) => {
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: cargaId, slot: 'lavadora', maquina_id: maquinaId }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: maquinaId }).expect(200);
  };

  // El cobro va después de asignar la máquina (antes vale $0 y no se deja
  // cobrar): `estado_pago: 'PAGADO'` se traduce en cobrar al final.
  const terminarUnicaCarga = async ({ estado_pago, forma_pago, ...body } = {}) => {
    const lav = await seedMaquina({ nombre: `Lavadora ${Date.now()}`, tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token))
      .send({ tipo_prenda: 'ROPA', cargas: [{ lavadora_tipo: 'mediana' }], ...body,
              estado_pago: 'PENDIENTE' });
    expect(crea.status).toBe(201);
    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);
    if (estado_pago === 'PAGADO') {
      await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`).set(auth(admin.token))
        .send({ estado_pago: 'PAGADO', forma_pago: forma_pago ?? 'EFECTIVO' }).expect(200);
    }
    return request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav });
  };

  it('autoservicio pagado: queda FINALIZADA, sin pasar por Por Entregar', async () => {
    const res = await terminarUnicaCarga({
      tipo_servicio: 'AUTOSERVICIO', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
    });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('FINALIZADA');
  });

  // Un autoservicio que debe no se cierra al terminar su carga: FINALIZADA es
  // terminal y el cobro quedaría sin registrar. Espera en Por Entregar.
  it('autoservicio al que le revirtieron el pago: se queda en Por Entregar', async () => {
    const lav = await seedMaquina({ nombre: 'Lavadora rev', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA',
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(crea.status).toBe(201);
    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);
    await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PENDIENTE', motivo: 'se cobró de más' }).expect(200);

    const res = await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('LISTA');
  });

  // Autoservicio se crea pendiente, la carga corre igual y se cobra después
  // desde el detalle; al liquidarla se cierra sola y el producto sale del
  // inventario.
  it('autoservicio sin pagar: arranca igual, espera el cobro y al liquidarlo se cierra solo', async () => {
    const prod = await seedProducto({
      nombre: 'Detergente a deber', precio_botella: 30, stock_actual: 100,
      tipo_liquido: 'marca', botella_ml: 800, medida_ml: 200,
    });
    const lav = await seedMaquina({ nombre: 'Lavadora sin pago', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', productos: [{ producto_id: prod, cantidad: 1 }] }],
    });
    expect(crea.status).toBe(201);
    expect(crea.body.estado_pago).toBe('PENDIENTE');

    // Arranca sin haber cobrado.
    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);

    // Terminada la carga espera el cobro en Por Entregar, con su producto
    // todavía apartado (no vendido).
    const fin = await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav });
    expect(fin.status).toBe(200);
    expect(fin.body.estado).toBe('LISTA');
    const enEspera = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(enEspera.rows[0].stock_actual)).toBe(100);
    expect(Number(enEspera.rows[0].stock_reservado)).toBeGreaterThan(0);
    const apartado = Number(enEspera.rows[0].stock_reservado);

    // Se liquida desde el detalle: la nota se cierra sola y el producto sale.
    const pago = await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });
    expect(pago.status).toBe(200);
    expect(pago.body.estado_pago).toBe('PAGADO');
    expect(pago.body.estado).toBe('FINALIZADA');

    const despues = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(despues.rows[0].stock_actual)).toBe(100 - apartado);
    expect(Number(despues.rows[0].stock_reservado)).toBe(0);
  });

  // El cobro se puede deshacer y rehacer: lo que no puede es descontar dos veces
  // el mismo producto. La nota ya cerrada no vuelve a pasar por el cierre.
  it('re-cobrar una nota ya cerrada no descuenta el inventario otra vez', async () => {
    const prod = await seedProducto({
      nombre: 'Detergente recobro', precio_botella: 30, stock_actual: 100,
      tipo_liquido: 'marca', botella_ml: 800, medida_ml: 200,
    });
    const lav = await seedMaquina({ nombre: 'Lavadora recobro', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', productos: [{ producto_id: prod, cantidad: 1 }] }],
    });
    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);
    await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav }).expect(200);

    const pagar = () => request(app).patch(`/api/notas/${crea.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });

    const primera = await pagar();
    expect(primera.body.estado).toBe('FINALIZADA');
    const { rows: tras } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    const consumido = Number(tras[0].stock_actual);
    expect(consumido).toBeLessThan(100);
    expect(Number(tras[0].stock_reservado)).toBe(0);

    // Se abre la nota entregada, se revierte el cobro y se vuelve a cobrar.
    await request(app).patch(`/api/notas/${crea.body.id}/reabrir`).set(auth(admin.token)).expect(200);
    await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PENDIENTE', motivo: 'se cobró de más' }).expect(200);
    const segunda = await pagar();
    expect(segunda.status).toBe(200);
    expect(segunda.body.estado).toBe('FINALIZADA');

    const { rows: fin } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(fin[0].stock_actual)).toBe(consumido);   // ni una medida más
    expect(Number(fin[0].stock_reservado)).toBe(0);
  });

  // Borrar la nota es deshacerla entera: el producto que salió al cerrarse vuelve.
  it('borrar una nota ya finalizada devuelve su producto al estante', async () => {
    const prod = await seedProducto({
      nombre: 'Detergente borrado', precio_botella: 30, stock_actual: 100,
      tipo_liquido: 'marca', botella_ml: 800, medida_ml: 200,
    });
    const lav = await seedMaquina({ nombre: 'Lavadora borrado', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', productos: [{ producto_id: prod, cantidad: 1 }] }],
    });
    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);
    await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav }).expect(200);
    const pago = await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });
    expect(pago.body.estado).toBe('FINALIZADA');
    const { rows: vendido } = await pool.query(
      'SELECT stock_actual FROM productos WHERE id = $1', [prod]);
    expect(Number(vendido[0].stock_actual)).toBeLessThan(100);

    await request(app).delete(`/api/notas/${crea.body.id}`).set(auth(adminMain.token)).expect(204);

    const { rows: fin } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(fin[0].stock_actual)).toBe(100);     // como si la nota nunca hubiera existido
    expect(Number(fin[0].stock_reservado)).toBe(0);
  });

  // Mientras le falte una carga, cobrarla NO la cierra: la ropa sigue adentro.
  it('cobrar un autoservicio que todavía tiene cargas pendientes no lo cierra', async () => {
    const lav = await seedMaquina({ nombre: 'Lavadora cobro', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(crea.status).toBe(201);
    // Con la máquina asignada (ahí se tarifa) ya se puede cobrar, aunque no se haya iniciado.
    await request(app).patch(`/api/notas/${crea.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: crea.body.cargas[0].id, slot: 'lavadora', maquina_id: lav }).expect(200);
    const pago = await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });
    expect(pago.status).toBe(200);
    expect(pago.body.estado).toBe('EN_ESPERA');
  });

  it('un autoservicio sin máquina asignada todavía no se puede cobrar', async () => {
    // La carga vale $0 hasta que se asigna la máquina en Salidas: cobrarla ahí
    // registraría un cobro de cero y al asignarla la nota se despagaría sola.
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    const pago = await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' });
    expect(pago.status).toBe(409);
    expect(pago.body.message).toMatch(/asigna la máquina/i);
  });

  // El cierre a mano (cambiarEstadoNota) descuenta el producto del inventario al
  // finalizar. Al cerrarse sola la nota no pasa por ahí, así que el descuento
  // tiene que hacerlo el cierre automático: si no, el producto se queda
  // reservado para siempre y el inventario descuadrado.
  it('al cerrarse sola descuenta el producto del inventario, como el cierre a mano', async () => {
    const prod = await seedProducto({
      nombre: 'Detergente cierre', precio_botella: 30, stock_actual: 100,
      tipo_liquido: 'marca', botella_ml: 800, medida_ml: 200,
    });
    const lav = await seedMaquina({ nombre: 'Lavadora stock', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', productos: [{ producto_id: prod, cantidad: 1 }] }],
    });
    expect(crea.status).toBe(201);

    // Recién creada: el producto está apartado, todavía no vendido.
    const antes = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(antes.rows[0].stock_reservado)).toBeGreaterThan(0);
    const reservado = Number(antes.rows[0].stock_reservado);
    const stockInicial = Number(antes.rows[0].stock_actual);

    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);
    // Con la máquina asignada la nota tiene precio y se cobra.
    await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    const res = await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav });
    expect(res.body.estado).toBe('FINALIZADA');

    // Ya vendido: sale del estante y deja de estar apartado.
    const despues = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(despues.rows[0].stock_actual)).toBe(stockInicial - reservado);
    expect(Number(despues.rows[0].stock_reservado)).toBe(0);

    // Y queda en el historial de inventario como una venta, no como un ajuste.
    const mov = await pool.query(
      `SELECT tipo FROM producto_movimientos WHERE nota_id = $1 AND producto_id = $2`,
      [crea.body.id, prod]);
    expect(mov.rows.map(r => r.tipo)).toEqual(['venta']);
  });

  // Terminar la carga cierra la nota y descuenta inventario: repetirlo
  // descuadraría el stock. Lo impide la guarda de estado con FOR UPDATE.
  it('terminar dos veces la misma carga no descuenta el producto dos veces', async () => {
    const prod = await seedProducto({
      nombre: 'Detergente doble', precio_botella: 30, stock_actual: 100,
      tipo_liquido: 'marca', botella_ml: 800, medida_ml: 200,
    });
    const lav = await seedMaquina({ nombre: 'Lavadora doble', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana', productos: [{ producto_id: prod, cantidad: 1 }] }],
    });
    await arrancar(crea.body.id, crea.body.cargas[0].id, lav);
    await request(app).patch(`/api/notas/${crea.body.id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);

    await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav }).expect(200);
    const trasPrimera = await pool.query(
      'SELECT stock_actual FROM productos WHERE id = $1', [prod]);

    // El segundo intento se rechaza: la nota ya no está en proceso.
    const repetido = await request(app).patch(`/api/notas/${crea.body.id}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav });
    expect(repetido.status).toBe(400);

    const trasSegunda = await pool.query(
      'SELECT stock_actual FROM productos WHERE id = $1', [prod]);
    expect(Number(trasSegunda.rows[0].stock_actual))
      .toBe(Number(trasPrimera.rows[0].stock_actual));
    // Y una sola venta en el historial de inventario.
    const mov = await pool.query(
      'SELECT tipo FROM producto_movimientos WHERE nota_id = $1 AND producto_id = $2',
      [crea.body.id, prod]);
    expect(mov.rows).toHaveLength(1);
  });

  // Por Encargo no se cierra al terminar la máquina: falta doblar y empacar, y
  // eso lo dice "Procesado". Se queda En Espera, pagada o no.
  it('por encargo sin pagar: termina su máquina y espera a que la procesen', async () => {
    const clienteId = await seedCliente();
    const res = await terminarUnicaCarga({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, estado_pago: 'PENDIENTE',
    });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('EN_ESPERA');
  });

  it('por encargo pagado: tampoco se adelanta a Por Entregar', async () => {
    const clienteId = await seedCliente();
    const res = await terminarUnicaCarga({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId,
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
    });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('EN_ESPERA');
  });
});

// Los botones + y − de Salidas: cambian la cantidad de un producto que la nota
// ya lleva, sin borrar el renglón (borrarlo es de admin y es otra cosa).
describe('cambiar la cantidad de un producto de la nota', () => {
  async function notaConProducto(extra = {}) {
    const clienteId = await seedCliente();
    const prod = await seedProducto({
      nombre: 'Jabón', stock_actual: 20, precio_unitario: 7, ...extra,
    });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'grande', tipo_prenda: 'ROPA' }],
      productos: [{ producto_id: prod, cantidad: 1 }],
    });
    expect(nota.status).toBe(201);
    return { notaId: nota.body.id, prod };
  }

  it('sube la cantidad y ajusta la reserva del inventario', async () => {
    const { notaId, prod } = await notaConProducto();
    const res = await request(app).patch(`/api/notas/${notaId}/productos/${prod}`)
      .set(auth(admin.token)).send({ cantidad: 3 });
    expect(res.status).toBe(200);
    expect(Number(res.body.cantidad)).toBe(3);
    const { rows } = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(rows[0].stock_reservado)).toBe(3);
  });

  it('baja la cantidad y devuelve lo apartado', async () => {
    const { notaId, prod } = await notaConProducto();
    await request(app).patch(`/api/notas/${notaId}/productos/${prod}`)
      .set(auth(admin.token)).send({ cantidad: 5 }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/productos/${prod}`)
      .set(auth(admin.token)).send({ cantidad: 2 }).expect(200);
    const { rows } = await pool.query('SELECT stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(rows[0].stock_reservado)).toBe(2);
  });

  it('no deja pasarse de la existencia', async () => {
    const { notaId, prod } = await notaConProducto({ stock_actual: 4 });
    const res = await request(app).patch(`/api/notas/${notaId}/productos/${prod}`)
      .set(auth(admin.token)).send({ cantidad: 9 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/existencia/i);
  });

  // El tope manda igual que al agregar: servir más desde Salidas no puede
  // pasarse de lo que el servicio cobra.
  it('no deja pasarse del precio del servicio', async () => {
    const { notaId, prod } = await notaConProducto({ stock_actual: 50 });
    // Grande: tope 150. Con 7 por medida, 22 medidas son 154.
    const res = await request(app).patch(`/api/notas/${notaId}/productos/${prod}`)
      .set(auth(admin.token)).send({ cantidad: 22 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/se cobra en|material de la nota/i);
  });

  it('cantidad 0 o negativa → 400 (para quitarlo está el borrado)', async () => {
    const { notaId, prod } = await notaConProducto();
    const res = await request(app).patch(`/api/notas/${notaId}/productos/${prod}`)
      .set(auth(admin.token)).send({ cantidad: 0 });
    expect(res.status).toBe(400);
  });
});

describe('cancelar una nota es cosa de administradores', () => {
  it('un empleado no puede cancelar', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });

    const res = await request(app).patch(`/api/notas/${nota.body.id}/estado`)
      .set(auth(empleado.token)).send({ estado: 'CANCELADA', motivo: 'me equivoqué' });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/administrador/i);

    const { rows } = await pool.query('SELECT estado FROM notas WHERE id = $1', [nota.body.id]);
    expect(rows[0].estado).not.toBe('CANCELADA');
  });

  it('ni el admin puede cancelar una nota ya cobrada: primero se revierte el pago', async () => {
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA',
      estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });

    const res = await request(app).patch(`/api/notas/${nota.body.id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA', motivo: 'ya no la quiso' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/revierte el pago/i);

    // Revertir el pago sí abre la puerta a cancelarla.
    await request(app).patch(`/api/notas/${nota.body.id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PENDIENTE', motivo: 'ya no la quiso' }).expect(200);
    const segunda = await request(app).patch(`/api/notas/${nota.body.id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA', motivo: 'ya no la quiso' });
    expect(segunda.status).toBe(200);
    expect(segunda.body.estado).toBe('CANCELADA');
  });

  it('un admin sí puede', async () => {
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    const res = await request(app).patch(`/api/notas/${nota.body.id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA', motivo: 'el cliente se arrepintió' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('CANCELADA');
  });
});

// La contraparte de "no está lista hasta terminarlas todas": si una carga ya no
// se va a usar, tiene que haber forma de cerrar la nota. Sin esto se quedaba En
// Espera para siempre, sin botón de liquidar y sin cierre automático.
describe('una nota no se queda atascada si sobra una carga', () => {
  async function notaConCargaTerminadaYOtraSinUsar() {
    const lav = await seedMaquina({ nombre: 'Lavadora 1', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }, { lavadora_tipo: 'mediana' }],
    });
    const notaId = crea.body.id;
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: crea.body.cargas[0].id, slot: 'lavadora', maquina_id: lav }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lav }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`).set(auth(admin.token))
      .send({ lavadora_id: lav }).expect(200);
    return { notaId, cargaUsada: crea.body.cargas[0].id, cargaSinUsar: crea.body.cargas[1].id };
  }

  it('quitar la carga que sobra deja la nota lista y deja de cobrarla', async () => {
    const { notaId, cargaSinUsar } = await notaConCargaTerminadaYOtraSinUsar();
    const antes = await request(app).get(`/api/notas/${notaId}`).set(auth(admin.token));
    expect(antes.body.estado).not.toBe('LISTA');
    // Solo cobra la carga que tiene máquina: en Autoservicio la máquina pone el precio.
    expect(Number(antes.body.precio_total)).toBe(70);

    const res = await request(app).delete(`/api/notas/${notaId}/cargas/${cargaSinUsar}`)
      .set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('LISTA');
    expect(Number(res.body.precio_total)).toBe(70); // la carga que se quitó no cobraba nada
    expect(res.body.cargas).toHaveLength(1);
  });

  // Una máquina de más se quita en el momento, sin admin.
  it('en Autoservicio cabe cualquier lavadora y se cobra la de esa máquina', async () => {
    // La nota no elige tamaño: guarda 'mediana' y el cliente usa la que esté
    // libre, así que una jumbo también se puede asignar y se cobra como jumbo.
    await seedAjustes({ precio_carga_mediana: 70, precio_carga_jumbo: 90 });
    const jumbo = await seedMaquina({ nombre: 'L-jumbo', tipo: 'lavadora_jumbo', tamano: 'jumbo' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(crea.status).toBe(201);
    const res = await request(app).patch(`/api/notas/${crea.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token))
      .send({ carga_id: crea.body.cargas[0].id, slot: 'lavadora', maquina_id: jumbo });
    expect(res.status).toBe(200);
    expect(Number(res.body.precio_total)).toBe(90);
  });

  it('un empleado puede quitar una máquina que nunca arrancó', async () => {
    const emp = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Mostrador' });
    const { notaId, cargaSinUsar, cargaUsada } = await notaConCargaTerminadaYOtraSinUsar();

    const res = await request(app).delete(`/api/notas/${notaId}/cargas/${cargaSinUsar}`)
      .set(auth(emp.token));
    expect(res.status).toBe(200);
    expect(res.body.cargas).toHaveLength(1);

    // Pero la que ya lavó sigue siendo historial, también para el empleado.
    const historial = await request(app).delete(`/api/notas/${notaId}/cargas/${cargaUsada}`)
      .set(auth(emp.token));
    expect(historial.status).toBe(409);
  });

  it('un empleado no quita una carga que ya se lavó: es historial (el admin sí)', async () => {
    const { notaId, cargaUsada } = await notaConCargaTerminadaYOtraSinUsar();
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro' });
    const res = await request(app).delete(`/api/notas/${notaId}/cargas/${cargaUsada}`)
      .set(auth(empleado.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/ya se procesó/i);
  });

  it('no deja a la nota sin ninguna carga', async () => {
    const lav = await seedMaquina({ nombre: 'Única', tipo: 'lavadora_mediana' });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    const res = await request(app).delete(`/api/notas/${crea.body.id}/cargas/${crea.body.cargas[0].id}`)
      .set(auth(admin.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/sin cargas/i);
    expect(lav).toBeTruthy();
  });

  it('también se puede cerrar a mano desde En Espera', async () => {
    const { notaId } = await notaConCargaTerminadaYOtraSinUsar();
    const res = await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'LISTA' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('LISTA');
  });
});


// Deshacer la entrega (admin): vuelve a Por Entregar y regresan al inventario
// los productos que la entrega dio por vendidos.
describe('PATCH /api/notas/:id/reabrir', () => {
  async function encargoEntregado() {
    const prod = await seedProducto({ nombre: 'Jabón entrega', precio_unitario: 10, stock_actual: 100 });
    const clienteId = await seedCliente();
    await seedAjustes({ precio_carga_mediana: 70, tope_carga_grande: 150 });
    const crea = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana',
                 productos: [{ producto_id: prod, cantidad: 2 }] }],
    });
    expect(crea.status).toBe(201);
    const notaId = crea.body.id;
    // Lavada y terminada: sin eso no se puede marcar "Procesado".
    const lav = await seedMaquina({ nombre: `L-entrega-${notaId}`, tipo: 'lavadora_mediana', tamano: 'mediana' });
    await request(app).patch(`/api/notas/${notaId}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: crea.body.cargas[0].id, slot: 'lavadora', maquina_id: lav }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lav }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`)
      .set(auth(admin.token)).send({ lavadora_id: lav }).expect(200);
    // Lista → cobrada → entregada.
    await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'LISTA' }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'FINALIZADA' }).expect(200);
    return { notaId, prod };
  }

  it('la nota entregada vuelve a Por Entregar sin mover el inventario', async () => {
    const { notaId, prod } = await encargoEntregado();
    // Entregada: el producto salió del estante y dejó de estar apartado.
    const { rows: vendido } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(vendido[0].stock_actual)).toBe(98);
    expect(Number(vendido[0].stock_reservado)).toBe(0);

    const res = await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('LISTA');
    // El cobro no se toca.
    expect(res.body.estado_pago).toBe('PAGADO');

    // El producto ya se usó en esta nota: no vuelve al estante ni se aparta.
    const { rows: igual } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(igual[0].stock_actual)).toBe(98);
    expect(Number(igual[0].stock_reservado)).toBe(0);
  });

  it('volver a entregarla no descuenta el producto dos veces', async () => {
    const { notaId, prod } = await encargoEntregado();
    await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(admin.token)).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'FINALIZADA' }).expect(200);

    const { rows } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(rows[0].stock_actual)).toBe(98);
    expect(Number(rows[0].stock_reservado)).toBe(0);
    // Y una sola venta en el historial de inventario.
    const mov = await pool.query(
      `SELECT tipo FROM producto_movimientos WHERE nota_id = $1 AND producto_id = $2`,
      [notaId, prod]);
    expect(mov.rows.filter(r => r.tipo === 'venta')).toHaveLength(1);
  });

  it('cancelar una nota reabierta devuelve el producto al estante', async () => {
    const { notaId, prod } = await encargoEntregado();
    await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(admin.token)).expect(200);
    // Cancelar exige revertir antes el cobro.
    await request(app).patch(`/api/notas/${notaId}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PENDIENTE', motivo: 'se reabrió por error' }).expect(200);
    await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA', motivo: 'ya no la quiso' }).expect(200);

    const { rows } = await pool.query(
      'SELECT stock_actual, stock_reservado FROM productos WHERE id = $1', [prod]);
    expect(Number(rows[0].stock_actual)).toBe(100);
    expect(Number(rows[0].stock_reservado)).toBe(0);
  });

  it('solo admin, y solo una nota ya entregada', async () => {
    const emp = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Mostrador' });
    const { notaId } = await encargoEntregado();
    await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(emp.token)).expect(403);

    // Reabierta una vez, no se puede otra: sigue abierta.
    await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(admin.token)).expect(200);
    const res = await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(admin.token));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/sigue abierta/i);
  });

  it('se puede volver a entregar después de reabrirla', async () => {
    const { notaId } = await encargoEntregado();
    await request(app).patch(`/api/notas/${notaId}/reabrir`).set(auth(admin.token)).expect(200);
    const res = await request(app).patch(`/api/notas/${notaId}/estado`)
      .set(auth(admin.token)).send({ estado: 'FINALIZADA' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('FINALIZADA');
  });
});

// Ajuste de la nota desde Salidas: descuento o cargo sobre el total, impreso en el ticket.
describe('PATCH /api/notas/:id/ajuste', () => {
  async function encargoDe150() {
    await seedAjustes({ precio_carga_mediana: 70, tope_carga_grande: 150 });
    const clienteId = await seedCliente();
    const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE',
      cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana' }],
    });
    expect(res.status).toBe(201);
    expect(Number(res.body.precio_total)).toBe(150);
    return res.body.id;
  }

  it('un descuento baja el total de la nota', async () => {
    const id = await encargoDe150();
    const res = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: -20 });
    expect(res.status).toBe(200);
    expect(Number(res.body.ajuste)).toBe(-20);
    expect(Number(res.body.precio_total)).toBe(130);
  });

  it('un cargo extra lo sube, y el empleado también puede ponerlo', async () => {
    const emp = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Mostrador' });
    const id = await encargoDe150();
    const res = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(emp.token)).send({ ajuste: 30 });
    expect(res.status).toBe(200);
    expect(Number(res.body.precio_total)).toBe(180);
  });

  it('no deja el total en negativo ni acepta texto', async () => {
    const id = await encargoDe150();
    const negativo = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: -500 });
    expect(negativo.status).toBe(400);
    expect(negativo.body.message).toMatch(/no puede ser negativo/i);
    // Y la nota se quedó como estaba.
    const det = await request(app).get(`/api/notas/${id}`).set(auth(admin.token));
    expect(Number(det.body.precio_total)).toBe(150);

    await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: 'mucho' }).expect(400);
  });

  it('si la nota estaba cobrada, el descuento la deja pagada con la diferencia por devolver', async () => {
    const id = await encargoDe150();
    await request(app).patch(`/api/notas/${id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);

    const res = await request(app).patch(`/api/notas/${id}/ajuste`)
      .set(auth(admin.token)).send({ ajuste: -20 });
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PAGADO');
    expect(Number(res.body.precio_total)).toBe(130);
    expect(Number(res.body.por_devolver)).toBe(20);
  });
});

// Cliente / referencia del Autoservicio o de Mostrador, editable desde el detalle.
describe('PATCH /api/notas/:id/referencia', () => {
  it('cambia la referencia del Autoservicio; vacía vuelve a Mostrador', async () => {
    const lav = await seedMaquina({ nombre: 'L-ref', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_id: lav }],
    });
    expect(nota.status).toBe(201);
    const id = nota.body.id;

    let res = await request(app).patch(`/api/notas/${id}/referencia`)
      .set(auth(admin.token)).send({ referencia: '  Señora del suéter rojo  ' });
    expect(res.status).toBe(200);
    expect(res.body.referencia).toBe('Señora del suéter rojo');

    res = await request(app).patch(`/api/notas/${id}/referencia`)
      .set(auth(admin.token)).send({ referencia: '   ' });
    expect(res.body.referencia).toBeNull();
  });

  it('Por Encargo de Mostrador nace con su nombre y se le puede cambiar', async () => {
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: null, referencia: '  Don Pepe  ', tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
    });
    expect(nota.status).toBe(201);
    expect(nota.body.referencia).toBe('Don Pepe');

    const res = await request(app).patch(`/api/notas/${nota.body.id}/referencia`)
      .set(auth(admin.token)).send({ referencia: 'Doña Lupe' });
    expect(res.status).toBe(200);
    expect(res.body.referencia).toBe('Doña Lupe');
  });

  it('una nota Por Encargo con cliente registrado no lleva referencia', async () => {
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'POR_ENCARGO', cliente_id: await seedCliente(), tipo_prenda: 'ROPA',
      estado_pago: 'PENDIENTE', cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
    });
    const res = await request(app).patch(`/api/notas/${nota.body.id}/referencia`)
      .set(auth(admin.token)).send({ referencia: 'X' });
    expect(res.status).toBe(400);
  });
});

// Inicio y Máquinas piden ?vista=activas cada 15 s: solo en proceso, por
// entregar y las creadas desde ayer, en vez de toda la historia de la sucursal.
describe('GET /api/notas?vista=activas', () => {
  async function notaCon({ estado, tipo_servicio = 'POR_ENCARGO', diasAtras = 0 }) {
    const creada = await crearNotaEncargo('PENDIENTE');
    await pool.query(
      `UPDATE notas SET estado = $1, tipo_servicio = $2,
              created_at = NOW() - make_interval(days => $3) WHERE id = $4`,
      [estado, tipo_servicio, diasAtras, creada.body.id]
    );
    return creada.body.id;
  }

  it('trae lo que usan Inicio y Máquinas y deja fuera lo cerrado y viejo', async () => {
    const enEspera       = await notaCon({ estado: 'EN_ESPERA', diasAtras: 10 });
    const lavando        = await notaCon({ estado: 'LAVANDO', diasAtras: 10 });
    const lista          = await notaCon({ estado: 'LISTA', diasAtras: 10 });
    const pagadaEncargo  = await notaCon({ estado: 'PAGADA', diasAtras: 10 });
    const finalizadaHoy  = await notaCon({ estado: 'FINALIZADA' });
    const finalizadaAyer = await notaCon({ estado: 'FINALIZADA', diasAtras: 1 });
    const finalizadaVieja = await notaCon({ estado: 'FINALIZADA', diasAtras: 10 });
    const canceladaVieja = await notaCon({ estado: 'CANCELADA', diasAtras: 10 });
    const pagadaAuto     = await notaCon({ estado: 'PAGADA', tipo_servicio: 'AUTOSERVICIO', diasAtras: 10 });
    const listaAuto      = await notaCon({ estado: 'LISTA', tipo_servicio: 'AUTOSERVICIO', diasAtras: 10 });

    const res = await request(app).get('/api/notas?vista=activas').set(auth(admin.token));
    expect(res.status).toBe(200);
    const ids = res.body.map(n => n.id);
    expect(ids).toEqual(expect.arrayContaining(
      [enEspera, lavando, lista, pagadaEncargo, finalizadaHoy, finalizadaAyer]));
    expect(ids).not.toContain(finalizadaVieja);
    expect(ids).not.toContain(canceladaVieja);
    expect(ids).not.toContain(pagadaAuto);
    expect(ids).not.toContain(listaAuto);

    // Sin la vista, la lista completa de siempre (página Notas, Clientes).
    const todas = await request(app).get('/api/notas').set(auth(admin.token));
    expect(todas.body).toHaveLength(10);
  });

  it('rechaza una vista desconocida', async () => {
    const res = await request(app).get('/api/notas?vista=otra').set(auth(admin.token));
    expect(res.status).toBe(400);
  });
});
