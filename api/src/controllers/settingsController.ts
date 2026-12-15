/**
 * HTTP for the business-wide settings: read validated input, call the service,
 * pick a status code. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { unauthorized } from '../errors.ts';
import type { UpdateSettingsInput } from '../schemas/settings.ts';
import * as settingsService from '../services/settingsService.ts';

/**
 * Settings record who changed them, under the same rule as every document:
 * the gate in app.ts guarantees a resolved user, but the type cannot know it.
 */
function actorId(req: Request<any, any, any, any>): string {
  if (!req.user) throw unauthorized();
  return req.user.id;
}

/** GET /api/settings */
export async function getSettings(_req: Request, res: Response): Promise<void> {
  res.json({ settings: await settingsService.getSettings() });
}

/** PATCH /api/settings */
export async function updateSettings(
  req: Request<ParamsDictionary, unknown, UpdateSettingsInput>,
  res: Response,
): Promise<void> {
  res.json({ settings: await settingsService.updateSettings(req.body, actorId(req)) });
}
