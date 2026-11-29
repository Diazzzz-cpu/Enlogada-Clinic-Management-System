// Records when the run started, so the teardown knows which walk-in records the suite is
// responsible for. Walk-in patients are created by reception with no user account, so they carry
// no marker distinguishing them from real data — creation time is the only safe discriminator,
// and it is what keeps a demo dataset seeded beforehand from being swept up.
import fs from 'node:fs';
import path from 'node:path';
import { twoStepSecret } from './helpers/twoStep.js';

export const RUN_STAMP_FILE = path.join(process.cwd(), 'test-results', '.e2e-run-started');

export default async function globalSetup() {
  fs.mkdirSync(path.dirname(RUN_STAMP_FILE), { recursive: true });
  fs.writeFileSync(RUN_STAMP_FILE, new Date().toISOString(), 'utf8');

  // [1.189.0] The seeded patient has seen the portal tour, so specs signing in as her are not met by
  // it. Best effort: a server that is not up yet fails every spec on its own, with a clearer message.
  const api = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
  try {
    const login = await fetch(`${api}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'client@enlogada.com', password: 'Password123!' }),
    });
    const token = (await login.json())?.data?.token;
    if (token) await fetch(`${api}/auth/me/tour-seen`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  } catch {
    // nothing to do
  }

  // [1.198.0] The seeded accounts whose roles ask for a second step are set up before the run (the
  // suite's known secret, or the one already there), so a spec signing in as one is asked for a code
  // rather than walked through setting it up. Best effort, like the tour above.
  for (const email of ['admin@enlogada.com', 'clinicadmin@enlogada.com', 'lab@enlogada.com', 'xray@enlogada.com', 'ultrasound@enlogada.com']) {
    try { twoStepSecret(email); } catch (err) { console.warn(`[e2e] two-step setup for ${email}: ${err.message}`); }
  }
}
