import { readFileSync } from 'node:fs';
import { registerRequestSchema } from '@canteenq/contracts';
import { connectMongo, disconnectMongo } from '@canteenq/http-common';
import { loadEnv } from '../config/env.js';
import { buildLogger } from '../config/logger.js';
import { ensureIndexes } from '../db/indexes.js';
import { UserModel } from '../models/user.model.js';
import { PasswordService } from '../services/password.service.js';

async function bootstrap() {
  const env = loadEnv();
  const input = registerRequestSchema.parse({
    email: process.argv[2],
    name: process.argv[3],
    password: readFileSync(0, 'utf8').replace(/\r?\n$/, ''),
  });
  if (input.password.length < 16) throw new Error('Use at least 16 characters.');
  const logger = buildLogger(env);
  await connectMongo(env.MONGODB_URI, logger);
  try {
    await ensureIndexes();
    await UserModel.create({
      name: input.name,
      email: input.email,
      role: 'admin',
      passwordHash: await new PasswordService(Math.max(12, env.BCRYPT_COST)).hash(input.password),
    });
    process.stdout.write('Administrator created.\n');
  } finally {
    await disconnectMongo();
  }
}

bootstrap().catch(() => {
  process.stderr.write('Bootstrap failed. Check the arguments and confirm the email is unused.\n');
  process.exitCode = 1;
});
