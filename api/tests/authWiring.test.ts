import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';

import { app, closeDatabase, resetDatabase, sharedServer } from './helpers.ts';
import { PUBLIC_ROUTES } from '../src/middleware/auth.ts';

after(closeDatabase);
before(resetDatabase);

/**
 * These tests exist to keep "authenticated by default" true over time.
 *
 * The gate in src/app.ts makes it true today. What it cannot do is stop
 * somebody, a year from now, mounting a router outside /api or adding a
 * plausible-looking entry to PUBLIC_ROUTES. So rather than testing a fixed list
 * of endpoints, these walk the *live* route table and assert the property holds
 * for whatever is actually registered.
 */

interface DiscoveredRoute {
  method: string;
  path: string;
}

/**
 * Recover a mounted router's prefix from the regexp Express compiled for it.
 *
 * Express 4 does not keep the original mount string anywhere public, so this
 * reverses the one it generates: `/api` becomes `^\/api\/?(?=\/|$)`. Fragile
 * against an Express internals change, which is acceptable here -- this is test
 * scaffolding, and if it breaks it breaks loudly rather than silently passing.
 */
function mountPrefix(layer: { regexp?: RegExp & { fast_slash?: boolean } }): string {
  const regexp = layer.regexp;
  if (regexp === undefined || regexp.fast_slash === true) {
    return '';
  }

  const match = /^\^\\\/(.*?)\\\/\?\(\?=\\\/\|\$\)$/.exec(regexp.source);
  if (match?.[1] === undefined) {
    return '';
  }

  return '/' + match[1].replace(/\\\//g, '/');
}

function collectRoutes(): DiscoveredRoute[] {
  interface Layer {
    route?: { path: string; methods: Record<string, boolean> };
    name?: string;
    handle?: { stack?: Layer[] };
    regexp?: RegExp & { fast_slash?: boolean };
  }

  const found: DiscoveredRoute[] = [];

  const walk = (stack: Layer[], prefix: string): void => {
    for (const layer of stack) {
      if (layer.route !== undefined) {
        const path = prefix + layer.route.path;
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled) {
            found.push({ method: method.toUpperCase(), path });
          }
        }
      } else if (layer.name === 'router' && layer.handle?.stack !== undefined) {
        walk(layer.handle.stack, prefix + mountPrefix(layer));
      }
    }
  };

  const router = (app as unknown as { _router?: { stack: Layer[] }; router?: { stack: Layer[] } });
  const stack = router._router?.stack ?? router.router?.stack;
  assert.ok(stack, 'could not read the Express route table');

  walk(stack, '');
  return found;
}

/**
 * Routes deliberately registered outside the /api mount, and therefore outside
 * the gate. Keep this at exactly one entry if you possibly can.
 */
const UNGATED_OUTSIDE_API: ReadonlySet<string> = new Set([
  // Static service banner. Contains a hardcoded name and status and reads
  // nothing -- no database, no session, no request input.
  'GET /',
]);

/** Path params have to become something concrete before the route can be called. */
function concrete(path: string): string {
  return path.replace(/:[A-Za-z_]+/g, '1');
}

describe('authentication by default', () => {
  it('discovers the route table', () => {
    const routes = collectRoutes();
    // A sanity floor: if introspection silently returned nothing, every
    // assertion below would vacuously pass.
    assert.ok(routes.length >= 8, `expected to discover routes, found ${routes.length}`);
  });

  it('registers no route outside the gated /api mount', () => {
    const escaped = collectRoutes()
      .map((route) => `${route.method} ${route.path}`)
      .filter((key) => !key.includes(' /api/') && !UNGATED_OUTSIDE_API.has(key));

    assert.deepEqual(
      escaped,
      [],
      'these routes bypass the /api auth gate entirely -- mount them under /api ' +
        'or add them to UNGATED_OUTSIDE_API with a reason',
    );
  });

  it('requires a session on every route not named in PUBLIC_ROUTES', async () => {
    const routes = collectRoutes().filter((route) => route.path.startsWith('/api/'));
    const unprotected: string[] = [];

    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      if (PUBLIC_ROUTES.has(key)) continue;

      const path = concrete(route.path);
      const method = route.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete' | 'put';
      const response = await request(sharedServer())[method](path).send({});

      if (response.status !== 401) {
        unprotected.push(`${key} -> ${response.status}`);
      }
    }

    assert.deepEqual(
      unprotected,
      [],
      'these routes answered something other than 401 without a session',
    );
  });

  it('has no stale or misspelled entries in PUBLIC_ROUTES', () => {
    const registered = new Set(
      collectRoutes().map((route) => `${route.method} ${route.path}`),
    );

    for (const entry of PUBLIC_ROUTES) {
      // A typo here is not merely untidy: `POST /api/auth/logni` would leave
      // the real login route gated, and login would be impossible.
      assert.ok(
        registered.has(entry),
        `PUBLIC_ROUTES names "${entry}", which is not a registered route`,
      );
    }
  });

  it('actually serves the public routes without a session', async () => {
    const health = await request(sharedServer()).get('/api/health');
    assert.equal(health.status, 200);

    // Reached the handler and failed validation on an empty body. Any 401 here
    // would mean login itself had become gated.
    const login = await request(sharedServer()).post('/api/auth/login').send({});
    assert.notEqual(login.status, 401);
    assert.equal(login.status, 400);
  });

  it('gates unmatched paths under /api too', async () => {
    // 401 rather than 404: probing for endpoints without a session should not
    // reveal which ones exist.
    const response = await request(sharedServer()).get('/api/reports/secret');
    assert.equal(response.status, 401);
  });
});
