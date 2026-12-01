/* eslint-disable */
// Idempotent MongoDB bootstrap, executed by the one-shot `mongo-init` container via mongosh.
//
//   1. initiate replica set rs0 (advertised member mongodb:27017) unless already initiated
//   2. wait for a writable primary
//   3. create or update one user per service database with readWrite on THAT database only
//
// Safe to re-run: on an existing volume it only waits for the primary and re-applies users
// (so a rotated password in .env takes effect). No public root access: the root user exists only
// for this bootstrap and is never handed to services.

const SERVICES = {
  auth: 'canteenq_auth',
  catalog: 'canteenq_catalog',
  slot: 'canteenq_slots',
  order: 'canteenq_orders',
  payment: 'canteenq_payments',
  analytics: 'canteenq_analytics',
};

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error('missing environment variable ' + name);
  return v;
}

function ensureReplicaSet() {
  let initiated = false;
  try {
    const status = rs.status();
    initiated = status.ok === 1;
  } catch (e) {
    if (e.codeName !== 'NotYetInitialized' && e.code !== 94) throw e;
  }
  if (initiated) {
    print('replica set already initiated');
    return;
  }
  print('initiating replica set rs0');
  const res = rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'mongodb:27017' }] });
  if (res.ok !== 1) throw new Error('rs.initiate failed: ' + JSON.stringify(res));
}

function waitForPrimary(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (db.getSiblingDB('admin').hello().isWritablePrimary) return;
    } catch (e) {
      /* election in progress */
    }
    sleep(500);
  }
  throw new Error('timed out waiting for a writable primary');
}

function ensureUser(svc, dbName) {
  const user = required('MONGO_' + svc.toUpperCase() + '_USER');
  const pwd = required('MONGO_' + svc.toUpperCase() + '_PASSWORD');
  const target = db.getSiblingDB(dbName);
  const roles = [{ role: 'readWrite', db: dbName }];
  if (target.getUser(user)) {
    target.updateUser(user, { pwd: pwd, roles: roles });
    print('updated user ' + user + ' on ' + dbName);
  } else {
    target.createUser({ user: user, pwd: pwd, roles: roles });
    print('created user ' + user + ' on ' + dbName);
  }
}

ensureReplicaSet();
waitForPrimary(60000);
for (const svc of Object.keys(SERVICES)) ensureUser(svc, SERVICES[svc]);
print('mongo bootstrap complete');
