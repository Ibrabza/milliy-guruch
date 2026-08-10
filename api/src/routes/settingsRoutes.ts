import { Router } from 'express';

import { getSettings, updateSettings } from '../controllers/settingsController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import { updateSettingsSchema } from '../schemas/settings.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may do what
 * ---------------------------------------------------------------------------
 *
 * Reading is open to anyone who can log in: the settings shape what every
 * screen draws — an accountant's clients list highlights the same people the
 * administrator's does — so a counter that could not read them could not render
 * correctly.
 *
 * Writing needs the root permission. Not because a threshold is dangerous in
 * itself, but because it is the one setting here and it changes what *everyone*
 * sees: raise it and a client the office had been chasing stops being red on
 * every screen in the building. That is a decision about how the business is
 * run, which is the same class of act as editing a posted record, and it gets
 * the same gate rather than a second, subtly different one.
 */

router.get('/', wrap(getSettings));

router.patch('/', requireRoot, validate({ body: updateSettingsSchema }), wrap(updateSettings));

export default router;
