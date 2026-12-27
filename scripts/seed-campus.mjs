#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const gateway = 'http://127.0.0.1:4000/api/v1';
const credentialsPath = '.secrets/campus-staff.json';

const canteens = [
  {
    outletId: 'tower-mess',
    name: 'Tower Mess',
    location: 'Tower Mess',
    dishes: [
      'Masala Dosa',
      'Idli Sambar (2 pc)',
      'Veg Thali',
      'Rajma Chawal',
      'Egg Curry + Rice',
      'Chicken Curry + Rice',
      'Dal Makhani',
      'Masala Chai',
    ],
  },
  {
    outletId: 'd-cafe',
    name: 'D Cafe',
    location: 'D Cafe',
    dishes: [
      'Poha',
      'Aloo Paratha',
      'Chole Kulche',
      'Veg Sandwich',
      'Samosa (2 pc)',
      'Vada Pav',
      'Filter Coffee',
      'Lemon Soda',
    ],
  },
  {
    outletId: 'sketch-cafe',
    name: 'Sketch Cafe',
    location: 'Sketch Cafe',
    dishes: [
      'Upma',
      'Veg Biryani',
      'Paneer Butter Masala + Rice',
      'Matar Paneer',
      'Dal Tadka',
      'Pav Bhaji',
      'Chicken Roll',
      'Lassi',
      'Mango Lassi',
    ],
  },
];

async function request(method, path, token, body, expected = [200]) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await fetch(`${gateway}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (expected.includes(response.status)) return response.json();
    if (response.status === 429 && attempt < 5) {
      await delay(2_000 * (attempt + 1));
      continue;
    }
    throw new Error(`${method} ${path} returned HTTP ${response.status}`);
  }
}

async function login(email, password) {
  return (await request('POST', '/auth/login', null, { email, password })).data;
}

function loadCredentials() {
  if (!existsSync(credentialsPath)) {
    mkdirSync('.secrets', { recursive: true });
    const accounts = Object.fromEntries(
      canteens.map(({ outletId }) => [
        outletId,
        {
          email: `${outletId}@canteenq.local`,
          password: `Cq7!${randomBytes(18).toString('base64url')}`,
        },
      ]),
    );
    writeFileSync(credentialsPath, JSON.stringify(accounts, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  }
  return JSON.parse(readFileSync(credentialsPath, 'utf8'));
}

async function generatePickupTimes(outletId, token) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await request(
      'GET',
      `/outlets/${outletId}/slot-config`,
      token,
      null,
      [200, 404],
    );
    if (response.success) {
      await request('POST', `/outlets/${outletId}/slots/generate`, token, { days: 2 }, [200, 201]);
      return;
    }
    await delay(1_000);
  }
  throw new Error(`Pickup configuration did not arrive for ${outletId}`);
}

async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('This script provisions the local stack.');
  if (!process.env.DEMO_PASSWORD)
    throw new Error('Run the demo seed and check DEMO_PASSWORD in .env.');
  const admin = await login('admin@canteenq.local', process.env.DEMO_PASSWORD);
  const source = await request('GET', '/outlets/main-canteen/menu?limit=100', admin.accessToken);
  const dishes = new Map(source.data.map((item) => [item.name, item]));

  for (const { dishes: names } of canteens) {
    for (const name of names) {
      if (!dishes.get(name)?.imageUrl?.startsWith('/menu-photos/'))
        throw new Error(`Missing demo photo for ${name}. Run npm run seed:demo first.`);
    }
  }

  const accounts = loadCredentials();
  for (const { dishes: names, ...outlet } of canteens) {
    const { outletId, name } = outlet;
    await request(
      'POST',
      '/outlets',
      admin.accessToken,
      {
        ...outlet,
        openTime: '08:00',
        closeTime: '20:00',
      },
      [201, 409],
    );
    const menuPath = `/outlets/${outletId}/menu?limit=100`;
    const existing = new Set(
      (await request('GET', menuPath, admin.accessToken)).data.map((item) => item.name),
    );
    for (const dish of names) {
      if (existing.has(dish)) continue;
      const {
        name,
        description,
        category,
        imageUrl,
        pricePaise,
        isVeg,
        prepTimeMins,
        dailyStockLimit,
      } = dishes.get(dish);
      await request(
        'POST',
        '/menu',
        admin.accessToken,
        {
          outletId,
          name,
          description,
          category,
          imageUrl,
          pricePaise,
          isVeg,
          prepTimeMins,
          dailyStockLimit,
        },
        [201],
      );
    }

    const account = accounts[outletId];
    await request(
      'POST',
      '/admin/staff',
      admin.accessToken,
      { name, outletId, ...account },
      [201, 409],
    );
    const session = await login(account.email, account.password);
    if (session.user.role !== 'staff' || session.user.outletId !== outletId) {
      throw new Error(`Staff account scope does not match ${outletId}`);
    }
    await request('GET', `/staff/orders?outletId=${outletId}`, session.accessToken);
    const other = canteens.find((canteen) => canteen.outletId !== outletId);
    const blocked = await request(
      'GET',
      `/staff/orders?outletId=${other.outletId}`,
      session.accessToken,
      null,
      [403],
    );
    if (blocked.success !== false)
      throw new Error(`Unexpected cross-outlet response for ${outletId}`);
    await generatePickupTimes(outletId, admin.accessToken);
    console.log(`${name}: ${names.length} starter dishes, staff login and pickup times verified.`);
  }
  console.log(`Staff credentials saved to ${credentialsPath}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
