import { Router } from 'express';
import {
  getEmpleados,
  getDesempeno,
  createEmpleado,
  updateEmpleado,
  deleteEmpleado,
} from '../controllers/usuarios.controller.js';
import { verifyToken } from '../middleware/auth.js';
import { sucursalActiva, bloquearPruebaGlobal } from '../middleware/sucursalActiva.js';
import { requireAdmin } from '../middleware/roles.js';
import { validarId } from '../middleware/validarId.js';

const router = Router();

// Un id malformado responde 404 aquí, no 500 en Postgres.
router.param('id', validarId('el empleado'));

router.use(verifyToken, sucursalActiva);

router.get('/',       getEmpleados);
router.get('/:id/desempeno', requireAdmin, getDesempeno);
// Un admin de prueba da de alta empleados solo en la sucursal de pruebas (lo
// fuerza createEmpleado); no edita ni desactiva a nadie.
router.post('/',      requireAdmin, createEmpleado);
router.patch('/:id',  requireAdmin, bloquearPruebaGlobal, updateEmpleado);
router.delete('/:id', requireAdmin, bloquearPruebaGlobal, deleteEmpleado);

export default router;
