import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

/**
 * Trusted Administrative Provisioning Script
 * Creates 1 course (CS-304), 1 reviewer, and 2 test students in Supabase Auth + course_memberships.
 * Run with: npx tsx scripts/provision-supabase-users.ts
 */
async function main() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const seedPassword = process.env.SEED_USER_PASSWORD;

  if (!url || !serviceKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.');
    process.exit(1);
  }
  if (!seedPassword || seedPassword.length < 10) {
    console.error('Set SEED_USER_PASSWORD (min 10 chars) in environment to provision test accounts.');
    process.exit(1);
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const accounts = [
    { email: 'ananya.mehta@reviewdesk.edu', fullName: 'Prof. Ananya Mehta', initials: 'AM', role: 'reviewer' as const },
    { email: 'aarav.sharma@student.edu', fullName: 'Aarav Sharma', initials: 'AS', role: 'student' as const },
    { email: 'diya.sen@student.edu', fullName: 'Diya Sen', initials: 'DS', role: 'student' as const },
  ];

  for (const acct of accounts) {
    const { data: created, error } = await admin.auth.admin.createUser({
      email: acct.email,
      password: seedPassword,
      email_confirm: true,
      user_metadata: { full_name: acct.fullName },
    });

    if (error && !error.message.toLowerCase().includes('already')) {
      throw error;
    }

    let userId = created.user?.id;
    if (!userId) {
      const { data: list } = await admin.auth.admin.listUsers();
      userId = list.users.find((u) => u.email?.toLowerCase() === acct.email)?.id;
    }
    if (!userId) throw new Error(`Could not resolve auth user ID for ${acct.email}`);

    const { error: profileErr } = await admin.from('profiles').upsert({
      id: userId,
      email: acct.email,
      full_name: acct.fullName,
      avatar_initials: acct.initials,
      global_role: acct.role,
    });
    if (profileErr) throw profileErr;

    const { error: rpcError } = await admin.rpc('admin_provision_course_member', {
      p_user_email: acct.email,
      p_course_code: 'CS-304',
      p_role: acct.role,
    });
    if (rpcError) throw rpcError;

    console.log(`Provisioned ${acct.role}: ${acct.email}`);
  }

  console.log('Done! Provisioned CS-304 reviewer and two test students.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
