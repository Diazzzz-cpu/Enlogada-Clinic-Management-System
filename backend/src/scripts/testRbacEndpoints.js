const http = require('http');

const makeRequest = (path, method = 'GET', data = null, token = null) => {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port: 5000,
      path,
      method,
      headers: {
        'Content-Type': 'application/json'
      }
    };

    if (token) {
      options.headers['Authorization'] = `Bearer ${token}`;
    }

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (_e) {
          resolve({ status: res.statusCode, raw: body });
        }
      });
    });

    req.on('error', reject);
    if (data) {
      req.write(JSON.stringify(data));
    }
    req.end();
  });
};

const runTests = async () => {
  console.log('--- TESTING HEALTH & AUTH ENDPOINTS ---');
  const health = await makeRequest('/health');
  console.log('Health Check Status:', health.status);

  // Test Login as SuperAdmin
  const adminLogin = await makeRequest('/api/auth/login', 'POST', {
    email: 'admin@enlogada.com',
    password: 'Password123!'
  });
  console.log('SuperAdmin Login Status:', adminLogin.status);
  console.log('SuperAdmin Roles:', adminLogin.data?.data?.user?.roles);
  console.log('SuperAdmin Permissions Count:', adminLogin.data?.data?.user?.permissions?.length);

  // [1.198.0] SuperAdmin signs in with a second step: the code from the seeded account's secret,
  // which e2eTwoStep.js gives for a fixture address only.
  let adminToken = adminLogin.data?.data?.token;
  const ticket = adminLogin.data?.data?.twoStep?.ticket;
  if (!adminToken && ticket) {
    const { execFileSync } = require('child_process');
    const path = require('path');
    const { totp } = require('../utils/totp');
    const out = execFileSync(process.execPath, [path.join(__dirname, 'e2eTwoStep.js'), '--email=admin@enlogada.com'], { encoding: 'utf8' });
    const secret = JSON.parse(out.trim().split('\n').pop())['admin@enlogada.com'];
    let verified = await makeRequest('/api/auth/two-step/verify', 'POST', { ticket, code: totp(secret) });
    // [1.200.0] A code works once: if this step was spent already, the next one.
    if (verified.data?.details?.codeUsed) {
      await new Promise((resolve) => setTimeout(resolve, 30000 - (Date.now() % 30000) + 300));
      verified = await makeRequest('/api/auth/two-step/verify', 'POST', { ticket, code: totp(secret) });
    }
    console.log('SuperAdmin Two-Step Status:', verified.status);
    adminToken = verified.data?.data?.token;
  }

  // Test Login as Client
  const clientLogin = await makeRequest('/api/auth/login', 'POST', {
    email: 'client@enlogada.com',
    password: 'Password123!'
  });
  console.log('Client Login Status:', clientLogin.status);
  console.log('Client Roles:', clientLogin.data?.data?.user?.roles);
  console.log('Client Permissions:', clientLogin.data?.data?.user?.permissions);

  if (adminToken) {
    console.log('\n--- TESTING DYNAMIC RBAC MATRIX ENDPOINT ---');
    const rbacMatrix = await makeRequest('/api/rbac/matrix', 'GET', null, adminToken);
    console.log('RBAC Matrix Status:', rbacMatrix.status);
    console.log('Roles Count:', rbacMatrix.data?.data?.roles?.length);
    console.log('Permissions Count:', rbacMatrix.data?.data?.permissions?.length);
  }
};

runTests().catch(console.error);
