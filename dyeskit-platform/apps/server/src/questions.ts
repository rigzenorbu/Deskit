/**
 * Questions added in the app, and which questions each village asks (More → Questions).
 * Admins and supervisors (the manageVillages right) can do both.
 *
 *   GET   /api/questions                       the added questions (archived too) and the village settings
 *   POST  /api/questions                       add a question; asked in every village, or only the ones given
 *   PATCH /api/questions/:id                   change an added question's wording, answers or points; remove / bring back
 *   PATCH /api/question-settings               turn questions on or off for one or more villages
 *
 * Built-in questions can only be turned on or off: their wording and points stay fixed so earlier
 * surveys keep their meaning. Every change rescores the surveys it affects.
 *
 * Admins change every village and every added question. Supervisors only the villages assigned to
 * them: they turn questions on or off there, add questions asked only there, and change or remove
 * the questions they added themselves.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ALWAYS_ASKED, CUSTOM_TYPES, DIMENSIONS, ITEMS, SECTIONS, isBuiltIn, questionConfig,
  type CustomQuestion, type DimensionId, type Option,
} from '@dyeskit/core';
import { audit, type Db, type Queryable } from './db';
import { questionScopeOf, rightsOf, type SessionUser } from './auth';
import { loadQuestionConfig, rescoreVillages } from './data';

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

interface QuestionInput {
  section?: string; q?: string; help?: string; type?: string; unit?: string;
  options?: { v?: string; label?: string; points?: number | null; neutral?: boolean }[];
  /** the dimension it scores in; null/empty = not scored */
  dim?: string | null;
  archived?: boolean;
}

/** Check what was sent and turn it into a stored definition. `before` is the current one, when editing. */
export function cleanQuestion(id: string, b: QuestionInput, before?: CustomQuestion): CustomQuestion {
  const section = String(b.section ?? before?.section ?? '');
  if (!SECTIONS.some(s => s.id === section)) throw fail(400, 'Choose the part of the survey the question belongs to.');
  const q = String(b.q ?? before?.q ?? '').trim();
  if (q.length < 3 || q.length > 300) throw fail(400, 'Write the question (3 to 300 characters).');
  const type = String(b.type ?? before?.type ?? '') as CustomQuestion['type'];
  if (!CUSTOM_TYPES.some(t => t.id === type)) throw fail(400, 'Choose the kind of answer.');
  if (before && before.type !== type) throw fail(400, 'The kind of answer cannot be changed once a question exists — add a new question instead.');
  const help = String(b.help ?? before?.help ?? '').trim().slice(0, 300);
  const dimRaw = b.dim === undefined ? before?.dim : b.dim;
  const dim = dimRaw ? String(dimRaw) as DimensionId : undefined;
  if (dim && !DIMENSIONS.some(d => d.id === dim)) throw fail(400, 'Unknown dimension.');
  if (dim && type !== 'single') throw fail(400, 'Only "choose one" questions can count toward the score.');

  let options: Option[] | undefined;
  if (type === 'single' || type === 'multi') {
    const given = b.options ?? before?.options ?? [];
    const used = new Set<string>();
    // a stored value that reads well in the export (like the built-in "yes", "daily_wage"), made
    // from the label; it never changes afterwards, even if the label is reworded
    const taken = new Set([...(before?.options ?? []).map(o => o.v), ...given.map(o => o.v).filter((v): v is string => !!v)]);
    const valueFor = (label: string) => {
      const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'option';
      let v = base;
      for (let n = 2; taken.has(v) || v === 'DK' || v === 'PNA'; n++) v = `${base}_${n}`;
      taken.add(v);
      return v;
    };
    options = given.map(o => {
      const label = String(o.label ?? '').trim();
      if (!label || label.length > 120) throw fail(400, 'Every answer option needs a short label.');
      const neutral = !!o.neutral;
      // existing options keep their stored value; new ones get one made from the label
      const v = o.v && before?.options?.some(x => x.v === o.v) ? o.v : neutral ? 'DK' : valueFor(label);
      if (used.has(v)) throw fail(400, neutral ? 'Only one "Don’t know" answer is allowed.' : 'Two answer options are the same.');
      used.add(v);
      const out: Option = { v, label };
      if (neutral) out.neutral = true;
      else if (dim) {
        const p = Number(o.points);
        if (o.points === null || o.points === undefined || !Number.isInteger(p) || p < 0 || p > 100) {
          throw fail(400, `Give "${label}" points from 0 to 100 (whole numbers), or turn scoring off.`);
        }
        out.points = p;
      }
      return out;
    });
    if (options.filter(o => !o.neutral).length < 2) throw fail(400, 'Give at least two answer options.');
    if (options.length > 20) throw fail(400, 'At most 20 answer options.');
    if (new Set(options.map(o => o.label.toLowerCase())).size !== options.length) throw fail(400, 'Two answer options have the same label.');
  }
  return {
    id, section, q, type,
    ...(help ? { help } : {}),
    ...(options ? { options } : {}),
    ...(dim ? { dim } : {}),
    ...(type === 'number' && String(b.unit ?? before?.unit ?? '').trim() ? { unit: String(b.unit ?? before?.unit).trim().slice(0, 30) } : {}),
    ...((b.archived ?? before?.archived) ? { archived: true } : {}),
  };
}

/** How many surveys chose an answer option (a removed option must not leave answers without a meaning). */
async function optionUses(db: Queryable, itemId: string, v: string) {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM answers WHERE item_id = $1 AND (value = to_jsonb($2::text) OR (jsonb_typeof(value) = 'array' AND value ? $2))`,
    [itemId, v]);
  return rows[0].n;
}

export function questionRoutes(app: FastifyInstance, db: Db, signedIn: (req: FastifyRequest) => SessionUser) {
  const manager = (req: FastifyRequest) => {
    const u = signedIn(req);
    if (!rightsOf(u).manageVillages) throw fail(403, 'Only admins and supervisors can change the questions.');
    return u;
  };
  /** the villages the user may change (null = every village); a supervisor with none cannot change any */
  const villagesOf = async (u: SessionUser) => {
    const scope = await questionScopeOf(db, u);
    if (scope && !scope.length) throw fail(403, 'No villages are assigned to you yet. Ask an admin to assign your villages in Users & approvals.');
    return scope;
  };

  app.get('/api/questions', async req => {
    const u = manager(req);
    const cfg = questionConfig();
    const scope = await questionScopeOf(db, u);
    const mine = (await db.query<{ id: string }>('SELECT id FROM custom_questions WHERE created_by = $1', [u.id])).rows.map(r => r.id);
    const answered = (await db.query<{ item_id: string; n: number }>(
      `SELECT a.item_id, count(*)::int AS n FROM answers a JOIN submissions s ON s.id = a.submission_id
       WHERE s.deleted_at IS NULL AND a.item_id = ANY($1) GROUP BY a.item_id`, [cfg.custom.map(c => c.id)])).rows;
    return {
      ...cfg, answered: Object.fromEntries(answered.map(r => [r.item_id, r.n])), alwaysAsked: [...ALWAYS_ASKED],
      // what this person may change: villages (null = all) and added questions
      villages: scope, editable: scope ? mine : cfg.custom.map(c => c.id),
    };
  });

  app.post('/api/questions', async req => {
    const u = manager(req);
    const b = (req.body ?? {}) as QuestionInput & { villageIds?: number[] | null };
    const scope = await villagesOf(u);
    // a supervisor's question is asked only in their villages ("every village" means every one of theirs)
    const villageIds = Array.isArray(b.villageIds) ? [...new Set(b.villageIds.map(Number).filter(Boolean))] : scope;
    if (scope && villageIds!.some(v => !scope.includes(v))) throw fail(403, 'You can only add questions for the villages assigned to you.');
    const result = await db.tx(async q => {
      const n = (await q.query<{ n: number }>("SELECT COALESCE(max(substring(id from 2)::int), 0) + 1 AS n FROM custom_questions")).rows[0].n;
      const def = cleanQuestion(`X${n}`, { ...b, archived: false });
      await q.query('INSERT INTO custom_questions (id, def, created_by, only_chosen) VALUES ($1, $2, $3, $4)', [def.id, JSON.stringify(def), u.id, !!villageIds]);
      // only in some villages: turned off everywhere else
      if (villageIds) {
        await q.query(`INSERT INTO question_off (village_id, item_id) SELECT id, $1 FROM villages WHERE NOT (id = ANY($2)) ON CONFLICT DO NOTHING`, [def.id, villageIds]);
      }
      await audit(q, u, 'add_question', 'question', def.id, { q: def.q, section: def.section, scored: !!def.dim, villages: villageIds ? villageIds.length : 'all' });
      return def;
    });
    await loadQuestionConfig(db);
    return { ok: true, question: result };
  });

  app.patch('/api/questions/:id', async req => {
    const u = manager(req);
    const id = (req.params as { id: string }).id;
    const row = (await db.query<{ def: CustomQuestion; created_by: number | null }>('SELECT def, created_by FROM custom_questions WHERE id=$1', [id])).rows[0];
    if (!row) throw fail(isBuiltIn(id) ? 400 : 404, isBuiltIn(id) ? 'Built-in questions can only be turned on or off for villages.' : 'Question not found.');
    // a question may be asked in other regions too, so supervisors change only the ones they added
    if (u.role !== 'admin' && row.created_by !== u.id) throw fail(403, 'Only an admin or the person who added this question can change it. You can still turn it off for your villages.');
    const before = row.def;
    const def = cleanQuestion(id, (req.body ?? {}) as QuestionInput, before);
    for (const o of before.options ?? []) {
      if (def.options?.some(x => x.v === o.v)) continue;
      const n = await optionUses(db, id, o.v);
      if (n) throw fail(409, `${n} survey${n === 1 ? '' : 's'} chose “${o.label}”, so it cannot be removed. Change its wording instead.`);
    }
    await db.query('UPDATE custom_questions SET def=$1, updated_at=now() WHERE id=$2', [JSON.stringify(def), id]);
    await loadQuestionConfig(db);
    // scores only move if the question is (or was) scored
    const rescored = before.dim || def.dim ? await rescoreVillages(db, null) : 0;
    await audit(db, u, def.archived && !before.archived ? 'remove_question' : !def.archived && before.archived ? 'restore_question' : 'edit_question',
      'question', id, { q: def.q, scored: !!def.dim, rescored });
    return { ok: true, question: def, rescored };
  });

  /** items: question id → true (ask) / false (do not ask), applied to every village in villageIds. */
  app.patch('/api/question-settings', async req => {
    const u = manager(req);
    const b = (req.body ?? {}) as { villageIds?: number[]; items?: Record<string, boolean> };
    const villageIds = [...new Set((Array.isArray(b.villageIds) ? b.villageIds : []).map(Number).filter(Boolean))];
    if (!villageIds.length) throw fail(400, 'Choose at least one village.');
    const scope = await villagesOf(u);
    if (scope && villageIds.some(v => !scope.includes(v))) throw fail(403, 'Some of these villages are not assigned to you.');
    const items = Object.entries(b.items ?? {});
    for (const [id] of items) {
      if (!ITEMS[id]) throw fail(400, `Unknown question ${id}.`);
      if (ALWAYS_ASKED.has(id)) throw fail(400, `${id} is always asked — it is needed for household codes and filters.`);
    }
    await db.tx(async q => {
      for (const [id, on] of items) {
        if (on) await q.query('DELETE FROM question_off WHERE item_id=$1 AND village_id = ANY($2)', [id, villageIds]);
        else await q.query(`INSERT INTO question_off (village_id, item_id) SELECT v, $1 FROM unnest($2::int[]) AS v ON CONFLICT DO NOTHING`, [id, villageIds]);
      }
      await audit(q, u, 'question_settings', 'villages', villageIds.length === 1 ? villageIds[0] : null, {
        villages: villageIds.length, on: items.filter(([, on]) => on).map(([id]) => id), off: items.filter(([, on]) => !on).map(([id]) => id),
      });
    });
    await loadQuestionConfig(db);
    const rescored = await rescoreVillages(db, villageIds);
    return { ok: true, rescored };
  });
}