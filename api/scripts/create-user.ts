import readline from 'node:readline';

import { pool } from '../src/db/pool.ts';
import { ROLES, type Role } from '../src/domain/user.ts';
import { createUserSchema } from '../src/schemas/users.ts';
import { createUser } from '../src/services/userService.ts';

/**
 * Create a user account. The only way to create one.
 *
 * ---------------------------------------------------------------------------
 * Why this is a CLI and not an endpoint
 * ---------------------------------------------------------------------------
 *
 * There is no `POST /api/users`. Minting an account is the one operation that
 * creates a *new* way in, and an HTTP route for it means a stolen root_admin
 * session can leave a permanent back door behind -- one that survives the
 * password change, the session purge and the audit that follows. Everything
 * else an attacker with that session can do is visible in the data and
 * reversible; a new account is neither, because nobody knows to look for it.
 *
 * Requiring shell access to the server raises the bar from "one compromised
 * browser session" to "access to the machine and to Docker", and it costs
 * essentially nothing: accounts are created a handful of times in the life of
 * a deployment, by somebody who already has that access.
 *
 * The same reasoning has always applied to the bootstrap account -- there is
 * nobody to authenticate as when the first one is made -- so this is that
 * script, generalised to every role rather than a second one beside it.
 *
 * ---------------------------------------------------------------------------
 * Usage
 * ---------------------------------------------------------------------------
 *
 *   docker compose exec -it api npm run create-user     (on the server)
 *   npm run create-user                                 (locally)
 *
 * Non-interactive, for provisioning:
 *
 *   USER_EMAIL=a@b.com USER_NAME='Ali' USER_PASSWORD='...' USER_ROLE=accountant \
 *     npm run create-user
 *
 * The password goes through the environment rather than an argv flag so it
 * stays out of the process list, where `ps` would show it to every user on the
 * box. Mind your shell history too -- most shells skip commands prefixed with
 * a space.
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
 * Read a line without echoing it.
 *
 * readline has no built-in for this, so the internal _writeToOutput hook is
 * replaced to swallow output while muted. The prompt itself is written
 * synchronously inside rl.question(), before `muted` is set, so it still shows.
 */
function promptHidden(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });
  const internal = rl as unknown as { _writeToOutput: (chunk: string) => void };
  let muted = false;

  internal._writeToOutput = (chunk: string): void => {
    if (!muted) process.stdout.write(chunk);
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

/** `y`/`yes`/empty -> true. Anything else is a no, including a typo. */
async function confirm(question: string): Promise<boolean> {
  const answer = (await prompt(question)).toLowerCase();
  return answer === '' || answer === 'y' || answer === 'yes';
}

/**
 * Pick a role by number.
 *
 * Numbered rather than typed free-hand: `root_admin` is easy to misspell, and a
 * misspelling that fell through to a default would be the most consequential
 * typo available in this script.
 */
async function promptRole(): Promise<Role> {
  console.log('\nRole:');
  console.log('  1) accountant  — day-to-day work: sales, deliveries, payments, expenses');
  console.log('  2) root_admin  — the above, plus users, catalogue, and editing records');

  for (;;) {
    const answer = await prompt('Choose [1]: ');
    if (answer === '' || answer === '1' || answer === 'accountant') return 'accountant';
    if (answer === '2' || answer === 'root_admin') return 'root_admin';
    console.log('  Please answer 1 or 2.');
  }
}

interface Input {
  email: string;
  full_name: string;
  password: string;
  role: Role;
  is_root: boolean;
}

function roleFromEnv(raw: string | undefined): Role | undefined {
  if (raw === undefined) return undefined;
  const found = ROLES.find((role) => role === raw);
  if (found === undefined) {
    throw new Error(`USER_ROLE must be one of: ${ROLES.join(', ')} (got "${raw}")`);
  }
  return found;
}

async function collectInput(): Promise<Input> {
  // ADMIN_* is accepted alongside USER_* so provisioning scripts written
  // against the old create-admin keep working.
  const env = {
    email: process.env.USER_EMAIL ?? process.env.ADMIN_EMAIL,
    full_name: process.env.USER_NAME ?? process.env.ADMIN_NAME,
    password: process.env.USER_PASSWORD ?? process.env.ADMIN_PASSWORD,
    role: roleFromEnv(process.env.USER_ROLE),
    // Absent means "whatever the role implies", matching the API's default.
    is_root: process.env.USER_IS_ROOT,
  };

  // `npm run create-admin` sets this, so the old command keeps its old meaning.
  const forcedRole = roleFromEnv(process.env.FORCE_ROLE);

  const complete =
    env.email !== undefined &&
    env.full_name !== undefined &&
    env.password !== undefined &&
    (forcedRole ?? env.role) !== undefined;

  if (complete) {
    const role = (forcedRole ?? env.role) as Role;
    return {
      email: env.email as string,
      full_name: env.full_name as string,
      password: env.password as string,
      role,
      is_root: env.is_root === undefined ? role === 'root_admin' : env.is_root === 'true',
    };
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      'No TTY available. Set USER_EMAIL, USER_NAME, USER_PASSWORD and USER_ROLE to run ' +
        'non-interactively, or add -it to `docker compose exec`.',
    );
  }

  const full_name = env.full_name ?? (await prompt('Full name: '));
  const email = env.email ?? (await prompt('Email: '));
  const role = forcedRole ?? env.role ?? (await promptRole());

  let is_root = role === 'root_admin';
  if (is_root && env.is_root === undefined && forcedRole === undefined) {
    // The interesting middle case: an administrator who maintains users and the
    // catalogue but may not rewrite what has already been posted. Worth one
    // question, because it cannot be discovered any other way.
    is_root = await confirm(
      'Allow this administrator to edit and delete existing records? [Y/n]: ',
    );
  }
  if (env.is_root !== undefined) is_root = env.is_root === 'true';

  let password = env.password;
  if (password === undefined) {
    for (;;) {
      password = await promptHidden('Password (min 12 characters): ');
      const again = await promptHidden('Repeat password: ');
      if (password === again) break;
      console.log('  Passwords did not match. Try again.');
    }
  }

  return { email, full_name, password, role, is_root };
}

async function main(): Promise<void> {
  const raw = await collectInput();

  // The same schema the application uses, so the CLI cannot create an account
  // the API would have rejected -- including the 12-character minimum. A
  // bootstrap path that skips validation is how the weakest password in a
  // system ends up on its most privileged account.
  const parsed = createUserSchema.safeParse(raw);

  if (!parsed.success) {
    const messages = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid input:\n${messages.join('\n')}`);
  }

  // Through the same service the application uses rather than a second INSERT
  // here. It already applies the is_root default, rejects the permission on an
  // accountant, and translates a duplicate email into a sentence -- and a CLI
  // with its own copy of that logic is a CLI that drifts from the rules the
  // rest of the system enforces.
  const user = await createUser(parsed.data);

  console.log(
    `\nCreated ${user.role} #${user.id} <${user.email}>` +
      (user.role === 'root_admin' ? ` (edit/delete: ${user.is_root ? 'yes' : 'no'})` : ''),
  );
}

try {
  await main();
} catch (err) {
  console.error('\n' + (err instanceof Error ? err.message : String(err)));
  process.exitCode = 1;
} finally {
  await pool.end();
}
