import { Router } from 'express';

import { pool } from '../db/pool.ts';
import auditLogRoutes from './auditLogRoutes.ts';
import authRoutes from './authRoutes.ts';
import customerRoutes from './customerRoutes.ts';
import expenseRoutes from './expenseRoutes.ts';
import productRoutes from './productRoutes.ts';
import settingsRoutes from './settingsRoutes.ts';
import staffRoutes from './staffRoutes.ts';
import statsRoutes from './statsRoutes.ts';
import supplierRoutes from './supplierRoutes.ts';
import userRoutes from './userRoutes.ts';
import warehouseRoutes from './warehouseRoutes.ts';
import wholesaleRoutes from './wholesaleRoutes.ts';
import { requireRoot } from '../middleware/auth.ts';
import { hidePurchaseCosts } from '../middleware/hidePurchaseCosts.ts';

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

// Purchase prices leave the server only for admins (root permission); see the
// middleware. Mounted ahead of every feature router so a new route is covered.
router.use(hidePurchaseCosts);

router.use('/auth', authRoutes);
router.use('/users', userRoutes);

// Business-wide settings. Read by anyone signed in, written with the root
// permission -- one row, and it changes what every screen draws.
router.use('/settings', settingsRoutes);

// Reference data. Same shape across all four: paginated `{ data, meta }` lists,
// zod at every boundary, no SQL above the service layer.
router.use('/warehouses', warehouseRoutes);
router.use('/wholesale', wholesaleRoutes);
router.use('/products', productRoutes);
router.use('/suppliers', supplierRoutes);
router.use('/customers', customerRoutes);

// Staff and what they spend. Same list envelope as the reference data above;
// expenses add a `summary` key describing the whole filtered set, because a
// client holding one page cannot work out what the filter totals.
router.use('/staff', staffRoutes);
router.use('/expenses', expenseRoutes);

// The statistics dashboard: admins only (root permission). It is mostly profit,
// cost and supplier figures, and the owner decided the rest goes with them.
router.use('/stats', requireRoot, statsRoutes);

// Who changed what. Root permission only, read-only; entries are written by the
// services inside each change's transaction -- see src/services/audit.ts.
router.use('/audit-logs', auditLogRoutes);

export default router;
