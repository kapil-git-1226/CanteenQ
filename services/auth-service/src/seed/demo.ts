/**
 * Demo accounts for local development: one admin, one staff member (bound to the pilot outlet) and
 * two students. Idempotent: existing accounts are left untouched (passwords are never overwritten).
 * Refuses to run in production. The shared password comes from DEMO_PASSWORD (generated into the
 * git-ignored .env by `npm run env:init`); no credential is hardcoded here.
 */
import { OUTLET_MAIN_ID, passwordSchema, type Role } from '@canteenq/contracts';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ensureIndexes } from '../db/indexes.js';
import { UserModel } from '../models/user.model.js';
import { PasswordService } from '../services/password.service.js';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    MONGODB_URI: z.string().startsWith('mongodb'),
    DEMO_PASSWORD: passwordSchema,
    BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
  })
  .parse(process.env);

if (env.NODE_ENV === 'production') {
  process.stderr.write('seed:demo refuses to run when NODE_ENV=production\n');
  process.exit(1);
}

interface DemoUser {
  name: string;
  email: string;
  role: Role;
  outletId?: string;
  rollNo?: string;
}

export const DEMO_USERS: DemoUser[] = [
  { name: 'Demo Admin', email: 'admin@canteenq.local', role: 'admin' },
  {
    name: 'Demo Kitchen Staff',
    email: 'staff@canteenq.local',
    role: 'staff',
    outletId: OUTLET_MAIN_ID,
  },
  {
    name: 'Demo Student One',
    email: 'student1@canteenq.local',
    role: 'student',
    rollNo: 'DEMO001',
  },
  {
    name: 'Demo Student Two',
    email: 'student2@canteenq.local',
    role: 'student',
    rollNo: 'DEMO002',
  },
];

async function main(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  try {
    await ensureIndexes();
    const passwords = new PasswordService(env.BCRYPT_COST);
    const passwordHash = await passwords.hash(env.DEMO_PASSWORD);
    for (const u of DEMO_USERS) {
      const res = await UserModel.updateOne(
        { email: u.email },
        {
          $setOnInsert: {
            name: u.name,
            email: u.email,
            passwordHash,
            role: u.role,
            outletId: u.outletId ?? null,
            rollNo: u.rollNo ?? null,
            phone: null,
            isBlocked: false,
            noShowCount: 0,
            tokenVersion: 0,
          },
        },
        { upsert: true },
      );
      process.stdout.write(
        `${res.upsertedCount ? 'created' : 'exists '} ${u.role.padEnd(7)} ${u.email}\n`,
      );
    }
    process.stdout.write('seed:demo complete (demo data only)\n');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`seed:demo failed: ${(err as Error).message}\n`);
  process.exit(1);
});
