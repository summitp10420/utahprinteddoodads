// Migration, RLS and function tests. Run: npm test (in supabase/).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { ANON, SERVICE, admin, as, freshDb, rejects, user } from './harness.mjs';

let db;
const ids = {};

// Direct-connection helper (postgres, no JWT) for building fixtures.
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

async function makeCustomerData(label) {
  const u = await one(`insert into auth.users (is_anonymous) values (true) returning id`);
  const c = await one(`select id from customers where auth_user_id = $1`, [u.id]);
  const up = await one(
    `insert into uploads (customer_id, storage_path, original_filename, file_type, size_bytes)
     values ($1, $2, 'part.stl', 'stl', 1234) returning id`,
    [c.id, `${c.id}/${label}/original.stl`]);
  const fr = await one(`insert into filter_results (upload_id, outcome, filter_version) values ($1, 'warn', '1.0.0') returning id`, [up.id]);
  const ff = await one(
    `insert into filter_findings (filter_result_id, code, severity, message, requires_acceptance)
     values ($1, 'thin_walls', 'warn', 'thin', true) returning id`, [fr.id]);
  const mat = await one(`select id from materials where color_name = 'Black'`);
  const spec = await one(
    `insert into spec_selections (upload_id, material_id, layer_preset, infill_pct, wall_count, spec_hash)
     values ($1, $2, 'standard_020', 15, 2, 'h1') returning id`, [up.id, mat.id]);
  const sr = await one(
    `insert into slice_results (upload_id, spec_selection_id, printer_model, status, grams_total, print_time_s, sliced_3mf_path)
     values ($1, $2, 'X2D', 'succeeded', 3.66, 828, $3) returning id`, [up.id, spec.id, `${up.id}/x.3mf`]);
  const qt = await one(
    `insert into quotes (customer_id, upload_id, spec_selection_id, slice_result_id, subtotal_cents, total_cents,
                         rates_snapshot, expires_at)
     values ($1, $2, $3, $4, 851, 1000, '{}', now() + interval '7 days') returning id`, [c.id, up.id, spec.id, sr.id]);
  const ord = await one(
    `insert into orders (customer_id, quote_id, terms_version, terms_accepted_at) values ($1, $2, '0.1', now())
     returning id, order_number`, [c.id, qt.id]);
  await db.query(`insert into storage.objects (bucket_id, name) values ('uploads', $1)`, [`${c.id}/${up.id}/original.stl`]);
  await db.query(`insert into storage.objects (bucket_id, name) values ('sliced', $1)`, [`${up.id}/${sr.id}.3mf`]);
  return { uid: u.id, customer: c.id, upload: up.id, finding: ff.id, spec: spec.id, slice: sr.id, quote: qt.id,
           order: ord.id, orderNumber: ord.order_number, material: mat.id };
}

before(async () => {
  db = await freshDb();
  ids.a = await makeCustomerData('a');
  ids.b = await makeCustomerData('b');
  ids.admin = (await one(`insert into auth.users (email, raw_app_meta_data) values ('owner@example.com', '{"role":"admin"}') returning id`)).id;
});

describe('schema', () => {
  test('every public table has RLS enabled', async () => {
    const r = await db.query(`select tablename from pg_tables where schemaname = 'public' and not rowsecurity`);
    assert.deepEqual(r.rows, []);
  });

  test('seed is idempotent', async () => {
    const count = async () => (await one(`select (select count(*) from slicer_profiles) + (select count(*) from config)
                                           + (select count(*) from materials) + (select count(*) from printers) as n`)).n;
    const before = await count();
    await db.exec(readFileSync(join(import.meta.dirname, '..', 'seed.sql'), 'utf8'));
    assert.equal(await count(), before);
  });

  test('auth user creates a customer; email upgrade syncs lowercased', async () => {
    const u = await one(`insert into auth.users (is_anonymous) values (true) returning id`);
    assert.equal((await one(`select is_anonymous from customers where auth_user_id = $1`, [u.id])).is_anonymous, true);
    await db.query(`update auth.users set email = 'Pat@Example.com', is_anonymous = false where id = $1`, [u.id]);
    const c = await one(`select email, is_anonymous from customers where auth_user_id = $1`, [u.id]);
    assert.deepEqual(c, { email: 'pat@example.com', is_anonymous: false });
  });

  test('order numbers look like UPD-1001', () => {
    assert.match(ids.a.orderNumber, /^UPD-\d{4,}$/);
  });

  test('a succeeded slice must have grams and time (KB-4)', async () => {
    const msg = await rejects(db.query(
      `insert into slice_results (upload_id, spec_selection_id, printer_model, status, grams_total, print_time_s)
       values ($1, $2, 'X2D', 'succeeded', 0, 828)`, [ids.a.upload, ids.a.spec]));
    assert.match(msg, /slice_succeeded_has_numbers/);
  });
});

describe('anonymous visitor (anon role)', () => {
  test('sees in-stock materials and terms, nothing private', async () => {
    await db.query(`insert into materials (type, brand_line, color_name, color_hex, density_g_cm3, cost_per_g_cents, in_stock)
                    values ('PETG', 'Test PETG', 'Red', '#FF0000', 1.27, 2.5, false)`);
    await as(db, ANON, async (q) => {
      const mats = await q(`select color_name from materials order by display_order, color_name`);
      assert.deepEqual(mats.map((m) => m.color_name), ['Black', 'White']);
      assert.equal((await q(`select count(*)::int n from terms_versions`))[0].n, 1);
    });
    for (const t of ['customers', 'uploads', 'orders', 'config', 'quotes', 'stripe_events']) {
      await rejects(as(db, ANON, (q) => q(`select * from ${t}`)));
    }
  });

  test('can read public config, pickup city and worker status only', async () => {
    await as(db, ANON, async (q) => {
      const cfg = Object.fromEntries((await q(`select key, value from public_config()`)).map((r) => [r.key, r.value]));
      assert.equal(cfg['filter.max_file_mb'], 100);
      assert.equal(cfg.order_minimum_cents, 1000);
      assert.equal(cfg.markup, undefined, 'markup must not be public');
      assert.deepEqual(await q(`select name, city, state from pickup_locations()`),
                       [{ name: 'Home shop', city: 'Salt Lake City', state: 'UT' }]);
      assert.equal((await q(`select worker_online() as on`))[0].on, false);
    });
    await rejects(as(db, ANON, (q) => q(`select claim_worker_task('w1')`)));
    await rejects(as(db, ANON, (q) => q(`select config_value('markup')`)));
  });
});

describe('materials catalog', () => {
  test('customers see only in-stock, not retired, verified materials', async () => {
    const mk = (name, extra) => db.query(
      `insert into materials (type, brand_line, color_name, color_hex, density_g_cm3, cost_per_g_cents, in_stock, verified_at, retired)
       values ('PLA', 'Cat Test', $1, '#123456', 1.24, 2, $2, $3, $4)`, [name, extra.in_stock, extra.verified_at, extra.retired]);
    await mk('Visible', { in_stock: true, verified_at: new Date(), retired: false });
    await mk('Unverified', { in_stock: true, verified_at: null, retired: false });
    await mk('Retired', { in_stock: true, verified_at: new Date(), retired: true });
    await mk('OutOfStock', { in_stock: false, verified_at: new Date(), retired: false });
    const seen = await as(db, ANON, (q) => q(`select color_name from materials where brand_line = 'Cat Test'`));
    assert.deepEqual(seen.map((r) => r.color_name), ['Visible']);
    const adminSees = await as(db, admin(ids.admin), (q) => q(`select count(*)::int n from materials where brand_line = 'Cat Test'`));
    assert.equal(adminSees[0].n, 4);
    await db.query(`delete from materials where brand_line = 'Cat Test'`);
  });

  test('filament profile list is admin-only', async () => {
    await db.query(`insert into filament_profiles_available (printer_model, name, filament_type) values ('X2D', 'Test PETG @BBL X2D', 'PETG')`);
    assert.equal((await as(db, admin(ids.admin), (q) => q(`select count(*)::int n from filament_profiles_available`)))[0].n, 1);
    assert.equal((await as(db, user(ids.a.uid), (q) => q(`select count(*)::int n from filament_profiles_available`)))[0].n, 0);
    await rejects(as(db, ANON, (q) => q(`select * from filament_profiles_available`)));
  });

  test('verify tasks need a material; other tasks need an upload', async () => {
    const m = await one(`select id from materials limit 1`);
    await db.query(`insert into worker_tasks (kind, material_id) values ('verify_material', $1)`, [m.id]);
    await rejects(db.query(`insert into worker_tasks (kind) values ('verify_material')`));
    await rejects(db.query(`insert into worker_tasks (kind, material_id) values ('slice', $1)`, [m.id]));
    await db.query(`delete from worker_tasks where material_id = $1`, [m.id]);
  });
});

describe('customer isolation', () => {
  const A = () => user(ids.a.uid);

  test('sees own rows, never the other customer\'s', async () => {
    await as(db, A(), async (q) => {
      const own = (t) => q(`select id from ${t}`).then((r) => r.map((x) => x.id));
      assert.deepEqual(await own('customers'), [ids.a.customer]);
      assert.deepEqual(await own('uploads'), [ids.a.upload]);
      assert.deepEqual(await own('spec_selections'), [ids.a.spec]);
      assert.deepEqual(await own('filter_findings'), [ids.a.finding]);
      assert.deepEqual(await own('slice_results'), [ids.a.slice]);
      assert.deepEqual(await own('quotes'), [ids.a.quote]);
      assert.deepEqual(await own('orders'), [ids.a.order]);
      assert.equal((await q(`select count(*)::int n from order_status_history`))[0].n, 1);
      assert.equal((await q(`select count(*)::int n from uploads where id = $1`, [ids.b.upload]))[0].n, 0);
    });
  });

  test('admin-only and server-only tables return nothing or are denied', async () => {
    await as(db, A(), async (q) => {
      for (const t of ['admin_notes', 'locations', 'printers', 'slicer_profiles', 'print_jobs', 'config',
                       'worker_tasks', 'worker_heartbeats', 'audit_log']) {
        assert.equal((await q(`select count(*)::int n from ${t}`))[0].n, 0, t);
      }
    });
    await rejects(as(db, A(), (q) => q(`select * from stripe_events`)));
  });

  test('cannot see where the sliced file is stored', async () => {
    const msg = await rejects(as(db, A(), (q) => q(`select sliced_3mf_path from slice_results`)));
    assert.match(msg, /permission denied/);
    await as(db, A(), async (q) => {
      assert.equal((await q(`select grams_total from slice_results`))[0].grams_total, '3.66');
    });
  });

  test('cannot create uploads, quotes or orders directly', async () => {
    await rejects(as(db, A(), (q) => q(
      `insert into uploads (customer_id, storage_path, original_filename, file_type, size_bytes)
       values ($1, 'x', 'x.stl', 'stl', 1)`, [ids.a.customer])));
    // No customer update policy: the update matches no rows rather than raising.
    assert.equal((await as(db, A(), (q) => q(`update quotes set total_cents = 1 where id = $1 returning id`, [ids.a.quote]))).length, 0);
    assert.match(await rejects(as(db, A(), (q) => q(`delete from orders where id = $1`, [ids.a.order]))), /permission denied/);
  });

  test('can update only name and phone on own customer row', async () => {
    await as(db, A(), async (q) => {
      await q(`update customers set name = 'Pat', phone = '555' where id = $1`, [ids.a.customer]);
      assert.equal((await q(`update customers set name = 'X' where id = $1 returning id`, [ids.b.customer])).length, 0);
    });
    await rejects(as(db, A(), (q) => q(`update customers set stripe_customer_id = 'cus_x' where id = $1`, [ids.a.customer])));
    await rejects(as(db, A(), (q) => q(`update customers set email = 'a@b.c' where id = $1`, [ids.a.customer])));
  });

  test('spec selections: insert on own upload only, immutable, no clean supports', async () => {
    const ins = (upload, extra = '') => as(db, A(), (q) => q(
      `insert into spec_selections (upload_id, material_id, layer_preset, infill_pct, wall_count, spec_hash${extra ? ', clean_supports' : ''})
       values ($1, $2, 'fine_012', 20, 3, $3${extra ? ', true' : ''}) returning id`,
      [upload, ids.a.material, `h-${Math.random()}`]));
    assert.equal((await ins(ids.a.upload)).length, 1);
    await rejects(ins(ids.b.upload));
    await rejects(ins(ids.a.upload, 'clean'));
    const msg = await rejects(as(db, A(), (q) => q(`update spec_selections set infill_pct = 50 where id = $1`, [ids.a.spec])));
    assert.match(msg, /permission denied|immutable/);
  });

  test('finding acceptances: own findings only, recorded once', async () => {
    await as(db, A(), (q) => q(`insert into finding_acceptances (filter_finding_id, customer_id) values ($1, $2)`,
                                [ids.a.finding, ids.a.customer]));
    await rejects(as(db, A(), (q) => q(`insert into finding_acceptances (filter_finding_id, customer_id) values ($1, $2)`,
                                       [ids.b.finding, ids.a.customer])));
    await rejects(as(db, A(), (q) => q(`insert into finding_acceptances (filter_finding_id, customer_id) values ($1, $2)`,
                                       [ids.b.finding, ids.b.customer])));
    await rejects(as(db, A(), (q) => q(`insert into finding_acceptances (filter_finding_id, customer_id) values ($1, $2)`,
                                       [ids.a.finding, ids.a.customer])));
  });

  test('storage: own uploads only, never sliced files', async () => {
    await as(db, A(), async (q) => {
      const names = (await q(`select bucket_id, name from storage.objects`)).map((o) => `${o.bucket_id}:${o.name}`);
      assert.deepEqual(names, [`uploads:${ids.a.customer}/${ids.a.upload}/original.stl`]);
    });
  });

  test('cannot change order status or claim worker tasks', async () => {
    const msg = await rejects(as(db, A(), (q) => q(`select transition_order($1, 'paid')`, [ids.a.order])));
    assert.match(msg, /not allowed/);
    await rejects(as(db, A(), (q) => q(`select finish_worker_task(gen_random_uuid(), 'w', true)`)));
  });
});

describe('admin', () => {
  const ADMIN = () => admin(ids.admin);

  test('sees everything and manages catalog', async () => {
    await as(db, ADMIN(), async (q) => {
      assert.ok((await q(`select count(*)::int n from uploads`))[0].n >= 2);
      assert.ok((await q(`select count(*)::int n from config`))[0].n >= 20);
      await q(`update materials set in_stock = false where color_name = 'White'`);
      const objs = await q(`select bucket_id from storage.objects`);
      assert.ok(objs.some((o) => o.bucket_id === 'sliced'));
    });
    const audit = await one(`select actor_kind, action from audit_log where entity_type = 'materials' order by at desc limit 1`);
    assert.deepEqual(audit, { actor_kind: 'admin', action: 'update' });
    await db.query(`update materials set in_stock = true where color_name = 'White'`);
  });

  test('cannot set order status directly; transition_order enforces the state machine', async () => {
    const msg = await rejects(as(db, ADMIN(), (q) => q(`update orders set status = 'paid' where id = $1`, [ids.b.order])));
    assert.match(msg, /transition_order/);
    const bad = await rejects(as(db, ADMIN(), (q) => q(`select transition_order($1, 'printing')`, [ids.b.order])));
    assert.match(bad, /invalid order transition awaiting_payment -> printing/);
    await as(db, ADMIN(), (q) => q(`select transition_order($1, 'canceled', 'test')`, [ids.b.order]));
    const h = (await db.query(`select from_status, to_status, actor_kind from order_status_history where order_id = $1 order by created_at, to_status`, [ids.b.order])).rows;
    assert.deepEqual(h.at(-1), { from_status: 'awaiting_payment', to_status: 'canceled', actor_kind: 'admin' });
    // Other order fields are still editable by admin.
    await as(db, ADMIN(), (q) => q(`update orders set needs_review_reason = '{warn_accepted}' where id = $1`, [ids.b.order]));
  });

  test('config changes create versions, never overwrite', async () => {
    await as(db, ADMIN(), (q) => q(`insert into config (key, value) values ('markup', '1.25')`));
    const rows = (await db.query(`select version, value, is_current from config where key = 'markup' order by version`)).rows;
    assert.deepEqual(rows, [{ version: 1, value: 1.2, is_current: false }, { version: 2, value: 1.25, is_current: true }]);
    await rejects(as(db, ADMIN(), (q) => q(`update config set value = '9' where key = 'markup' and is_current`)));
    await rejects(db.query(`update config set value = '9' where key = 'markup' and is_current`));
  });

  test('audit log is append-only, even for admin', async () => {
    await rejects(as(db, ADMIN(), (q) => q(`delete from audit_log`)));
    await rejects(db.query(`delete from audit_log`));
  });
});

describe('service role (worker / server routes)', () => {
  test('full order flow with history and audit', async () => {
    const o = ids.a.order;
    await as(db, SERVICE, async (q) => {
      await q(`select transition_order($1, 'paid', 'stripe webhook', 'stripe')`, [o]);
      await q(`select transition_order($1, 'in_review')`, [o]);
    });
    await as(db, admin(ids.admin), async (q) => {
      for (const s of ['approved', 'printing', 'failed_print', 'approved', 'printing', 'printed', 'ready_for_pickup', 'completed']) {
        await q(`select transition_order($1, $2::order_status)`, [o, s]);
      }
    });
    const h = (await db.query(`select to_status, actor_kind from order_status_history where order_id = $1 order by created_at, id`, [o])).rows;
    assert.equal(h.length, 11);
    assert.equal(h[1].actor_kind, 'stripe');
    assert.equal((await one(`select status from orders where id = $1`, [o])).status, 'completed');
    const audits = (await one(`select count(*)::int n from audit_log where entity_type = 'orders' and entity_id = $1`, [o])).n;
    assert.equal(audits, 11);  // 1 insert + 10 status updates
  });

  test('worker queue: priority, skip-locked claim, retries, max attempts', async () => {
    const t1 = await one(`insert into worker_tasks (kind, upload_id, priority) values ('filter', $1, 0) returning id`, [ids.a.upload]);
    const t2 = await one(`insert into worker_tasks (kind, upload_id, priority, max_attempts) values ('slice', $1, 5, 2) returning id`, [ids.a.upload]);
    await as(db, SERVICE, async (q) => {
      const first = (await q(`select * from claim_worker_task('w1')`))[0];
      assert.equal(first.id, t2.id, 'higher priority first');
      assert.equal(first.attempts, 1);
      const second = (await q(`select * from claim_worker_task('w2')`))[0];
      assert.equal(second.id, t1.id, 'claimed task is skipped');
      assert.equal((await q(`select * from claim_worker_task('w3')`)).length, 0);
    });
    const wrong = await rejects(as(db, SERVICE, (q) => q(`select finish_worker_task($1, 'w2', true)`, [t2.id])));
    assert.match(wrong, /not claimed by w2/);

    await as(db, SERVICE, async (q) => {
      const r = (await q(`select * from finish_worker_task($1, 'w1', false, 'slicer crashed')`, [t2.id]))[0];
      assert.equal(r.status, 'pending', 'retried while attempts remain');
      const again = (await q(`select * from claim_worker_task('w1', '{slice}')`))[0];
      assert.equal(again.attempts, 2);
      const fin = (await q(`select * from finish_worker_task($1, 'w1', false, 'crashed again')`, [t2.id]))[0];
      assert.equal(fin.status, 'failed');
      const done = (await q(`select * from finish_worker_task($1, 'w2', true)`, [t1.id]))[0];
      assert.equal(done.status, 'done');
    });
  });

  test('stale claims are reclaimed after 10 minutes', async () => {
    const t = await one(`insert into worker_tasks (kind, upload_id, status, claimed_by, claimed_at, attempts)
                         values ('filter', $1, 'claimed', 'dead', now() - interval '11 minutes', 1) returning id`, [ids.b.upload]);
    await as(db, SERVICE, async (q) => {
      const r = (await q(`select * from claim_worker_task('w9')`))[0];
      assert.equal(r.id, t.id);
      assert.equal(r.claimed_by, 'w9');
    });
  });

  test('worker_online follows the heartbeat', async () => {
    await db.query(`insert into worker_heartbeats (worker_id, last_seen_at) values ('desk', now() - interval '2 minutes')`);
    assert.equal((await as(db, ANON, (q) => q(`select worker_online() as on`)))[0].on, false);
    await db.query(`update worker_heartbeats set last_seen_at = now() where worker_id = 'desk'`);
    assert.equal((await as(db, ANON, (q) => q(`select worker_online() as on`)))[0].on, true);
  });
});
