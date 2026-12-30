/**
 * Create the demo database ahead of time (npm run prepare-demo), as part of a host's build step.
 * Creating it when the server starts needs more memory than a free 512 MB instance has.
 */
import { openDb, migrate } from './db';
import { loadQuestionConfig, syncVillages } from './data';
import { seedIfEmpty } from './seed';

if (process.env.DATABASE_URL) throw new Error('prepare-demo is only for the built-in database; unset DATABASE_URL.');
process.env.SEED_DEMO = 'true';

const db = await openDb();
await migrate(db);
await syncVillages(db);
await loadQuestionConfig(db);
const seed = await seedIfEmpty(db);
await db.close();
console.log(seed.seeded === 'demo' ? `Demo database ready: ${seed.surveys} surveys` : 'The database already has data; nothing changed');
process.exit(0);
