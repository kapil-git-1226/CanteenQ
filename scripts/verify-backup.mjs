import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const project = process.env['CANTEENQ_TEST_PROJECT'];
if (process.env['CANTEENQ_LOAD_DISPOSABLE'] !== '1' || !project || project === 'canteenq') {
  throw new Error(
    'Set CANTEENQ_LOAD_DISPOSABLE=1 and CANTEENQ_TEST_PROJECT to a disposable Compose project.',
  );
}

// Use isolated collections and keep the archive and credentials inside the database container.
const probe = randomUUID().replaceAll('-', '');
const commands = `
    probe="$1"
    source="source_$probe"
    restored="restored_$probe"
    archive=$(mktemp)
    mongo() {
      mongosh --quiet --host 127.0.0.1 --authenticationDatabase admin --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" phase10_backup_probe --eval "$1"
    }
    cleanup() {
      rm -f "$archive"
      mongo "db.getCollection('$source').drop(); db.getCollection('$restored').drop()" >/dev/null
    }
    trap cleanup EXIT
    mongo "db.getCollection('$source').insertOne({_id:'$probe',items:[{qty:2,pricePaise:2500}]})" >/dev/null
    mongodump --host 127.0.0.1 --authenticationDatabase admin --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --db phase10_backup_probe --collection "$source" --archive="$archive" --gzip
    mongorestore --host 127.0.0.1 --authenticationDatabase admin --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --archive="$archive" --gzip --nsInclude="phase10_backup_probe.$source" --nsFrom="phase10_backup_probe.$source" --nsTo="phase10_backup_probe.$restored"
    mongo "const value=db.getCollection('$restored').findOne({_id:'$probe'}); if (value?.items[0]?.qty !== 2 || value?.items[0]?.pricePaise !== 2500) quit(1);"
  `;
execFileSync(
  'docker',
  [
    'compose',
    '-p',
    project,
    'exec',
    '-T',
    'mongodb',
    'sh',
    '-eu',
    '-c',
    commands,
    'backup-probe',
    probe,
  ],
  { stdio: 'inherit' },
);
console.log('MongoDB backup restored the probe document into an independent collection.');
