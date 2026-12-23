// Usage: REVIEWER_EMAIL=reviewer@example.com REVIEWER_PASSWORD=<12+ characters> node scripts/create-reviewer.ts
// Creates a plain user (no admin rights) through Better Auth's own sign-up, for Google's OAuth review.
import 'dotenv/config';
import { Pool } from 'pg';
import { betterAuth } from 'better-auth';

const email = process.env.REVIEWER_EMAIL?.trim();
const password = process.env.REVIEWER_PASSWORD;

if (!email || !email.includes('@')) {
  console.error('Set REVIEWER_EMAIL to the reviewer\'s email address.');
  process.exit(1);
}
if (!password || password.length < 12) {
  console.error('Set REVIEWER_PASSWORD to at least 12 characters.');
  process.exit(1);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });

const auth = betterAuth({
  database: pool,
  baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:5173',
  secret: process.env.BETTER_AUTH_SECRET,
  emailAndPassword: { enabled: true, minPasswordLength: 12, requireEmailVerification: false },
});

async function createReviewer(reviewerEmail: string, reviewerPassword: string): Promise<void> {
  const existing = await pool.query('SELECT id FROM "user" WHERE email = $1', [reviewerEmail]);
  if ((existing.rowCount ?? 0) > 0) {
    console.log(`Reviewer account ${reviewerEmail} already exists. Nothing to do.`);
    return;
  }
  const result = await auth.api.signUpEmail({ body: { email: reviewerEmail, password: reviewerPassword, name: 'Google Reviewer' } });
  if (!result.user) throw new Error('sign_up_returned_no_user');
  console.log(`Reviewer account created: ${reviewerEmail}. They can sign in at the app URL now.`);
}

try {
  await createReviewer(email, password);
} catch (error) {
  console.error(`The reviewer account wasn't created (${error instanceof Error ? error.name : 'unknown error'}). Check DATABASE_URL and the auth settings.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
