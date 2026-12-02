import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { MIGRATIONS_DIR } from '../scripts/lib/sqlRunner.js';
import { createTestDatabase } from './helpers/testDatabase.js';

// Migração 0008 (revisão de balanceamento, 2026-12-01): os seeds rodam sempre (upsert), então os números da
// migração e dos seeds têm de ser os mesmos, senão o próximo "npm run db:seed" desfaz a migração (ou o contrário).
// Este teste põe os números ANTIGOS no banco, roda a 0008 e confere que o resultado é igual ao que os seeds gravam.

const MIGRATION_PATH = path.join(MIGRATIONS_DIR, '0008_rebalance_catalog.sql');

// Os números de antes da revisão (o que um banco já em uso tem)
const OLD_ITEM_EFFECTS = {
  'parmesao-curado': { shardDamage: 1 },
  guitarra: { chordDamageMultiplier: 3 },
  'saca-rolhas': { corkBonusPerHit: 0.5, corkMaxBonus: 1.5 },
  'estrela-guia': { starDamage: 2.5 },
  'pomba-da-paz': { doveDamage: 2 },
  aureola: { haloDamage: 1 }
};
const OLD_BOSS_HEALTH = {
  'cinquecento-turbo': 60,
  'chimpanzini-bananini': 60,
  'brr-brr-patapim': 66,
  'nonna-lasagnona': 72,
  'ballerina-cappuccina': 84,
  'cappuccino-assassino': 84,
  'bombardiro-crocodilo': 90,
  'tralalero-tralala': 135
};

let pglite;
let db;

const readCatalog = async () => {
  const items = await db.query('select id, effect from public.items order by id', []);
  const bosses = await db.query('select id, health from public.bosses order by id', []);
  return { items: items.rows, bosses: bosses.rows };
};

before(async () => {
  ({ pglite, db } = await createTestDatabase());
});

after(async () => {
  await pglite.close();
});

describe('migração 0008: rebalanceamento do catálogo', () => {
  test('aplicada sobre os números antigos, deixa o catálogo igual ao dos seeds', async () => {
    const fromSeeds = await readCatalog();

    for (const [id, effect] of Object.entries(OLD_ITEM_EFFECTS)) {
      await db.query('update public.items set effect = effect || $2::jsonb where id = $1', [id, JSON.stringify(effect)]);
    }
    for (const [id, health] of Object.entries(OLD_BOSS_HEALTH)) {
      await db.query('update public.bosses set health = $2 where id = $1', [id, health]);
    }
    assert.notDeepEqual(await readCatalog(), fromSeeds, 'os números antigos estão no banco');

    await db.query(await readFile(MIGRATION_PATH, 'utf8'));

    assert.deepEqual(await readCatalog(), fromSeeds);
  });

  test('os chefes têm a vida nova (luta sem itens de 45 a 90 s)', async () => {
    const { bosses } = await readCatalog();
    assert.deepEqual(Object.fromEntries(bosses.map((boss) => [boss.id, boss.health])), {
      'ballerina-cappuccina': 120,
      'bombardiro-crocodilo': 200,
      'brr-brr-patapim': 160,
      'cappuccino-assassino': 190,
      'chimpanzini-bananini': 150,
      'cinquecento-turbo': 150,
      'nonna-lasagnona': 160,
      'tralalero-tralala': 230
    });
  });

  test('rodar a 0008 de novo não muda nada (pode ser reaplicada)', async () => {
    const before = await readCatalog();
    await db.query(await readFile(MIGRATION_PATH, 'utf8'));
    assert.deepEqual(await readCatalog(), before);
  });
});
