import { Router } from 'express';

import { login, logout, me } from '../controllers/authController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { loginRateLimiter } from '../middleware/rateLimit.ts';
import { validate } from '../middleware/validate.ts';
import { loginSchema } from '../schemas/auth.ts';

const router = Router();

/**
 * Middleware order here is deliberate:
 *
 *   1. validate  -- a malformed body is rejected before it can consume a
 *                   rate-limit slot, and the email reaches the limiter already
 *                   trimmed and lowercased so `A@B.com` and `a@b.com` share one
 *                   bucket instead of getting five attempts each.
 *   2. limiter   -- throttles before any argon2 work happens. Reversing 1 and 2
 *                   would let a flood of junk bodies burn CPU.
 *   3. login     -- the only step that touches a password.
 *
 * This route is one of exactly two entries in PUBLIC_ROUTES
 * (src/middleware/auth.ts); it has to be, since it is how a session is
 * obtained in the first place.
 */
router.post('/login', validate({ body: loginSchema }), loginRateLimiter, wrap(login));

// Authenticated, like everything else that is not in PUBLIC_ROUTES. Logging out
// is idempotent, but requiring a session keeps the endpoint from being a free
// cookie-clearing gadget for unauthenticated callers.
router.post('/logout', wrap(logout));

router.get('/me', me);

export default router;
