import readline from 'node:readline';

import { pool, query } from '../src/db/pool.ts';
import { PUBLIC_USER_COLUMNS, type PublicUser } from '../src/domain/user.ts';
import { hashPassword } from '../src/services/passwords.ts';
import { createUserSchema } from '../src/schemas/users.ts';

/**
 * Create the first root_admin.
 *
 * Deliberately a CLI rather than an HTTP endpoint. A bootstrap route is a
 * permanent liability: it has to be reachable without authentication (there is
 * nobody to authenticate as yet), which means it needs a "has anyone been
 * created?" guard, and that guard is one bad migration or one truncated table
 * away from letting an anonymous caller mint themselves an administrator.
 * Requiring shell access to the machine and credentials for the database is a
 * much better gate, and it costs nothing -- this runs once in the life of a
 * deployment.
 *
 * Usage:
 *   npm run create-admin
 *
 * Non-interactive (CI, provisioning scripts):
 *   ADMIN_EMAIL=a@b.com ADMIN_NAME='Ali' ADMIN_PASSWORD='...' npm run create-admin
 *
 * Passing the password via the environment rather than an argv flag keeps it
 * out of the process list, where `ps` would show it to every user on the box.
 */

function prompt(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * Read a line without echoing it to the terminal.
 *
 * readline has no built-in for this, so the internal _writeToOutput hook is
 * replaced to swallow output while muted. The prompt itself is written
 * synchronously inside rl.question(), before `muted` is set, so it still shows.
 */
function promptHidden(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const internal = rl as unknown as { _writeToOutput: (chunk: string) => void };
  let muted = false;

  internal._writeToOutput = (chunk: string): void => {
    if (!muted) {
      process.stdout.write(chunk);
    }
  };

  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      muted = false;
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function collectInput(): Promise<{ email: string; full_name: string; password: string }> {
  const fromEnv = {
    email: process.env.ADMIN_EMAIL,
    full_name: process.env.ADMIN_NAME,
    password: process.env.ADMIN_PASSWORD,
  };

  if (fromEnv.email && fromEnv.full_name && fromEnv.password) {
    return { email: fromEnv.email, full_name: fromEnv.full_name, password: fromEnv.password };
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      'No TTY available. Set ADMIN_EMAIL, ADMIN_NAME and ADMIN_PASSWORD to run non-interactively.',
    );
  }

  const email = fromEnv.email ?? (await prompt('Email: '));
  const full_name = fromEnv.full_name ?? (await prompt('Full name: '));

  if (fromEnv.password) {
    return { email, full_name, password: fromEnv.password };
  }

  const password = await promptHidden('Password (min 12 chars): ');
  const confirm = await promptHidden('Confirm password: ');

  // A typo in a bootstrap password locks you out of the tool you just installed
  // and the only fix is another trip to the database.
  if (password !== confirm) {
    throw new Error('Passwords do not match.');
  }

  return { email, full_name, password };
}

async function main(): Promise<void> {
  const raw = await collectInput();

  // The same schema the HTTP route uses -- including the 12-character minimum.
  // A bootstrap path that skips validation is how the weakest password in a
  // system ends up on its most privileged account.
  const parsed = createUserSchema.safeParse({ ...raw, role: 'root_admin' });

  if (!parsed.success) {
    const messages = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid input:\n${messages.join('\n')}`);
  }

  const input = parsed.data;

  const { rows: existingAdmins } = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM users WHERE role = 'root_admin' AND is_active = true`,
  );

  // Not fatal. Creating a second administrator is a legitimate thing to want --
  // the warning exists because doing it *by accident*, when you meant to reset
  // a password, is also plausible.
  if (existingAdmins[0] !== undefined && existingAdmins[0].count !== '0') {
    console.warn(
      `Note: ${existingAdmins[0].count} active root_admin(s) already exist. Creating another.`,
    );
  }

  const passwordHash = await hashPassword(input.password);

  try {
    const { rows } = await query<PublicUser>(
      // is_root as well as the role: this is the bootstrap account, and one that
      // could not edit or delete a mis-keyed record would need a second account
      // created before the system was usable.
      `INSERT INTO users (email, full_name, password_hash, role, is_root)
            VALUES ($1, $2, $3, 'root_admin', true)
         RETURNING ${PUBLIC_USER_COLUMNS}`,
      [input.email, input.full_name, passwordHash],
    );

    const user = rows[0];
    console.log(`\nCreated root_admin #${user?.id} <${user?.email}>`);
  } catch (err) {
    if (err instanceof Error && (err as { code?: string }).code === '23505') {
      throw new Error(
        `A user with email ${input.email} already exists. ` +
          'To promote them, use PATCH /api/users/:id as an existing root_admin.',
      );
    }
    throw err;
  }
}

try {
  await main();
} catch (err) {
  console.error(`\nFailed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
