import { Router } from 'express';

import {
  changePassword,
  getUser,
  listUsers,
  updateUser,
} from '../controllers/userController.ts';
import { forbidden } from '../errors.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  changePasswordSchema,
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

/**
 * Account creation is not available over HTTP.
 *
 * Minting an account is the one operation that creates a *new* way in, and an
 * endpoint for it means a stolen root_admin session can leave a permanent back
 * door behind -- one that survives the password change, the session purge and
 * the audit that follows. Everything else that session can do is visible in the
 * data and reversible; a new account is neither, because nobody knows to look
 * for it.
 *
 * Accounts are created on the server with `npm run create-user`, which requires
 * shell access to the machine. See scripts/create-user.ts.
 *
 * This route exists rather than being deleted so that a caller gets a sentence
 * telling them where to go, instead of a 404 that reads as "you have the URL
 * wrong". It is also the only place a reader of the route table will learn that
 * the omission is deliberate.
 */
router.post('/', rootAdminOnly, (_req, _res, next) => {
  next(
    forbidden(
      'Accounts cannot be created over the API. Run `npm run create-user` on the server ' +
        '(docker compose exec -it api npm run create-user).',
    ),
  );
});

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
