import { Router } from 'express';

import {
  changePassword,
  createUser,
  getUser,
  listUsers,
  updateUser,
} from '../controllers/userController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  changePasswordSchema,
  createUserSchema,
  listUsersQuery,
  updateUserSchema,
  userIdParams,
} from '../schemas/users.ts';

const router = Router();

/**
 * Authentication is already guaranteed here by the gate in src/app.ts -- this
 * router is never reached without a resolved req.user. What is added per-route
 * is *authorisation*.
 *
 * The password route is the one exception to root_admin-only, so the role check
 * is applied per-route rather than router-wide. A router-level
 * `router.use(requireRole('root_admin'))` would read more cleanly, but it would
 * put the exception in the form of a bypass, and bypasses are what get missed
 * in review.
 */
const rootAdminOnly = requireRole('root_admin');

router.get('/', rootAdminOnly, validate({ query: listUsersQuery }), wrap(listUsers));

router.post('/', rootAdminOnly, validate({ body: createUserSchema }), wrap(createUser));

router.get('/:id', rootAdminOnly, validate({ params: userIdParams }), wrap(getUser));

router.patch(
  '/:id',
  rootAdminOnly,
  validate({ params: userIdParams, body: updateUserSchema }),
  wrap(updateUser),
);

/**
 * Any authenticated user, including an accountant, may change their own
 * password; a root_admin may reset anyone's. Which rule applies is decided in
 * the service from actor-vs-target, not from the request body -- otherwise
 * omitting `current_password` would be enough to skip the check.
 */
router.post(
  '/:id/password',
  validate({ params: userIdParams, body: changePasswordSchema }),
  wrap(changePassword),
);

export default router;
