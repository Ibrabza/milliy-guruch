import { Router } from 'express';

import { pool } from '../db/pool.ts';
import authRoutes from './authRoutes.ts';
import customerRoutes from './customerRoutes.ts';
import productRoutes from './productRoutes.ts';
import supplierRoutes from './supplierRoutes.ts';
import userRoutes from './userRoutes.ts';
import warehouseRoutes from './warehouseRoutes.ts';
import wholesaleRoutes from './wholesaleRoutes.ts';

const router = Router();

/**
 * Everything mounted on this router is behind the authGate installed in
 * src/app.ts, *including* routes added below in future. The two exceptions are
 * listed in PUBLIC_ROUTES in src/middleware/auth.ts.
 */

// Liveness/readiness check -- also verifies the DB connection.
// Public (see PUBLIC_ROUTES): an uptime monitor cannot hold a session.
// Reports status only; no schema or version detail that would help someone
// fingerprint the deployment.
router.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch {
    res.status(503).json({ status: 'degraded', db: 'disconnected' });
  }
});

router.use('/auth', authRoutes);
router.use('/users', userRoutes);

// Reference data. Same shape across all four: paginated `{ data, meta }` lists,
// zod at every boundary, no SQL above the service layer.
router.use('/warehouses', warehouseRoutes);
router.use('/wholesale', wholesaleRoutes);
router.use('/products', productRoutes);
router.use('/suppliers', supplierRoutes);
router.use('/customers', customerRoutes);

export default router;
