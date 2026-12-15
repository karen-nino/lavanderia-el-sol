import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import {
  pool, limpiarBase, seedSucursal, seedUsuario, seedCliente, seedAjustes, auth,
} from '../helpers.js';

// Abonos: pagos parciales de una nota. El dinero entra el día que se abona (y ahí
// lo cuenta el corte); al liquidar entra solo lo que faltaba.
let admin;
let clienteId;

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  await seedAjustes({ precio_carga_mediana: 70, tope_carga_grande: 100 });
  clienteId = await seedCliente();
});

// Nota Por Encargo de $100 (el tope de la carga grande), pendiente de cobro.
async function notaDe100() {
  const res = await request(app).post('/api/notas').set(auth(admin.token)).send({
    tipo_servicio: 'POR_ENCARGO', cliente_id: clienteId, tipo_prenda: 'ROPA',
    estado_pago: 'PENDIENTE',
    cargas: [{ tamano: 'grande', lavadora_tipo: 'mediana' }],
  });
  expect(res.status).toBe(201);
  expect(Number(res.body.precio_total)).toBe(100);
  return res.body.id;
}

const detalle = (id) => request(app).get(`/api/notas/${id}`).set(auth(admin.token));

describe('POST /api/notas/:id/abonos', () => {
  it('un abono parcial deja la nota pendiente y baja el saldo', async () => {
    const id = await notaDe100();
    const res = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' });
    expect(res.status).toBe(201);
    expect(res.body.nota_pagada).toBe(false);

    const det = await detalle(id);
    expect(det.body.estado_pago).toBe('PENDIENTE');
    expect(Number(det.body.abonado)).toBe(40);
    expect(Number(det.body.saldo)).toBe(60);
    expect(det.body.abonos).toHaveLength(1);
  });

  it('el abono que cubre el saldo deja la nota pagada', async () => {
    const id = await notaDe100();
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' }).expect(201);
    const res = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 60, forma_pago: 'TARJETA' });
    expect(res.status).toBe(201);
    expect(res.body.nota_pagada).toBe(true);

    const det = await detalle(id);
    expect(det.body.estado_pago).toBe('PAGADO');
    expect(det.body.forma_pago).toBe('TARJETA'); // la del abono que la terminó
    expect(Number(det.body.saldo)).toBe(0);
  });

  it('no se puede abonar más de lo que falta', async () => {
    const id = await notaDe100();
    const res = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 150, forma_pago: 'EFECTIVO' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/pasa de lo que falta/i);
  });

  it('una nota ya pagada no recibe abonos', async () => {
    const id = await notaDe100();
    await request(app).patch(`/api/notas/${id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    const res = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 10, forma_pago: 'EFECTIVO' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/ya está pagada/i);
  });

  it('el monto y la forma de pago son obligatorios', async () => {
    const id = await notaDe100();
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 0, forma_pago: 'EFECTIVO' }).expect(400);
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 20 }).expect(400);
  });

  it('un empleado también puede abonar', async () => {
    const emp = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Mostrador' });
    const id = await notaDe100();
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(emp.token)).send({ monto: 25, forma_pago: 'EFECTIVO' }).expect(201);
  });
});

describe('cancelar una nota con abonos', () => {
  it('no se cancela mientras tenga abonos; revertidos, sí', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' });

    const res = await request(app).patch(`/api/notas/${id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/revierte los abonos/i);

    await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({ motivo: 'se canceló' }).expect(200);
    await request(app).patch(`/api/notas/${id}/estado`)
      .set(auth(admin.token)).send({ estado: 'CANCELADA' }).expect(200);
  });
});

describe('el abono entra en el corte del día que se hizo', () => {
  it('el corte cuenta el abono y, al liquidar, solo lo que faltaba', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();

    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' }).expect(201);

    // Solo con el abono: la caja ya cuenta esos $40 aunque la nota siga debiendo.
    let caja = await request(app).get('/api/caja/actual').set(auth(admin.token));
    expect(caja.body.totales.ventas).toBe(40);

    // Al liquidarla entran los $60 que faltaban, no los $100 otra vez.
    await request(app).patch(`/api/notas/${id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    caja = await request(app).get('/api/caja/actual').set(auth(admin.token));
    expect(caja.body.totales.ventas).toBe(100);
    expect(caja.body.totales.ventas_desglose.efectivo).toBe(100);
  });

  it('Ventas dice quién recibió cada abono', async () => {
    const emp = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Pedro' });
    const id = await notaDe100();
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(emp.token)).send({ monto: 20, forma_pago: 'EFECTIVO' }).expect(201);

    const res = await request(app).get('/api/ventas/resumen?periodo=hoy').set(auth(admin.token));
    expect(res.body.abonos).toHaveLength(1);
    expect(res.body.abonos[0]).toMatchObject({ monto: 20, forma_pago: 'EFECTIVO', recibio: 'Pedro' });

    // Y el detalle de la nota también lo dice.
    const det = await detalle(id);
    expect(det.body.abonos[0].usuario_nombre).toBe('Pedro');
  });

  it('un abono revertido deja de listarse en Ventas', async () => {
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 20, forma_pago: 'EFECTIVO' });
    await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({ motivo: 'error' }).expect(200);

    const res = await request(app).get('/api/ventas/resumen?periodo=hoy').set(auth(admin.token));
    expect(res.body.abonos).toEqual([]);
    expect(res.body.tarjetas.total_cobrado).toBe(0);
  });

  it('el resumen de Ventas cuenta lo mismo que la caja', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 30, forma_pago: 'TRANSFERENCIA' }).expect(201);

    const res = await request(app).get('/api/ventas/resumen?periodo=hoy').set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.tarjetas.total_cobrado).toBe(30);
    expect(res.body.corte.total_transferencia).toBe(30);
  });
});

describe('PATCH /api/notas/:id/abonos/:abonoId/revertir', () => {
  it('revertir un abono lo saca de la caja y devuelve el saldo', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' });

    const res = await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({ motivo: 'se capturó de más' });
    expect(res.status).toBe(200);

    const det = await detalle(id);
    expect(Number(det.body.abonado)).toBe(0);
    expect(Number(det.body.saldo)).toBe(100);
    expect(det.body.abonos[0].revertido_at).not.toBeNull();

    const caja = await request(app).get('/api/caja/actual').set(auth(admin.token));
    expect(caja.body.totales.ventas).toBe(0);
  });

  it('si el abono había dejado la nota pagada, vuelve a deber', async () => {
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 100, forma_pago: 'EFECTIVO' });
    expect(abono.body.nota_pagada).toBe(true);

    await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({ motivo: 'no pagó' }).expect(200);

    const det = await detalle(id);
    expect(det.body.estado_pago).toBe('PENDIENTE');
    expect(Number(det.body.saldo)).toBe(100);
  });

  // Abono de $30 y el resto ($70) liquidado aparte: revertir el abono no borra
  // los $70 que sí entraron; solo se vuelven a deber los $30.
  it('si la nota se liquidó aparte, revertir un abono solo devuelve ese abono', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 30, forma_pago: 'EFECTIVO' }).expect(201);
    await request(app).patch(`/api/notas/${id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'TRANSFERENCIA' }).expect(200);

    await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({ motivo: 'se capturó de más' }).expect(200);

    const det = await detalle(id);
    expect(det.body.estado_pago).toBe('PENDIENTE');
    expect(Number(det.body.saldo)).toBe(30);
    const vivo = det.body.abonos.find(a => a.revertido_at == null);
    expect(vivo).toMatchObject({ monto: '70.00', forma_pago: 'TRANSFERENCIA' });
    const caja = await request(app).get('/api/caja/actual').set(auth(admin.token));
    expect(caja.body.totales.ventas).toBe(70);
  });

  // Una nota cubierta por abonos a la que se le revierte el pago debe devolver
  // también ese dinero; si no, queda "Pendiente de cobro $0.00" sin deber nada.
  it('revertir el PAGO revierte los abonos que lo cubrían y la nota vuelve a deber todo', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();
    await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' }).expect(201);
    const ultimo = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 60, forma_pago: 'EFECTIVO' });
    expect(ultimo.body.nota_pagada).toBe(true);

    const res = await request(app).patch(`/api/notas/${id}/estado-pago`)
      .set(auth(admin.token)).send({ estado_pago: 'PENDIENTE', motivo: 'se cobró la nota equivocada' });
    expect(res.status).toBe(200);

    const det = await detalle(id);
    expect(det.body.estado_pago).toBe('PENDIENTE');
    expect(Number(det.body.abonado)).toBe(0);
    expect(Number(det.body.saldo)).toBe(100);
    expect(det.body.abonos.every(a => a.revertido_at != null)).toBe(true);

    // El dinero sale del corte: si no, cerraría con una venta que ya no existe.
    const caja = await request(app).get('/api/caja/actual').set(auth(admin.token));
    expect(caja.body.totales.ventas).toBe(0);
  });

  it('un empleado no puede revertir, y sin motivo tampoco el admin', async () => {
    const emp = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Mostrador' });
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 20, forma_pago: 'EFECTIVO' });

    await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(emp.token)).send({ motivo: 'me equivoqué' }).expect(403);
    await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({}).expect(400);
  });

  it('con el corte de ese abono ya cerrado, no se revierte', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const id = await notaDe100();
    const abono = await request(app).post(`/api/notas/${id}/abonos`)
      .set(auth(admin.token)).send({ monto: 40, forma_pago: 'EFECTIVO' });
    await request(app).post('/api/caja/cerrar').set(auth(admin.token))
      .send({ monto_contado: 40 }).expect(200);

    const res = await request(app).patch(`/api/notas/${id}/abonos/${abono.body.id}/revertir`)
      .set(auth(admin.token)).send({ motivo: 'tarde' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/ya se cerró/i);
  });
});

// El detalle es el que alimenta la pantalla: sin abonos debe verse igual que
// siempre.
describe('una nota sin abonos', () => {
  it('trae la lista vacía y el saldo completo', async () => {
    const id = await notaDe100();
    const det = await detalle(id);
    expect(det.body.abonos).toEqual([]);
    expect(Number(det.body.abonado)).toBe(0);
    expect(Number(det.body.saldo)).toBe(100);
    expect(pool).toBeTruthy();
  });
});

// Una nota cobrada cuyo total cambia en Salidas: si sube, lo ya cobrado queda
// como abono (en cualquier aparato se ve que solo falta la diferencia); si
// baja, vuelve a PENDIENTE para devolver y liquidar de nuevo.
describe('cambia el total de una nota ya cobrada', () => {
  const cobrarCompleta = (id) => request(app).patch(`/api/notas/${id}/estado-pago`)
    .set(auth(admin.token)).send({ estado_pago: 'PAGADO', forma_pago: 'TRANSFERENCIA' }).expect(200);
  const ajustar = (id, ajuste) => request(app).patch(`/api/notas/${id}/ajuste`)
    .set(auth(admin.token)).send({ ajuste });
  const ventasCaja = async () =>
    (await request(app).get('/api/caja/actual').set(auth(admin.token))).body.totales.ventas;

  beforeEach(async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
  });

  it('si sube, lo cobrado queda como abono y solo se debe la diferencia', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);

    const res = await ajustar(id, 5);
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PENDIENTE');
    const det = await detalle(id);
    expect(det.body.abonos).toHaveLength(1);
    expect(det.body.abonos[0]).toMatchObject({ monto: '100.00', forma_pago: 'TRANSFERENCIA' });
    // El corte sigue contando los $100 que entraron, ni más ni menos.
    expect(await ventasCaja()).toBe(100);

    const avisos = await request(app).get('/api/notificaciones').set(auth(admin.token));
    const aviso = (avisos.body ?? []).find(n => n.tipo === 'pago_desmarcado');
    expect(aviso.mensaje).toMatch(/PENDIENTE de cobro por la diferencia de \$5\.00/);
  });

  it('si sube y vuelve a bajar, queda PAGADA sin mover la caja', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);
    await ajustar(id, 5).expect(200);

    const res = await ajustar(id, 0);
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PAGADO');
    expect(await ventasCaja()).toBe(100);
  });

  it('si baja, vuelve a PENDIENTE sin abono, para devolver y liquidar de nuevo', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);

    const res = await ajustar(id, -10);
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PENDIENTE');
    expect((await detalle(id)).body.abonos).toHaveLength(0);
    expect(await ventasCaja()).toBe(0);
    // En cualquier aparato se ve lo que ya pagó, para devolver la diferencia.
    expect((await detalle(id)).body.cobro_previo_vigente).toBe(100);
  });

  it('si baja y vuelve al total de antes, queda PAGADA como estaba (sin cobrar dos veces)', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);
    await ajustar(id, -10).expect(200);

    const res = await ajustar(id, 0);
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PAGADO');
    expect(res.body.forma_pago).toBe('TRANSFERENCIA');
    expect(res.body.pagado_por).toBe(admin.id);
    expect(res.body.pagado_en).not.toBeNull();
    expect(res.body.cobro_previo).toBeNull();
    expect(await ventasCaja()).toBe(100);
  });

  it('si baja y luego sube de más, lo pagado queda como abono y solo se debe la diferencia', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);
    await ajustar(id, -10).expect(200);

    const res = await ajustar(id, 5);
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PENDIENTE');
    const det = await detalle(id);
    expect(det.body.abonos).toHaveLength(1);
    expect(det.body.abonos[0]).toMatchObject({ monto: '100.00', forma_pago: 'TRANSFERENCIA' });
    expect(det.body.saldo).toBe(5);
    expect(det.body.cobro_previo_vigente).toBeNull();
    expect(await ventasCaja()).toBe(100);
  });

  it('si baja y se liquida al total nuevo, el cobro de antes ya no cuenta', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);
    await ajustar(id, -10).expect(200);
    await cobrarCompleta(id);

    const det = await detalle(id);
    expect(det.body.estado_pago).toBe('PAGADO');
    expect(det.body.cobro_previo).toBeNull();
    expect(await ventasCaja()).toBe(90);
  });

  it('con la caja del cobro ya cerrada, el cobro de antes no se usa', async () => {
    const id = await notaDe100();
    await cobrarCompleta(id);
    await ajustar(id, -10).expect(200);
    await pool.query("UPDATE cajas SET estado = 'cerrada', cerrada_at = NOW() WHERE estado = 'abierta'");

    const cerrado = (await detalle(id)).body;
    expect(cerrado.cobro_previo_vigente).toBeNull();
    // Solo se avisa, para no cobrarle dos veces.
    expect(cerrado.cobro_previo_turno_cerrado).toBe(100);
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 0 }).expect(201);
    const res = await ajustar(id, 0);
    expect(res.status).toBe(200);
    expect(res.body.estado_pago).toBe('PENDIENTE');
  });
});
