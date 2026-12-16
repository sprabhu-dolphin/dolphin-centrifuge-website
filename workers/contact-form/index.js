import { checkTurnstile } from './turnstile.js';
// =============================================================
// Dolphin Centrifuge — Contact Form Cloudflare Worker
// Routes:
//   POST /                       → Process form, save to D1, send email
//   GET  /admin/submissions      → Return all submissions as JSON (auth required)
//   DELETE /admin/submissions/:id → Soft-delete a submission (auth required)
// Secrets: RESEND_API_KEY, DC_ADMIN_TOKEN_HASH, TURNSTILE_SECRET_KEY (required)
// =============================================================

import {
  D1_TEST_EXCLUSION_SQL,
  buildLeadMonitorWindow,
  formatLeadReconciliationText,
  leadReconciliationVerdict,
  normalizeAdsCustomerId,
  reconcileLeadSources,
} from '../../lead-reconciliation-core.mjs';
import { gradeLead, runLeadGradeBackfill } from './grading.js';
import { savedLeadEventId, scheduleOpenAiLead } from './openai-ads.mjs';
import { chatgptFunnelWindow, loadChatgptFunnel } from './chatgpt-funnel.mjs';
import { talkrouteCallRaw } from './talkroute.js';
import {
  BEACON_ALERT_DAILY_DEFAULT, ROWS_KNOWN_VISITOR, ROWS_NEW_VISITOR, beaconBudgetEmail, beaconRowsUsed,
  checkBeaconRequest, dailyBudget, isWellFormedVisitorId, readBeaconBody, reserveBeaconRows, reserveDailyRows, utcDay,
} from './beacon-guard.js';
import { checkAllDatabaseSizes } from './size-alarm.js';
import { takeFormStoreSlot, takeNotSavedEmailSlot, takeMcpCallerSlot, summaryEmail } from './form-guard.js';
import { createReadMeter, meteredD1, ReadShareExhausted, DAILY_ROWS_READ_DEFAULT, DASHBOARD_ROWS_READ_DEFAULT } from './read-meter.js';

const SOURCE_TIMEOUT_MS = 8_000;
const SOURCE_RETRY_COUNT = 2;
const SOURCE_CACHE_TTL_SECONDS = 15 * 60;
const SOURCE_STALE_AFTER_DAYS = 7;
const BIGQUERY_PROJECT_ID = 'gen-lang-client-0409110854';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};

const worker = {
  async fetch(request, env, ctx) {

    // ── CORS preflight ───────────────────────────────────────
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // ── Route: GET /admin/submissions ────────────────────────
    if (request.method === 'GET' && path === '/admin/submissions') {
      return cachedAdminResponse(request, env, ctx, isAdminAuthorized, 0, handleAdminGet);
    }

    if (request.method === 'GET' && path === '/admin/visitors') {
      return cachedAdminResponse(request, env, ctx, isAdminAuthorized, 0, handleAdminVisitorsGet);
    }

    if (request.method === 'GET' && path.startsWith('/admin/visitors/') && path.endsWith('/events')) {
      const visitorId = safeDecodeURIComponent(path.slice('/admin/visitors/'.length).replace(/\/events$/, ''));
      return handleAdminVisitorEventsGet(request, env, visitorId);
    }

    if (request.method === 'GET' && path === '/admin/calls') {
      return cachedAdminResponse(request, env, ctx, isAdminAuthorized, 0, handleAdminCallsGet);
    }

    if (request.method === 'GET' && path === '/admin/summary') {
      return cachedAdminResponse(request, env, ctx, isAdminAuthorized, adminRangeCacheSeconds(request), handleAdminSummary);
    }

    if (request.method === 'GET' && path === '/admin/lead-monitor') {
      return handleAdminLeadMonitor(request, env);
    }

    if (request.method === 'GET' && path === '/admin/pages') {
      return cachedAdminResponse(request, env, ctx, isAdminAuthorized, adminRangeCacheSeconds(request), handleAdminPages);
    }

    if (request.method === 'GET' && path === '/admin/api/seo-trend') {
      return cachedAdminResponse(request, env, ctx, isWeeklyReportAuthorized, SEO_TREND_CACHE_SECONDS, handleAdminSeoTrend);
    }

    if (request.method === 'GET' && path === '/admin/api/weekly-report') {
      return handleAdminWeeklyReport(request, env);
    }

    if (request.method === 'GET' && path === '/admin/api/ga4-weekly') {
      return handleAdminGa4Weekly(request, env);
    }

    if (request.method === 'GET' && path === '/admin/api/gsc-weekly') {
      return handleAdminGscWeekly(request, env);
    }

    if (request.method === 'GET' && path === '/admin/api/ads-weekly') {
      return handleAdminAdsWeekly(request, env);
    }

    if (request.method === 'POST' && path === '/admin/backfill-grades') {
      return handleAdminBackfillGrades(request, env);
    }

    if (request.method === 'POST' && path.startsWith('/admin/submissions/')) {
      const id = path.split('/').pop();
      return handleAdminSubmissionUpdate(request, env, id);
    }

    if (request.method === 'POST' && path.startsWith('/admin/visitors/')) {
      const visitorId = decodeURIComponent(path.split('/').pop() || '');
      return handleAdminVisitorUpdate(request, env, visitorId);
    }

    if (request.method === 'POST' && path === '/admin/calls/ingest') {
      return handleAdminCallIngest(request, env);
    }

    // ── Route: DELETE /admin/submissions/:id ─────────────────
    if (request.method === 'DELETE' && path.startsWith('/admin/submissions/')) {
      const id = path.split('/').pop();
      return handleAdminDelete(request, env, id);
    }

    // ── Route: POST / (form submission) ─────────────────────
    if (request.method === 'POST') {
      if (path.startsWith('/track/talkroute/')) {
        return handleTalkrouteWebhook(request, env, path.slice('/track/talkroute/'.length));
      }
      if (path === '/track/event') {
        return handleVisitorEvent(request, env, ctx);
      }
      if (path === '/track/pageview') {
        return handlePageview(request, env, ctx);
      }
      if (path === '/parts') {
        return handlePartsSubmit(request, env, ctx);
      }
      return handleFormSubmit(request, env, ctx);
    }

    return new Response(
      JSON.stringify({ success: false, error: 'Method not allowed' }),
      { status: 405, headers: CORS_HEADERS }
    );
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(handleScheduledLeadMonitor(controller, env));
  },
};

// The site reaches this Worker through its own domain: Cloudflare routes dolphincentrifuge.com/_f/* and
// www.dolphincentrifuge.com/_f/* here (owner approval 2026-12-04), so the workers.dev address can be shut once old cached
// pages stop posting to it. The prefix is removed before anything else sees the request.
const SITE_ROUTE_PREFIX = '/_f';
export function stripSiteRoutePrefix(request) {
  const url = new URL(request.url);
  if (url.pathname !== SITE_ROUTE_PREFIX && !url.pathname.startsWith(SITE_ROUTE_PREFIX + '/')) return request;
  url.pathname = url.pathname.slice(SITE_ROUTE_PREFIX.length) || '/';
  return new Request(url.toString(), request);
}

// This Worker's own share of the account's free daily D1 reads (read-meter.js, default 300,000 rows). Only the dashboard routes
// (/admin*, refused at 250,000) and the two visitor beacons (refused at the full share) are ever refused; form posts, phone calls, the Talkroute webhook and
// the daily lead monitor only record their reads and always run.
const ENFORCED_READ_PATHS = (path) => path.startsWith('/admin') || path === '/track/pageview' || path === '/track/event';

export async function guardedFetch(request, env, ctx) {
  if (!env.DB) return worker.fetch(request, env, ctx);
  const path = new URL(request.url).pathname;
  const enforce = ENFORCED_READ_PATHS(path);
  // Same shared counter for every route; only the refusal point differs. Dashboard routes stop at 250,000 rows read, the
  // beacons at the full share, so the dashboard cannot silently stop page-view recording.
  const share = dailyBudget(env, 'FORMS_DAILY_ROWS_READ', DAILY_ROWS_READ_DEFAULT);
  const budget = path.startsWith('/admin')
    ? Math.min(share, dailyBudget(env, 'FORMS_DASHBOARD_ROWS_READ', DASHBOARD_ROWS_READ_DEFAULT))
    : share;
  const meter = createReadMeter(env.DB, { budget });
  let refused = false;
  const watched = {
    add: (rows) => meter.add(rows),
    async check() { try { await meter.check(); } catch (err) { refused = true; throw err; } },
  };
  const guardedEnv = { ...env, DB: meteredD1(env.DB, watched, { enforce }) };
  const finish = () => { try { if (ctx && ctx.waitUntil) ctx.waitUntil(meter.settle()); } catch { /* the meter is a courtesy */ } };
  try {
    const response = await worker.fetch(request, guardedEnv, ctx);
    // A dashboard handler may have caught the refusal and answered 500; say what happened instead.
    if (refused && enforce && path.startsWith('/admin') && response.status >= 500) return readShareResponse();
    return response;
  } catch (err) {
    if (err && err.name === 'ReadShareExhausted') return enforce && path.startsWith('/admin') ? readShareResponse() : new Response(JSON.stringify({ success: true, recorded: false, reason: 'read_share' }), { status: 200, headers: CORS_HEADERS });
    throw err;
  } finally {
    finish();
  }
}

function readShareResponse() {
  return new Response(
    JSON.stringify({ success: false, error: 'The dashboard has used its share of the database reads for today. Please try again after 7 PM Eastern (00:00 UTC). Leads and calls are still being saved and emailed.' }),
    { status: 503, headers: { ...CORS_HEADERS, 'Retry-After': '3600' } }
  );
}

export default {
  fetch(request, env, ctx) {
    return guardedFetch(stripSiteRoutePrefix(request), env, ctx);
  },
  scheduled(controller, env, ctx) {
    if (!env.DB) return worker.scheduled(controller, env, ctx);
    const meter = createReadMeter(env.DB, { budget: dailyBudget(env, 'FORMS_DAILY_ROWS_READ', DAILY_ROWS_READ_DEFAULT) });
    const guardedEnv = { ...env, DB: meteredD1(env.DB, meter, { enforce: false }) };
    // worker.scheduled hands its work to ctx.waitUntil; collect those promises so the meter settles AFTER the work
    // (succeeded or failed), not before it with nothing pending.
    const pending = [];
    const innerCtx = {
      waitUntil: (p) => { const q = Promise.resolve(p); pending.push(q); ctx.waitUntil(q); },
      passThroughOnException: () => { if (typeof ctx.passThroughOnException === 'function') ctx.passThroughOnException(); },
    };
    const work = (async () => {
      try { await worker.scheduled(controller, guardedEnv, innerCtx); } finally { await Promise.allSettled(pending); }
    })();
    ctx.waitUntil(work.finally(() => meter.settle()));
    return work;
  },
};

// ── ADMIN: Get all submissions ───────────────────────────────
// Admin list cap — a safety ceiling per request. The dashboard bounds the real
// dataset with a date range; this just prevents an unbounded fetch. `truncated`
// in the response tells the client to narrow the range (or move to server paging).
const ADMIN_LIST_LIMIT = 10000;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Phone number with spaces, dashes, brackets, dots and plus removed. The SAME expression is indexed in
// schema-read-bounds-v1.sql, so a lookup on it is an index search instead of a scan of every row.
const phoneNormSql = (column) => `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${column},' ',''),'-',''),'(',''),')',''),'.',''),'+','')`;

function endExclusiveDate(end) {
  // `end` is an inclusive YYYY-MM-DD; return the next UTC day for a `< ?` compare.
  const d = new Date(`${end}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// Build an optional date-range WHERE fragment for `column` from ?start=&end=.
// Only well-formed YYYY-MM-DD values are honored; values bind as parameters
// (the column name is caller-controlled, never user input).
// Event tables (visitor_events, visitor_profiles) grow without bound and every dashboard load scans them, so a request
// without dates reads the last EVENT_DEFAULT_DAYS days and a start date older than EVENT_MAX_DAYS is moved up to it
// (the dashboard's "all" preset used to send no dates and read every event ever stored). Leads and calls are small and
// kept forever, so they pass no window and are never cut.
const EVENT_WINDOW = { defaultDays: 30, maxDays: 92 };

function buildDateFilter(request, column, window) {
  const url = new URL(request.url);
  let start = url.searchParams.get('start');
  const end = url.searchParams.get('end');
  if (window) {
    const floor = new Date(Date.now() - window.maxDays * 86400000).toISOString().slice(0, 10);
    const standard = new Date(Date.now() - window.defaultDays * 86400000).toISOString().slice(0, 10);
    if (!start || !ISO_DATE_RE.test(start)) start = standard;
    else if (start < floor) start = floor;
  }
  let clause = '';
  const binds = [];
  if (start && ISO_DATE_RE.test(start)) { clause += ` AND ${column} >= ?`; binds.push(start); }
  if (end && ISO_DATE_RE.test(end)) { clause += ` AND ${column} < ?`; binds.push(endExclusiveDate(end)); }
  return { clause, binds };
}

async function handleAdminGet(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  try {
    let results;
    try {
      const f = buildDateFilter(request, 's.created_at');
      const response = await env.DB.prepare(`
        SELECT
          s.*,
          vp.label AS visitor_label,
          vp.contact_name AS visitor_contact_name,
          vp.contact_company AS visitor_contact_company,
          vp.contact_email AS visitor_contact_email,
          vp.contact_phone AS visitor_contact_phone,
          vp.identity_source AS visitor_identity_source,
          vp.identity_confidence AS visitor_identity_confidence,
          vp.identity_updated_at AS visitor_identity_updated_at,
          vp.alert_enabled AS visitor_alert_enabled,
          vp.alert_email AS visitor_alert_email,
          vp.notes AS visitor_notes,
          vp.grade AS visitor_grade,
          vp.visit_count AS visitor_profile_visit_count,
          vp.pageview_count AS visitor_profile_pageview_count,
          vp.last_seen_at AS visitor_profile_last_seen_at
        FROM submissions s
        LEFT JOIN visitor_profiles vp
          ON s.attribution_visitor_id = vp.visitor_id
        WHERE +s.deleted = 0${f.clause}
        ORDER BY s.created_at DESC
        LIMIT ${ADMIN_LIST_LIMIT}
      `).bind(...f.binds).all();
      results = response.results;
    } catch (joinErr) {
      if (!isMissingColumnError(joinErr)) throw joinErr;
      const f = buildDateFilter(request, 'created_at');
      const response = await env.DB.prepare(
        `SELECT * FROM submissions WHERE +deleted = 0${f.clause} ORDER BY created_at DESC LIMIT ${ADMIN_LIST_LIMIT}`
      ).bind(...f.binds).all();
      results = response.results;
    }

    return new Response(JSON.stringify({ success: true, data: results, truncated: results.length >= ADMIN_LIST_LIMIT }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    console.error('Admin GET error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── ADMIN: Soft-delete a submission ─────────────────────────
async function handleAdminDelete(request, env, id) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  if (!id || isNaN(Number(id))) {
    return new Response(JSON.stringify({ error: 'Invalid id' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  try {
    await env.DB.prepare(
      `UPDATE submissions SET deleted = 1 WHERE id = ?`
    ).bind(Number(id)).run();

    return new Response(JSON.stringify({ success: true }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    console.error('Admin DELETE error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function handleAdminSubmissionUpdate(request, env, id) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  const leadId = Number(id);
  if (!Number.isFinite(leadId) || leadId <= 0) {
    return new Response(JSON.stringify({ error: 'Invalid id' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  let body = {};
  try {
    body = await readJsonRequest(request);
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  if (!Object.prototype.hasOwnProperty.call(body, 'grade')) {
    return new Response(JSON.stringify({ error: 'Missing grade' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  const grade = (body.grade === 'A' || body.grade === 'B' || body.grade === 'C') ? body.grade : null;
  const reason = grade ? 'manual dashboard grade' : 'manual dashboard cleared grade';
  const now = new Date().toISOString();

  try {
    const result = await env.DB.prepare(`
      UPDATE submissions
      SET grade = ?, grade_source = 'manual', grade_reason = ?, graded_at = ?
      WHERE id = ? AND deleted = 0
    `).bind(grade, reason, now, leadId).run();

    return new Response(JSON.stringify({
      success: true,
      id: leadId,
      grade,
      grade_source: 'manual',
      grade_reason: reason,
      graded_at: now,
      updated: Number(result && result.meta && result.meta.changes || 0),
    }), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('Admin submission grade update error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── Check admin Authorization header ────────────────────────
async function handleAdminVisitorsGet(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  try {
    const f = buildDateFilter(request, 'last_seen_at', EVENT_WINDOW);
    const { results } = await env.DB.prepare(`
      SELECT *
      FROM visitor_profiles
      WHERE 1=1${f.clause}
      ORDER BY last_seen_at DESC
      LIMIT ${ADMIN_LIST_LIMIT}
    `).bind(...f.binds).all();

    return new Response(JSON.stringify({ success: true, data: results, truncated: results.length >= ADMIN_LIST_LIMIT }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    if (isMissingColumnError(err)) {
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200, headers: CORS_HEADERS,
      });
    }
    console.error('Admin visitors GET error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── ADMIN: summary KPI tiles over a date range ──────────────
function formTimelineTarget(row) {
  const formType = cleanText(row.form_type || 'contact', 80);
  if (formType === 'parts') return 'Parts request';
  if (formType === 'contact') return 'Contact form';
  return formType || 'Form';
}

function formTimelineContact(row) {
  return [row.first_name, row.last_name, row.company]
    .map((value) => cleanText(value, 120))
    .filter(Boolean)
    .join(' ');
}

function compareTimelineRows(a, b) {
  const aTime = String(a.created_at || '');
  const bTime = String(b.created_at || '');
  if (aTime !== bTime) return aTime < bTime ? -1 : 1;
  const aOrder = Number(a._sort_id || 0);
  const bOrder = Number(b._sort_id || 0);
  if (aOrder !== bOrder) return aOrder - bOrder;
  return String(a.event_type || '').localeCompare(String(b.event_type || ''));
}

async function handleAdminVisitorEventsGet(request, env, visitorId) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  const cleanVisitorId = cleanText(visitorId, 140);
  if (!cleanVisitorId) {
    return new Response(JSON.stringify({ error: 'Missing visitor id' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  try {
    let events = [];
    let submissions = [];
    let calls = [];

    try {
      const response = await env.DB.prepare(`
        SELECT id, created_at, event_type, page_path, page_title, attribution_json
        FROM visitor_events
        WHERE visitor_id = ?
        ORDER BY created_at ASC, id ASC
        LIMIT 500
      `).bind(cleanVisitorId).all();
      events = (response.results || []).map((row) => ({
        created_at: row.created_at,
        event_type: row.event_type,
        page_path: row.page_path,
        page_title: row.page_title,
        attribution_json: row.attribution_json,
        _sort_id: Number(row.id || 0),
      }));
    } catch (eventErr) {
      if (!isMissingColumnError(eventErr) && !isMissingTableError(eventErr)) throw eventErr;
    }

    try {
      const response = await env.DB.prepare(`
        SELECT id, created_at, first_name, last_name, company, form_type, attribution_current_page
        FROM submissions
        WHERE deleted = 0 AND attribution_visitor_id = ?
        ORDER BY created_at ASC, id ASC
        LIMIT 500
      `).bind(cleanVisitorId).all();
      submissions = (response.results || []).map((row) => {
        const target = formTimelineTarget(row);
        return {
          created_at: row.created_at,
          event_type: 'form_submit',
          page_path: cleanText(row.attribution_current_page, 700),
          page_title: target,
          attribution_json: safeJson({
            target,
            link_text: formTimelineContact(row),
          }, 2000),
          _sort_id: Number(row.id || 0) + 1000000000,
        };
      });
    } catch (submissionErr) {
      if (!isMissingColumnError(submissionErr) && !isMissingTableError(submissionErr)) throw submissionErr;
    }

    try {
      const response = await env.DB.prepare(`
        SELECT
          id, created_at, caller_raw, caller_phone_e164, mailbox, duration_seconds,
          transcript_snippet, transcript_available, source_display_url, matched_submission_id
        FROM calls
        WHERE deleted = 0 AND matched_visitor_id = ?
        ORDER BY created_at ASC, id ASC
        LIMIT 500
      `).bind(cleanVisitorId).all();
      calls = (response.results || []).map((row) => ({
        created_at: row.created_at,
        event_type: 'phone_voicemail',
        page_path: '',
        page_title: cleanText(row.mailbox || 'Talkroute voicemail', 200),
        attribution_json: safeJson({
          target: row.caller_raw || row.caller_phone_e164,
          link_text: row.transcript_available ? row.transcript_snippet : '',
          mailbox: row.mailbox,
          duration_seconds: row.duration_seconds,
          source: 'Talkroute voicemail',
          source_display_url: row.source_display_url,
          matched_submission_id: row.matched_submission_id,
        }, 9000),
        _sort_id: Number(row.id || 0) + 2000000000,
      }));
    } catch (callErr) {
      if (!isMissingColumnError(callErr) && !isMissingTableError(callErr)) throw callErr;
    }

    const results = events
      .concat(submissions)
      .concat(calls)
      .sort(compareTimelineRows)
      .slice(0, 500)
      .map(({ _sort_id, ...row }) => row);

    return new Response(JSON.stringify({ success: true, data: results || [] }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    if (isMissingColumnError(err) || isMissingTableError(err)) {
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200, headers: CORS_HEADERS,
      });
    }
    console.error('Admin visitor events GET error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function handleAdminCallsGet(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  try {
    const f = buildDateFilter(request, 'c.created_at');
    const response = await env.DB.prepare(`
      SELECT
        c.*,
        vp.label AS visitor_label,
        vp.contact_name AS visitor_contact_name,
        vp.contact_company AS visitor_contact_company,
        vp.contact_email AS visitor_contact_email,
        vp.contact_phone AS visitor_contact_phone,
        vp.identity_source AS visitor_identity_source,
        vp.identity_confidence AS visitor_identity_confidence,
        s.first_name AS submission_first_name,
        s.last_name AS submission_last_name,
        s.company AS submission_company,
        s.email AS submission_email,
        s.phone AS submission_phone,
        s.form_type AS submission_form_type
      FROM calls c
      LEFT JOIN visitor_profiles vp
        ON c.matched_visitor_id = vp.visitor_id
      LEFT JOIN submissions s
        ON c.matched_submission_id = s.id
      WHERE c.deleted = 0${f.clause}
      ORDER BY c.created_at DESC
      LIMIT ${ADMIN_LIST_LIMIT}
    `).bind(...f.binds).all();

    const results = response.results || [];
    const connected = results.length > 0 || await callsFeedConnected(env);
    return new Response(JSON.stringify({ success: true, data: results, truncated: results.length >= ADMIN_LIST_LIMIT, connected }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    if (isMissingColumnError(err) || isMissingTableError(err)) {
      return new Response(JSON.stringify({ success: true, data: [], truncated: false, connected: false }), {
        status: 200, headers: CORS_HEADERS,
      });
    }
    console.error('Admin calls GET error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// The Talkroute feed counts as connected once it has ever ingested a call.
async function callsFeedConnected(env) {
  try {
    return Boolean(await env.DB.prepare('SELECT 1 FROM calls LIMIT 1').first());
  } catch (err) {
    if (isMissingColumnError(err) || isMissingTableError(err)) return false;
    throw err;
  }
}

// The voicemail ingest script sends at most 100 records a run.
const CALL_INGEST_MAX_RECORDS = 100;

async function handleAdminCallIngest(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  let body = {};
  try {
    body = await readJsonRequest(request);
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  const records = Array.isArray(body)
    ? body
    : (Array.isArray(body.calls) ? body.calls : (Array.isArray(body.messages) ? body.messages : [body]));
  const cleanRecords = records.filter((record) => record && typeof record === 'object');

  if (!cleanRecords.length) {
    return new Response(JSON.stringify({ error: 'No call records provided' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }
  if (cleanRecords.length > CALL_INGEST_MAX_RECORDS) {
    return new Response(JSON.stringify({ error: `Send at most ${CALL_INGEST_MAX_RECORDS} call records per request` }), {
      status: 413, headers: CORS_HEADERS,
    });
  }

  try {
    const summary = await ingestCallRecords(env, cleanRecords);
    return new Response(JSON.stringify({ success: true, ...summary }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    if (isMissingColumnError(err) || isMissingTableError(err)) {
      return new Response(JSON.stringify({ error: 'Calls table is not installed yet' }), {
        status: 500, headers: CORS_HEADERS,
      });
    }
    console.error('Admin call ingest error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// Shared by POST /admin/calls/ingest and the Talkroute webhook.
async function ingestCallRecords(env, records) {
  const results = [];
  let inserted = 0;
  let updated = 0;
  let matched = 0;

  for (const raw of records) {
    const call = normalizeCallRecord(raw);
    if (!call.sourceMessageId) {
      results.push({ success: false, error: 'Missing source message id', subject: call.emailSubject });
      continue;
    }

    const match = await findCallPhoneMatch(env, call.callerPhoneDigits);
    call.matchedSubmissionId = match.submissionId;
    call.matchedVisitorId = match.visitorId;
    call.matchStatus = match.status;
    call.matchConfidence = match.confidence;
    call.matchedAt = match.visitorId ? new Date().toISOString() : '';

    const upsert = await upsertCallRecord(env, call, raw);
    if (upsert.existed) updated += 1; else inserted += 1;
    if (call.matchedVisitorId) matched += 1;

    if (match.submission) {
      await updateVisitorIdentityFromCallMatch(env, match.submission, call);
    }

    results.push({
      success: true,
      id: upsert.id,
      source_message_id: call.sourceMessageId,
      caller_phone: call.callerRaw || call.callerPhoneE164,
      mailbox: call.mailbox,
      match_status: call.matchStatus,
      matched_submission_id: call.matchedSubmissionId,
      matched_visitor_id: call.matchedVisitorId,
    });
  }

  return { inserted, updated, matched, data: results };
}

// POST /track/talkroute/<secret>: Talkroute webhooks carry no signature, so the
// subscription URL holds a long random secret checked against TALKROUTE_WEBHOOK_SECRET.
async function handleTalkrouteWebhook(request, env, providedSecret) {
  if (!(await secretMatches(safeDecodeURIComponent(providedSecret), env.TALKROUTE_WEBHOOK_SECRET))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  let event;
  try {
    event = await readJsonRequest(request);
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  const raw = talkrouteCallRaw(event);
  if (!raw) {
    return new Response(JSON.stringify({ success: true, ignored: true }), {
      status: 200, headers: CORS_HEADERS,
    });
  }

  try {
    const summary = await ingestCallRecords(env, [raw]);
    return new Response(JSON.stringify({ success: true, inserted: summary.inserted, updated: summary.updated }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    console.error('Talkroute webhook ingest error:', err && err.message);
    // The call must not be lost with the database: email the parsed call to sales first, marked NOT SAVED. Answer 200
    // when that email went out (Talkroute then does not retry and email again); 500 only when nothing holds the call.
    const emailed = await emailCallNotSaved(env, raw, err);
    if (emailed) {
      return new Response(JSON.stringify({ success: true, saved: false, emailed: true }), {
        status: 200, headers: CORS_HEADERS,
      });
    }
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// Returns true when the NOT SAVED email to sales was accepted by Resend.
async function emailCallNotSaved(env, raw, error) {
  if (!env.RESEND_API_KEY) return false;
  try {
    const call = normalizeCallRecord(raw);
    const caller = call.callerRaw || call.callerPhoneE164 || 'unknown caller';
    const lines = [
      'NOT SAVED TO THE DASHBOARD: the database refused this phone call, so this email is the only record.',
      '',
      `Caller: ${caller}`,
      `Time: ${call.createdAt}`,
      `Voicemail length: ${call.durationSeconds ? call.durationSeconds + ' seconds' : 'none or unknown'}`,
      `Transcript: ${call.transcriptSnippet || 'none'}`,
      `Mailbox: ${call.mailbox || 'n/a'}`,
      `Talkroute message id: ${call.sourceMessageId || 'n/a'}`,
      `Error: ${cleanText(error && error.message, 300)}`,
    ];
    const text = lines.join('\n');
    const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;"><h2 style="color:#9f1239;margin:0 0 12px;">NOT SAVED: phone call from ${esc(caller)}</h2><pre style="white-space:pre-wrap;">${esc(text)}</pre></div>`;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Dolphin Lead Monitor <noreply@dolphincentrifuge.com>',
        to: leadMonitorRecipients(env),
        subject: `NOT SAVED - phone call from ${caller}`.replace(/[\r\n]+/g, ' '),
        text,
        html,
      }),
    });
    return response.ok;
  } catch (mailErr) {
    console.error('Call NOT SAVED email failed:', mailErr && mailErr.message);
    return false;
  }
}

async function secretMatches(provided, secret) {
  if (!provided || !secret) return false;
  const [a, b] = await Promise.all([sha256Hex(provided), sha256Hex(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function handleAdminSummary(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }
  try {
    // Pageviews / unique visitors / sessions from the event log (pageview events only,
    // so download/exit-link events added later don't inflate the pageview count).
    let pageviews = 0, visitors = 0, sessions = 0;
    try {
      const ev = buildDateFilter(request, 'created_at', EVENT_WINDOW);
      const r = await env.DB.prepare(
        `SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_id) AS v, COUNT(DISTINCT session_id) AS s
         FROM visitor_events WHERE event_type = 'pageview'${ev.clause}`
      ).bind(...ev.binds).first();
      pageviews = Number(r?.pv || 0);
      visitors = Number(r?.v || 0);
      sessions = Number(r?.s || 0);
    } catch (evErr) {
      if (!isMissingColumnError(evErr) && !isMissingTableError(evErr)) throw evErr; // missing table/column -> leave at 0
    }

    // Form leads from submissions over the same range.
    let leads = 0;
    try {
      const sf = buildDateFilter(request, 'created_at');
      const r = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM submissions WHERE +deleted = 0${sf.clause}`
      ).bind(...sf.binds).first();
      leads = Number(r?.n || 0);
    } catch (subErr) {
      if (!isMissingColumnError(subErr) && !isMissingTableError(subErr)) throw subErr;
    }

    let calls = 0;
    try {
      const cf = buildDateFilter(request, 'created_at');
      const r = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM calls WHERE deleted = 0${cf.clause}`
      ).bind(...cf.binds).first();
      calls = Number(r?.n || 0);
    } catch (callErr) {
      if (!isMissingColumnError(callErr) && !isMissingTableError(callErr)) throw callErr;
    }
    const callsConnected = await callsFeedConnected(env);

    return new Response(JSON.stringify({ success: true, pageviews, visitors, sessions, leads, calls, calls_connected: callsConnected }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    console.error('Admin summary error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── ADMIN: Top / Entry / Exit pages over a date range ───────
async function handleAdminLeadMonitor(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  const url = new URL(request.url);
  try {
    const result = await runLeadMonitor(env, {
      start: url.searchParams.get('start') || undefined,
      end: url.searchParams.get('end') || undefined,
      days: url.searchParams.get('days') || undefined,
      endOffsetDays: url.searchParams.get('end_offset_days') || url.searchParams.get('endOffsetDays') || undefined,
      noCache: truthyParam(url.searchParams.get('nocache')),
      sendAlert: truthyParam(url.searchParams.get('send')),
      forceAlert: truthyParam(url.searchParams.get('force')),
      source: 'manual',
    });
    return new Response(JSON.stringify(result), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('Lead monitor manual run error:', err.message);
    return new Response(JSON.stringify({ success: false, error: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function handleScheduledLeadMonitor(controller, env) {
  const scheduledTime = controller?.scheduledTime ? new Date(controller.scheduledTime) : new Date();
  try {
    const result = await runLeadMonitor(env, {
      now: scheduledTime,
      sendAlert: true,
      source: 'scheduled',
    });
    if (result.skipped) {
      console.warn(`Lead monitor skipped: ${result.reason || 'not configured'}`);
    } else if (result.status === 'ERROR') {
      console.error(`Lead monitor source error: ${result.error_summary || 'unknown error'}`);
      await sendLeadMonitorFailureAlert(env, new Error(result.error_summary || 'Lead monitor source error'), scheduledTime);
    } else {
      const verdict = leadReconciliationVerdict(result.report);
      console.log(`Lead monitor ${verdict.status}: ${verdict.critical} critical, ${verdict.warn} warn`);
    }
  } catch (err) {
    console.error('Lead monitor scheduled run error:', err.message);
    await sendLeadMonitorFailureAlert(env, err, scheduledTime);
  }
  await alertLeadsNotEmailed(env, scheduledTime);
  try {
    const size = await checkAllDatabaseSizes(env, (subject, text, html) => sendLeadMonitorEmail(env, subject, text, html), { dashboardUrl: adminDashboardUrl(env) });
    console.log('Database sizes (MB): ' + size.sizes.map((x) => x.name + ' ' + (x.sizeMb === null ? 'unknown' : Math.round(x.sizeMb))).join(', '));
  } catch (err) {
    console.error('Database size check failed:', err && err.message);
  }
}

// Leads that were saved while the email to sales failed carry "EMAIL NOT SENT" in admin_notes (markLeadEmailNotSent).
// The created_at index keeps this to the last three days of submissions.
async function alertLeadsNotEmailed(env, scheduledTime) {
  if (!env.DB || !env.RESEND_API_KEY) return;
  try {
    const since = new Date(scheduledTime.getTime() - 3 * 86400000).toISOString();
    const { results } = await env.DB.prepare(
      `SELECT id, created_at FROM submissions WHERE created_at >= ? AND admin_notes LIKE 'EMAIL NOT SENT%' ORDER BY created_at DESC LIMIT 20`
    ).bind(since).all();
    if (!results || !results.length) return;
    const list = results.map((row) => `#${row.id} (${row.created_at})`).join(', ');
    const title = 'Dolphin: saved leads that sales was never emailed';
    const text = [
      title, '',
      `${results.length} lead(s) from the last 3 days are in the dashboard, but the email to sales failed: ${list}`,
      'Open each one in the dashboard and reply to the customer.', '',
      `Dashboard: ${adminDashboardUrl(env)}`,
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;"><h2 style="color:#9f1239;">${esc(title)}</h2><p>${esc(text.split('\n')[2])}</p><p>Open each one in the dashboard and reply to the customer.</p><p><a href="${esc(adminDashboardUrl(env))}">Open Dolphin dashboard</a></p></div>`;
    await sendLeadMonitorEmail(env, title, text, html);
  } catch (err) {
    console.error('Not-emailed lead check failed:', err && err.message);
  }
}

async function runLeadMonitor(env, opts = {}) {
  const sendAlert = Boolean(opts.sendAlert);
  const missing = missingLeadMonitorConfig(env, { sendAlert });
  const now = opts.now || new Date();
  if (missing.length) {
    return {
      success: false,
      skipped: true,
      reason: 'missing required Worker secrets or bindings',
      missing,
      readOnly: true,
      alertSent: false,
      status: 'ERROR',
      label: 'Lead monitor',
      fetched_at: new Date().toISOString(),
      freshness_gate: 'OK',
      freshness_message: '',
      freshness: freshnessFromMaxDate('', now),
    };
  }

  const window = buildLeadMonitorWindow({
    days: opts.days || env.LEAD_MONITOR_DAYS || 14,
    start: opts.start,
    end: opts.end,
    endOffsetDays: opts.endOffsetDays ?? env.LEAD_MONITOR_END_OFFSET_DAYS ?? 1,
    now,
  });

  const sourceOpts = { now, noCache: Boolean(opts.noCache) };
  const [d1, ga4, ads] = await Promise.all([
    readLeadMonitorD1Source(env, window, sourceOpts),
    readLeadMonitorGA4Source(env, window, sourceOpts),
    readLeadMonitorAdsSource(env, window, sourceOpts),
  ]);
  const sourceBlocks = [d1, ga4, ads];
  const topFreshness = buildTopLevelFreshness(sourceBlocks, now);
  const fetchedAt = new Date().toISOString();
  const status = summarizeSourceStatus(sourceBlocks);

  if (status === 'ERROR') {
    return {
      success: true,
      skipped: false,
      readOnly: true,
      alertSent: false,
      source: opts.source || 'manual',
      status,
      label: 'Lead monitor',
      fetched_at: fetchedAt,
      ...topFreshness,
      window: { start: window.start, end: window.end },
      verdict: null,
      sources: { d1, ga4, ads },
      report: null,
      error_summary: sourceBlocks.filter((block) => block.status === 'ERROR').map((block) => `${block.label}: ${block.error}`).join(' | '),
    };
  }

  const report = reconcileLeadSources(d1.data, ga4.data, ads.data, {
    d1Ids: d1.ids,
    d1PaidIds: d1.paidIds,
    adsSpend: ads.spend,
    windowEnd: window.end,
  });
  const ctx = { window: { start: window.start, end: window.end }, d1: d1.data, ga4: ga4.data, ads: ads.data };

  // Dedupe: a WARN only emails when it carries a key (submission id etc.) not
  // alerted before. CRITICAL (keys=null) always emails while the outage lasts.
  const alertedKeys = await readAlertedLeadMonitorKeys(env, report.alerts);
  for (const alert of report.alerts) {
    alert.newKeys = alert.keys ? alert.keys.filter((key) => !alertedKeys.has(key)) : null;
    alert.isNew = alert.keys ? alert.newKeys.length > 0 : true;
  }
  const verdict = leadReconciliationVerdict(report);
  const freshAlerts = report.alerts.filter((alert) => alert.isNew);
  const wouldAlert = freshAlerts.length > 0;

  let alertSent = false;
  if (sendAlert && (wouldAlert || opts.forceAlert)) {
    await sendLeadMonitorAlert(env, report, ctx, {
      source: opts.source || 'scheduled',
      forced: Boolean(opts.forceAlert),
      status: leadReconciliationVerdict({ alerts: freshAlerts }).status,
    });
    alertSent = true;
    await recordAlertedLeadMonitorKeys(env, freshAlerts);
  }

  return {
    success: true,
    skipped: false,
    readOnly: true,
    alertSent,
    wouldAlert,
    source: opts.source || 'manual',
    status,
    label: 'Lead monitor',
    fetched_at: fetchedAt,
    ...topFreshness,
    window: ctx.window,
    verdict,
    text: formatLeadReconciliationText(report, ctx),
    sources: { d1, ga4, ads },
    report,
  };
}

function isoUtcDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function ageDaysFromDate(isoDate, now = new Date()) {
  if (!isoDate) return null;
  const nowDate = new Date(`${isoUtcDate(now.toISOString())}T00:00:00.000Z`);
  const sourceDate = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(nowDate.getTime()) || Number.isNaN(sourceDate.getTime())) return null;
  return Math.max(0, Math.floor((nowDate - sourceDate) / 86400000));
}

function freshnessFromMaxDate(maxDate, now = new Date()) {
  const ageDays = ageDaysFromDate(maxDate, now);
  return {
    max_data_date: maxDate || '',
    age_days: ageDays,
    status: ageDays !== null && ageDays > SOURCE_STALE_AFTER_DAYS ? 'STALE' : 'OK',
  };
}

function summarizeSourceStatus(sourceBlocks = []) {
  if (sourceBlocks.some((block) => block.status === 'ERROR')) return 'ERROR';
  if (sourceBlocks.some((block) => block.status === 'STALE')) return 'STALE';
  return 'OK';
}

function summarizeMaxDataDate(sourceBlocks = []) {
  const dates = sourceBlocks.map((block) => block?.freshness?.max_data_date).filter(Boolean).sort();
  return dates.length ? dates[0] : '';
}

function buildTopLevelFreshness(sourceBlocks = [], now = new Date()) {
  const staleBlocks = sourceBlocks.filter((block) => block?.freshness?.status === 'STALE');
  return {
    freshness_gate: staleBlocks.length ? 'STALE' : 'OK',
    freshness_message: staleBlocks.length
      ? staleBlocks.map((block) => `${block.label || block.source} data is ${block.freshness.age_days} days old - do not use for findings.`).join(' ')
      : '',
    freshness: freshnessFromMaxDate(summarizeMaxDataDate(sourceBlocks), now),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithTimeout(factory, label, timeoutMs = SOURCE_TIMEOUT_MS) {
  let timeoutId;
  try {
    return await Promise.race([
      factory(),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function runWithRetry(factory, label, retries = SOURCE_RETRY_COUNT) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await runWithTimeout(factory, label);
    } catch (err) {
      lastError = err;
      if (attempt >= retries) break;
      await sleep(300 * (2 ** attempt));
    }
  }
  throw lastError || new Error(`${label} failed`);
}

function sourceCacheRequest(cacheKey) {
  return new Request(`https://dolphin-cache.invalid/${encodeURIComponent(cacheKey)}`);
}

async function readCachedSource(cacheKey, noCache, loader) {
  const cache = (typeof caches !== 'undefined' && caches.default) ? caches.default : null;
  if (!noCache && cache) {
    const cached = await cache.match(sourceCacheRequest(cacheKey));
    if (cached) {
      const envelope = await cached.json().catch(() => null);
      if (envelope && envelope.expires_at > Date.now() && envelope.value) {
        return envelope.value;
      }
    }
  }

  const value = await loader();
  if (!noCache && cache && value?.status !== 'ERROR') {
    const envelope = {
      expires_at: Date.now() + (SOURCE_CACHE_TTL_SECONDS * 1000),
      value,
    };
    await cache.put(
      sourceCacheRequest(cacheKey),
      new Response(JSON.stringify(envelope), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `max-age=${SOURCE_CACHE_TTL_SECONDS}`,
        },
      }),
    );
  }
  return value;
}

async function buildSourceBlock({ source, label, cacheKey, noCache, maxDataDate, loader, now = new Date() }) {
  const fetchedAt = new Date().toISOString();
  const freshness = freshnessFromMaxDate(maxDataDate, now);
  try {
    const data = await readCachedSource(cacheKey, noCache, loader);
    return {
      source,
      label,
      status: freshness.status,
      fetched_at: data?.fetched_at || fetchedAt,
      freshness,
      error: '',
      ...data,
    };
  } catch (err) {
    return {
      source,
      label,
      status: 'ERROR',
      fetched_at: fetchedAt,
      freshness,
      error: err.message,
    };
  }
}

async function safeRunLeadMonitor(env, opts = {}) {
  try {
    return await runLeadMonitor(env, opts);
  } catch (err) {
    return {
      success: false,
      skipped: true,
      reason: err.message,
      readOnly: true,
      alertSent: false,
      status: 'ERROR',
      label: 'Lead monitor',
      fetched_at: new Date().toISOString(),
      freshness_gate: 'OK',
      freshness_message: '',
      freshness: freshnessFromMaxDate('', opts.now || new Date()),
    };
  }
}

async function pullTrafficHealthD1(env, startDate, endExclusive) {
  const summary = {
    newProfiles: 0,
    googleOrganicProfiles: 0,
    googleAdsProfiles: 0,
    submissions: 0,
  };
  if (!env.DB) return summary;

  try {
    const row = await env.DB.prepare(`
      SELECT
        COUNT(*) AS new_profiles,
        SUM(CASE WHEN source = 'google' AND medium = 'organic' THEN 1 ELSE 0 END) AS google_organic_profiles,
        SUM(CASE WHEN source = 'googleads' THEN 1 ELSE 0 END) AS googleads_profiles
      FROM visitor_profiles
      WHERE last_seen_at >= ?
        AND first_seen_at >= ?
        AND first_seen_at < ?
    `).bind(startDate, startDate, endExclusive).first();
    summary.newProfiles = Number(row?.new_profiles || 0);
    summary.googleOrganicProfiles = Number(row?.google_organic_profiles || 0);
    summary.googleAdsProfiles = Number(row?.googleads_profiles || 0);
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) throw err;
  }

  try {
    const row = await env.DB.prepare(`
      SELECT COUNT(*) AS submissions
      FROM submissions
      WHERE +deleted = 0
        AND created_at >= ?
        AND created_at < ?
        AND ${D1_TEST_EXCLUSION_SQL}
    `).bind(startDate, endExclusive).first();
    summary.submissions = Number(row?.submissions || 0);
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) throw err;
  }

  return summary;
}

async function pullTrafficHealthGA4(env, startDate, endDate) {
  const body = await runGA4Report(env, {
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: 'sessionSource' }, { name: 'sessionMedium' }],
    metrics: [{ name: 'sessions' }, { name: 'keyEvents' }],
    limit: 100,
  }, 'GA4 source health runReport');

  const rows = {};
  for (const row of body.rows || []) {
    const source = row.dimensionValues?.[0]?.value || '';
    const medium = row.dimensionValues?.[1]?.value || '';
    rows[`${source} / ${medium}`] = {
      sessions: Number(row.metricValues?.[0]?.value || 0),
      keyEvents: Number(row.metricValues?.[1]?.value || 0),
    };
  }

  return {
    source: 'ga4_api',
    configured: true,
    googleOrganicSessions: Number(rows['google / organic']?.sessions || 0),
    googleOrganicKeyEvents: Number(rows['google / organic']?.keyEvents || 0),
    googleCpcSessions: Number(rows['google / cpc']?.sessions || 0),
    googleCpcKeyEvents: Number(rows['google / cpc']?.keyEvents || 0),
    directSessions: Number(rows['(direct) / (none)']?.sessions || 0),
    directKeyEvents: Number(rows['(direct) / (none)']?.keyEvents || 0),
  };
}

async function pullTrafficHealthAds(env, startDate, endDate) {
  const oauth = googleAdsOAuthConfig(env);
  const accessToken = await refreshGoogleAccessToken({
    ...oauth,
    refreshToken: env.GADS_REFRESH_TOKEN,
    label: 'Google Ads',
  });
  const apiVersion = cleanText(env.GOOGLE_ADS_API_VERSION || 'v24', 12);
  const customerId = normalizeAdsCustomerId(env.GADS_CUSTOMER_ID);
  const loginCustomerId = normalizeAdsCustomerId(env.GADS_LOGIN_CUSTOMER_ID);
  const query = `
    SELECT metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
    FROM campaign
    WHERE campaign.status = 'ENABLED'
      AND segments.date BETWEEN '${startDate}' AND '${endDate}'
  `;
  const body = await googleJsonFetch(`https://googleads.googleapis.com/${apiVersion}/customers/${customerId}/googleAds:searchStream`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'developer-token': env.GADS_DEVELOPER_TOKEN,
      'login-customer-id': loginCustomerId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
    label: 'Google Ads source health searchStream',
  });

  const rows = Array.isArray(body) ? body.flatMap((chunk) => chunk.results || []) : [];
  let impressions = 0;
  let clicks = 0;
  let cost = 0;
  let conversions = 0;
  for (const row of rows) {
    impressions += Number(row.metrics?.impressions || 0);
    clicks += Number(row.metrics?.clicks || 0);
    cost += Number(row.metrics?.costMicros || 0) / 1_000_000;
    conversions += Number(row.metrics?.conversions || 0);
  }
  return {
    source: 'google_ads_api',
    configured: true,
    impressions,
    clicks,
    spend: Number(cost.toFixed(2)),
    conversions: Number(conversions.toFixed(2)),
  };
}

function pctDelta(current, previous) {
  const curr = Number(current || 0);
  const prev = Number(previous || 0);
  if (!prev) return curr ? null : 0;
  return Number((((curr - prev) / prev) * 100).toFixed(1));
}

async function readTrafficHealthD1Source(env, currentWindow, previousWindow, opts = {}) {
  return buildSourceBlock({
    source: 'd1',
    label: 'D1',
    cacheKey: `traffic-health:d1:${currentWindow.start}:${currentWindow.end}:${previousWindow.start}:${previousWindow.end}`,
    noCache: opts.noCache,
    maxDataDate: currentWindow.end,
    now: opts.now,
    loader: async () => {
      const fetchedAt = new Date().toISOString();
      const [current, previous] = await runWithRetry(
        () => Promise.all([
          pullTrafficHealthD1(env, currentWindow.start, currentWindow.endExclusive),
          pullTrafficHealthD1(env, previousWindow.start, previousWindow.endExclusive),
        ]),
        'D1 traffic health',
      );
      return {
        fetched_at: fetchedAt,
        current,
        previous,
        deltas: {
          newProfilesPct: pctDelta(current.newProfiles, previous.newProfiles),
          googleOrganicProfilesPct: pctDelta(current.googleOrganicProfiles, previous.googleOrganicProfiles),
          googleAdsProfilesPct: pctDelta(current.googleAdsProfiles, previous.googleAdsProfiles),
          submissionsPct: pctDelta(current.submissions, previous.submissions),
        },
      };
    },
  });
}

async function readTrafficHealthGA4Source(env, currentWindow, previousWindow, opts = {}) {
  return buildSourceBlock({
    source: 'ga4',
    label: 'GA4',
    cacheKey: `traffic-health:ga4:${currentWindow.start}:${currentWindow.end}:${previousWindow.start}:${previousWindow.end}`,
    noCache: opts.noCache,
    maxDataDate: currentWindow.end,
    now: opts.now,
    loader: async () => {
      const fetchedAt = new Date().toISOString();
      const [current, previous] = await runWithRetry(
        () => Promise.all([
          pullTrafficHealthGA4(env, currentWindow.start, currentWindow.end),
          pullTrafficHealthGA4(env, previousWindow.start, previousWindow.end),
        ]),
        'GA4 traffic health',
      );
      return {
        fetched_at: fetchedAt,
        current,
        previous,
        deltas: {
          googleOrganicSessionsPct: pctDelta(current.googleOrganicSessions, previous.googleOrganicSessions),
          googleCpcSessionsPct: pctDelta(current.googleCpcSessions, previous.googleCpcSessions),
          directSessionsPct: pctDelta(current.directSessions, previous.directSessions),
        },
      };
    },
  });
}

async function readTrafficHealthAdsSource(env, currentWindow, previousWindow, opts = {}) {
  return buildSourceBlock({
    source: 'ads',
    label: 'Google Ads',
    cacheKey: `traffic-health:ads:${currentWindow.start}:${currentWindow.end}:${previousWindow.start}:${previousWindow.end}`,
    noCache: opts.noCache,
    maxDataDate: currentWindow.end,
    now: opts.now,
    loader: async () => {
      const fetchedAt = new Date().toISOString();
      const [current, previous] = await runWithRetry(
        () => Promise.all([
          pullTrafficHealthAds(env, currentWindow.start, currentWindow.end),
          pullTrafficHealthAds(env, previousWindow.start, previousWindow.end),
        ]),
        'Google Ads traffic health',
      );
      return {
        fetched_at: fetchedAt,
        current,
        previous,
        deltas: {
          spendPct: pctDelta(current.spend, previous.spend),
          clicksPct: pctDelta(current.clicks, previous.clicks),
          conversionsPct: pctDelta(current.conversions, previous.conversions),
        },
      };
    },
  });
}

async function buildTrafficHealthSnapshot(env, now = new Date(), noCache = false) {
  const currentWindow = buildLeadMonitorWindow({ days: 7, endOffsetDays: 1, now });
  const previousWindow = buildLeadMonitorWindow({ days: 7, endOffsetDays: 8, now });
  const sourceOpts = { now, noCache };
  const [d1, ga4, ads] = await Promise.all([
    readTrafficHealthD1Source(env, currentWindow, previousWindow, sourceOpts),
    readTrafficHealthGA4Source(env, currentWindow, previousWindow, sourceOpts),
    readTrafficHealthAdsSource(env, currentWindow, previousWindow, sourceOpts),
  ]);
  const sourceBlocks = [d1, ga4, ads];
  const topFreshness = buildTopLevelFreshness(sourceBlocks, now);
  return {
    status: summarizeSourceStatus(sourceBlocks),
    label: 'Traffic health',
    fetched_at: new Date().toISOString(),
    ...topFreshness,
    windows: {
      current: { start: currentWindow.start, end: currentWindow.end },
      previous: { start: previousWindow.start, end: previousWindow.end },
    },
    note: 'This dashboard report uses live D1, GA4 Data API, and Google Ads API reads. Native GA4 BigQuery export is helpful for the SEO warehouse, but it is not required for this admin report.',
    sources: { d1, ga4, ads },
  };
}

async function pullLeadMonitorD1(env, startDate, endExclusive) {
  const response = await env.DB.prepare(`
    SELECT id, form_type,
      CASE WHEN coalesce(attribution_gclid,'') <> '' OR coalesce(attribution_gbraid,'') <> ''
        OR coalesce(attribution_wbraid,'') <> ''
        OR (lower(coalesce(attribution_source,'')) IN ('google','googleads','google_ads')
          AND lower(coalesce(attribution_medium,'')) IN ('cpc','ppc','paid','paidsearch','paid_search'))
      THEN 1 ELSE 0 END AS paid
    FROM submissions
    WHERE +deleted = 0
      AND created_at >= ?
      AND created_at < ?
      AND ${D1_TEST_EXCLUSION_SQL}
  `).bind(startDate, endExclusive).all();

  const byType = {};
  const ids = {};
  const paidIds = [];
  for (const row of response.results || []) {
    const type = row.form_type || '(none)';
    byType[type] = (byType[type] || 0) + 1;
    (ids[type] = ids[type] || []).push(row.id);
    if (Number(row.paid)) paidIds.push(row.id);
  }
  return { byType, ids, paidIds };
}

// Alert-dedupe bookkeeping lives in its own table; the monitor never writes lead data.
async function ensureLeadMonitorAlertTable(env) {
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS lead_monitor_alerted (alert_key TEXT PRIMARY KEY, alerted_at TEXT NOT NULL)'
  ).run();
}

async function readAlertedLeadMonitorKeys(env, alerts = []) {
  const keys = [...new Set(alerts.flatMap((alert) => alert.keys || []))];
  const seen = new Set();
  if (!keys.length) return seen;
  await ensureLeadMonitorAlertTable(env);
  for (let i = 0; i < keys.length; i += 90) {
    const chunk = keys.slice(i, i + 90);
    const rows = await env.DB.prepare(
      `SELECT alert_key FROM lead_monitor_alerted WHERE alert_key IN (${chunk.map(() => '?').join(',')})`
    ).bind(...chunk).all();
    for (const row of rows.results || []) seen.add(row.alert_key);
  }
  return seen;
}

async function recordAlertedLeadMonitorKeys(env, alerts = []) {
  const keys = [...new Set(alerts.flatMap((alert) => alert.newKeys || []))];
  if (!keys.length) return;
  await ensureLeadMonitorAlertTable(env);
  const now = new Date().toISOString();
  const stmt = env.DB.prepare('INSERT OR IGNORE INTO lead_monitor_alerted (alert_key, alerted_at) VALUES (?, ?)');
  await env.DB.batch(keys.map((key) => stmt.bind(key, now)));
}

async function pullLeadMonitorGA4(env, startDate, endDate) {
  const payload = {
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: 'customEvent:lead_form' }],
    metrics: [{ name: 'eventCount' }],
    dimensionFilter: {
      filter: {
        fieldName: 'eventName',
        stringFilter: { matchType: 'EXACT', value: 'generate_lead', caseSensitive: false },
      },
    },
    limit: 100,
  };
  const body = await runGA4Report(env, payload, 'GA4 runReport');

  const dimHeaders = (body.dimensionHeaders || []).map((h) => h.name);
  const metHeaders = (body.metricHeaders || []).map((h) => h.name);
  const byForm = {};
  for (const row of body.rows || []) {
    const out = {};
    (row.dimensionValues || []).forEach((v, i) => { out[dimHeaders[i]] = v.value; });
    (row.metricValues || []).forEach((v, i) => { out[metHeaders[i]] = v.value; });
    byForm[out['customEvent:lead_form'] || '(not set)'] = Number(out.eventCount || 0);
  }
  return byForm;
}

async function pullLeadMonitorAds(env, startDate, endDate) {
  const oauth = googleAdsOAuthConfig(env);
  const accessToken = await refreshGoogleAccessToken({
    ...oauth,
    refreshToken: env.GADS_REFRESH_TOKEN,
    label: 'Google Ads',
  });
  const apiVersion = cleanText(env.GOOGLE_ADS_API_VERSION || 'v24', 12);
  const customerId = normalizeAdsCustomerId(env.GADS_CUSTOMER_ID);
  const loginCustomerId = normalizeAdsCustomerId(env.GADS_LOGIN_CUSTOMER_ID);
  const search = async (query) => {
    const body = await googleJsonFetch(`https://googleads.googleapis.com/${apiVersion}/customers/${customerId}/googleAds:searchStream`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'developer-token': env.GADS_DEVELOPER_TOKEN,
        'login-customer-id': loginCustomerId,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
      label: 'Google Ads searchStream',
    });
    return Array.isArray(body) ? body.flatMap((chunk) => chunk.results || []) : [];
  };
  const [convRows, costRows] = await Promise.all([
    search(`
      SELECT segments.conversion_action_name, metrics.conversions, metrics.all_conversions
      FROM campaign
      WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'
        AND metrics.all_conversions > 0
    `),
    search(`
      SELECT metrics.cost_micros
      FROM customer
      WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'
    `),
  ]);

  const byAction = {};
  for (const row of convRows) {
    const name = row.segments?.conversionActionName || '(unknown)';
    byAction[name] = (byAction[name] || 0) + Number(row.metrics?.conversions || 0);
  }
  const spend = costRows.reduce((sum, row) => sum + Number(row.metrics?.costMicros || 0), 0) / 1e6;
  return { byAction, spend };
}

async function readLeadMonitorD1Source(env, window, opts = {}) {
  return buildSourceBlock({
    source: 'd1',
    label: 'D1',
    cacheKey: `lead-monitor:d1:${window.start}:${window.end}`,
    noCache: opts.noCache,
    maxDataDate: window.end,
    now: opts.now,
    loader: async () => {
      const d1 = await runWithRetry(
        () => pullLeadMonitorD1(env, window.start, window.endExclusive),
        'D1 lead monitor',
      );
      return { fetched_at: new Date().toISOString(), data: d1.byType, ids: d1.ids, paidIds: d1.paidIds };
    },
  });
}

async function readLeadMonitorGA4Source(env, window, opts = {}) {
  return buildSourceBlock({
    source: 'ga4',
    label: 'GA4',
    cacheKey: `lead-monitor:ga4:${window.start}:${window.end}`,
    noCache: opts.noCache,
    maxDataDate: window.end,
    now: opts.now,
    loader: async () => ({
      fetched_at: new Date().toISOString(),
      data: await runWithRetry(
        () => pullLeadMonitorGA4(env, window.start, window.end),
        'GA4 lead monitor',
      ),
    }),
  });
}

async function readLeadMonitorAdsSource(env, window, opts = {}) {
  return buildSourceBlock({
    source: 'ads',
    label: 'Google Ads',
    cacheKey: `lead-monitor:ads:${window.start}:${window.end}`,
    noCache: opts.noCache,
    maxDataDate: window.end,
    now: opts.now,
    loader: async () => {
      const ads = await runWithRetry(
        () => pullLeadMonitorAds(env, window.start, window.end),
        'Google Ads lead monitor',
      );
      return { fetched_at: new Date().toISOString(), data: ads.byAction, spend: ads.spend };
    },
  });
}

async function refreshGoogleAccessToken({ clientId, clientSecret, refreshToken, tokenUri, label }) {
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(`${label || 'Google'} OAuth refresh is not configured`);
  }
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const parsed = await googleJsonFetch(tokenUri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    label: `${label || 'Google'} token refresh`,
  });
  if (!parsed.access_token) throw new Error(`${label || 'Google'} token refresh returned no access_token`);
  return parsed.access_token;
}

function pemToArrayBuffer(pem) {
  const base64 = String(pem || '').replace(/-----BEGIN PRIVATE KEY-----/, '').replace(/-----END PRIVATE KEY-----/, '').replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function getServiceAccountAccessToken(serviceAccountJson, scope, label) {
  let serviceAccount;
  try {
    serviceAccount = JSON.parse(serviceAccountJson);
  } catch (err) {
    throw new Error(`${label || 'Google'} service account JSON could not be parsed`);
  }
  if (!serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error(`${label || 'Google'} service account JSON is missing client_email/private_key`);
  }

  const tokenUri = serviceAccount.token_uri || 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(JSON.stringify({
    iss: serviceAccount.client_email,
    scope,
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  })).toString('base64url');
  const signingInput = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(serviceAccount.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput),
  );
  const assertion = `${signingInput}.${Buffer.from(new Uint8Array(signature)).toString('base64url')}`;
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });
  const parsed = await googleJsonFetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    label: `${label || 'Google'} service account token`,
  });
  if (!parsed.access_token) throw new Error(`${label || 'Google'} service account token returned no access_token`);
  return parsed.access_token;
}

async function googleJsonFetch(url, options) {
  const label = options.label || 'Google API';
  const { label: _label, ...fetchOptions } = options;
  const response = await fetch(url, fetchOptions);
  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch (err) {
    parsed = { raw: text };
  }
  if (!response.ok) {
    const requestId = response.headers.get('request-id') || response.headers.get('google-ads-request-id') || '';
    const reason = cleanText(parsed?.error?.message || '', 300);
    throw new Error(`${label} ${response.status}${requestId ? ` request-id ${requestId}` : ''}${reason ? `: ${reason}` : ''}`);
  }
  return parsed;
}

function googleAdsOAuthConfig(env) {
  return {
    clientId: env.GADS_CLIENT_ID,
    clientSecret: env.GADS_CLIENT_SECRET,
    tokenUri: env.GADS_TOKEN_URI || 'https://oauth2.googleapis.com/token',
  };
}

function resolveGA4PropertyId(env) {
  const property = cleanText(env.GA4_PROPERTY_ID, 80);
  if (!property) throw new Error('GA4_PROPERTY_ID is not configured');
  return property;
}

async function runGA4Report(env, payload, label = 'GA4 runReport') {
  const property = resolveGA4PropertyId(env);
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`;
  if (!env.GA4_SA_JSON) throw new Error('GA4_SA_JSON is not configured');
  const accessToken = await getServiceAccountAccessToken(
    env.GA4_SA_JSON,
    'https://www.googleapis.com/auth/analytics.readonly',
    'GA4',
  );
  return await googleJsonFetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    label,
  });
}

function missingLeadMonitorConfig(env, opts = {}) {
  const missing = [];
  if (!env.DB) missing.push('DB');
  const ads = googleAdsOAuthConfig(env);
  if (!env.GA4_PROPERTY_ID) missing.push('GA4_PROPERTY_ID');
  if (!env.GA4_SA_JSON) missing.push('GA4_SA_JSON');
  if (!ads.clientId) missing.push('GADS_CLIENT_ID');
  if (!ads.clientSecret) missing.push('GADS_CLIENT_SECRET');
  if (!env.GADS_REFRESH_TOKEN) missing.push('GADS_REFRESH_TOKEN');
  if (!env.GADS_DEVELOPER_TOKEN) missing.push('GADS_DEVELOPER_TOKEN');
  if (!env.GADS_LOGIN_CUSTOMER_ID) missing.push('GADS_LOGIN_CUSTOMER_ID');
  if (!env.GADS_CUSTOMER_ID) missing.push('GADS_CUSTOMER_ID');
  if (opts.sendAlert && !env.RESEND_API_KEY) missing.push('RESEND_API_KEY');
  return missing;
}

async function sendLeadMonitorAlert(env, report, ctx, meta = {}) {
  // Subject reflects only the fresh (not yet alerted) findings.
  const status = meta.status || leadReconciliationVerdict(report).status;
  const title = status === 'CRITICAL'
    ? 'Dolphin CRITICAL: lead tracking drift'
    : status === 'WARN'
      ? 'Dolphin warning: lead tracking drift'
      : 'Dolphin lead monitor check';
  const dashboardUrl = adminDashboardUrl(env);
  const reconciliationText = formatLeadReconciliationText(report, ctx);
  const text = [
    title,
    '',
    `Source: ${meta.source || 'scheduled'}${meta.forced ? ' (forced send)' : ''}`,
    'Read-only check: no lead data, GA4, Google Ads, Cloudflare, or site settings were changed. Only new findings trigger this email.',
    '',
    reconciliationText,
    '',
    `Dashboard: ${dashboardUrl}`,
  ].join('\n');
  const html = `
    <div style="font-family:Arial,sans-serif;color:#1f2937;max-width:780px;line-height:1.45;">
      <div style="border-bottom:4px solid #c9a45c;padding-bottom:12px;margin-bottom:18px;">
        <p style="margin:0 0 4px;color:#64748b;font-size:13px;text-transform:uppercase;letter-spacing:.04em;">Dolphin lead monitor</p>
        <h2 style="color:#0a2540;margin:0;font-size:24px;">${esc(title)}</h2>
      </div>
      <p style="margin:0 0 14px;color:#475569;">Read-only check. No lead data, GA4, Google Ads, Cloudflare, or site settings were changed. Only new findings trigger this email.</p>
      <pre style="white-space:pre-wrap;background:#f8fafc;border:1px solid #d9e2ec;border-radius:8px;padding:14px 16px;font-size:13px;line-height:1.45;">${esc(reconciliationText)}</pre>
      <p style="margin:24px 0 8px;">
        <a href="${esc(dashboardUrl)}" style="display:inline-block;background:#0a2540;color:#fff;text-decoration:none;padding:11px 16px;border-radius:6px;font-weight:bold;">Open Dolphin dashboard</a>
      </p>
    </div>
  `;
  await sendLeadMonitorEmail(env, title, text, html);
}

async function sendLeadMonitorFailureAlert(env, error, scheduledTime) {
  if (!env.RESEND_API_KEY) return;
  const title = 'Dolphin lead monitor failed';
  const when = scheduledTime ? scheduledTime.toISOString() : new Date().toISOString();
  const text = [
    title,
    '',
    `When: ${when}`,
    'The scheduled read-only lead monitor could not complete, so D1, GA4, and Google Ads were not reconciled.',
    '',
    `Error: ${error.message}`,
    '',
    `Dashboard: ${adminDashboardUrl(env)}`,
  ].join('\n');
  const html = `
    <div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;">
      <h2 style="color:#9f1239;margin:0 0 12px;">${esc(title)}</h2>
      <p>The scheduled read-only lead monitor could not complete, so D1, GA4, and Google Ads were not reconciled.</p>
      <pre style="white-space:pre-wrap;background:#fff1f2;border:1px solid #fecdd3;border-radius:8px;padding:14px 16px;">${esc(error.message)}</pre>
      <p><a href="${esc(adminDashboardUrl(env))}" style="color:#145c9e;">Open Dolphin dashboard</a></p>
    </div>
  `;
  await sendLeadMonitorEmail(env, title, text, html);
}

async function sendLeadMonitorEmail(env, subject, text, html) {
  if (!env.RESEND_API_KEY) return false;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'Dolphin Lead Monitor <noreply@dolphincentrifuge.com>',
      to: leadMonitorRecipients(env),
      subject,
      text,
      html,
    }),
  });
  if (!response.ok) {
    console.error('Lead monitor alert email error:', { status: response.status });
  }
  return response.ok;
}

function leadMonitorRecipients(env) {
  return staffAlertRecipients(env, env && env.LEAD_MONITOR_ALERT_TO);
}

// Every website form email (contact, quote, parts, returning-customer alert) goes only to the
// people in FORM_NOTIFY_TO (wrangler.toml). Owner rule 2026-12-16: Dan and Sanjay only. Not sales@,
// because that address also copies other staff. The fallback below is only for a missing var.
const FORM_NOTIFY_DEFAULT = 'DEvans@dolphincentrifuge.com';

function formNotifyRecipients(env) {
  const raw = cleanText((env && env.FORM_NOTIFY_TO) || FORM_NOTIFY_DEFAULT, 1000);
  return raw.split(/[;,]/).map((item) => item.trim()).filter(Boolean);
}

// Lead-monitor and visitor-return alerts use the same people. A blank address, or the old
// sales@ default still saved on older visitor profiles, means "the form recipients".
function staffAlertRecipients(env, stored) {
  const list = cleanText(stored || '', 1000).split(/[;,]/).map((item) => item.trim()).filter(Boolean)
    .filter((item) => item.toLowerCase() !== 'sales@dolphincentrifuge.com');
  return list.length ? list : formNotifyRecipients(env);
}

function truthyParam(value) {
  return /^(1|true|yes|send)$/i.test(String(value || '').trim());
}

async function handleAdminPages(request, env) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }
  const out = { success: true, top: [], entry: [], exit: [] };
  try {
    const f = buildDateFilter(request, 'created_at', EVENT_WINDOW);
    const where = `event_type = 'pageview'${f.clause}`;
    const tolerate = (e) => { if (!isMissingColumnError(e) && !isMissingTableError(e)) throw e; };

    // Top pages — by sessions touching the page.
    try {
      const r = await env.DB.prepare(
        `SELECT page_path AS page, COUNT(*) AS pageviews, COUNT(DISTINCT session_id) AS sessions
         FROM visitor_events WHERE ${where}
         GROUP BY page_path ORDER BY sessions DESC, pageviews DESC LIMIT 50`
      ).bind(...f.binds).all();
      out.top = r.results || [];
    } catch (e) { tolerate(e); }

    // Entry pages (first pageview per session) + bounce (single-pageview sessions).
    try {
      const r = await env.DB.prepare(
        `WITH ranked AS (
           SELECT session_id, page_path,
             COUNT(*) OVER (PARTITION BY session_id) AS pv_count,
             ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at ASC, id ASC) AS rn
           FROM visitor_events WHERE ${where}
         )
         SELECT page_path AS page, COUNT(*) AS sessions,
                SUM(CASE WHEN pv_count = 1 THEN 1 ELSE 0 END) AS bounced
         FROM ranked WHERE rn = 1
         GROUP BY page_path ORDER BY sessions DESC LIMIT 50`
      ).bind(...f.binds).all();
      out.entry = r.results || [];
    } catch (e) { tolerate(e); }

    // Exit pages (last pageview per session).
    try {
      const r = await env.DB.prepare(
        `WITH ranked AS (
           SELECT session_id, page_path,
             ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, id DESC) AS rn
           FROM visitor_events WHERE ${where}
         )
         SELECT page_path AS page, COUNT(*) AS sessions
         FROM ranked WHERE rn = 1
         GROUP BY page_path ORDER BY sessions DESC LIMIT 50`
      ).bind(...f.binds).all();
      out.exit = r.results || [];
    } catch (e) { tolerate(e); }

    return new Response(JSON.stringify(out), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('Admin pages error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function handleAdminVisitorUpdate(request, env, visitorId) {
  if (!(await isAdminAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  const cleanVisitorId = cleanText(visitorId, 140);
  if (!cleanVisitorId) {
    return new Response(JSON.stringify({ error: 'Missing visitor id' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  let body = {};
  try {
    body = await readJsonRequest(request);
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  const label = cleanText(body.label, 160);
  const contactName = cleanText(body.contact_name, 200);
  const contactCompany = cleanText(body.contact_company, 200);
  const contactEmail = cleanText(body.contact_email, 200).toLowerCase();
  const contactPhone = cleanText(body.contact_phone, 80);
  const identitySource = cleanText(body.identity_source || 'manual', 80);
  const identityConfidence = cleanText(body.identity_confidence || 'manual-confirmed', 80);
  const alertEnabled = body.alert_enabled ? 1 : 0;
  const alertEmail = cleanText(body.alert_email || '', 180);
  const notes = cleanText(body.notes, 1000);
  // grade: 'A' | 'B' | 'C' sets it; any other explicit value ('' / 'none') clears it.
  // When the `grade` key is ABSENT from the body, grade is left untouched — a plain
  // "Save Visitor" must never wipe a grade set via the inline grade control.
  const gradeProvided = body.grade !== undefined;
  const grade = (body.grade === 'A' || body.grade === 'B' || body.grade === 'C') ? body.grade : null;
  const now = new Date().toISOString();

  const writeWithGrade = () => env.DB.prepare(`
    INSERT INTO visitor_profiles (
      visitor_id, first_seen_at, last_seen_at,
      label, contact_name, contact_company, contact_email, contact_phone,
      identity_source, identity_confidence, identity_updated_at,
      alert_enabled, alert_email, notes, grade
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(visitor_id) DO UPDATE SET
      label = excluded.label,
      contact_name = excluded.contact_name,
      contact_company = excluded.contact_company,
      contact_email = excluded.contact_email,
      contact_phone = excluded.contact_phone,
      identity_source = excluded.identity_source,
      identity_confidence = excluded.identity_confidence,
      identity_updated_at = excluded.identity_updated_at,
      alert_enabled = excluded.alert_enabled,
      alert_email = excluded.alert_email,
      notes = excluded.notes,
      grade = CASE WHEN excluded.grade IN ('A','B','C') THEN excluded.grade ELSE NULL END
  `).bind(
    cleanVisitorId, now, now, label, contactName, contactCompany,
    contactEmail, contactPhone, identitySource, identityConfidence,
    now, alertEnabled, alertEmail, notes, grade
  ).run();

  const writeWithoutGrade = () => env.DB.prepare(`
    INSERT INTO visitor_profiles (
      visitor_id, first_seen_at, last_seen_at,
      label, contact_name, contact_company, contact_email, contact_phone,
      identity_source, identity_confidence, identity_updated_at,
      alert_enabled, alert_email, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(visitor_id) DO UPDATE SET
      label = excluded.label,
      contact_name = excluded.contact_name,
      contact_company = excluded.contact_company,
      contact_email = excluded.contact_email,
      contact_phone = excluded.contact_phone,
      identity_source = excluded.identity_source,
      identity_confidence = excluded.identity_confidence,
      identity_updated_at = excluded.identity_updated_at,
      alert_enabled = excluded.alert_enabled,
      alert_email = excluded.alert_email,
      notes = excluded.notes
  `).bind(
    cleanVisitorId, now, now, label, contactName, contactCompany,
    contactEmail, contactPhone, identitySource, identityConfidence,
    now, alertEnabled, alertEmail, notes
  ).run();

  try {
    if (gradeProvided) await writeWithGrade();
    else await writeWithoutGrade();

    return new Response(JSON.stringify({ success: true }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    if (gradeProvided && isMissingColumnError(err)) {
      // grade column not yet migrated — retry without it
      try {
        await writeWithoutGrade();
        return new Response(JSON.stringify({ success: true }), {
          status: 200, headers: CORS_HEADERS,
        });
      } catch (fallbackErr) {
        console.error('Admin visitor update fallback error:', fallbackErr.message);
        return new Response(JSON.stringify({ error: 'Database error' }), {
          status: 500, headers: CORS_HEADERS,
        });
      }
    }
    console.error('Admin visitor update error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error' }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── ADMIN: Weekly growth-ops report ──────────────────────────
function readReportDays(request, fallback = 7) {
  const url = new URL(request.url);
  return Math.min(90, Math.max(1, Number(url.searchParams.get('days') || fallback)));
}

// Optional `?end=YYYY-MM-DD` for the read-only GA4/Ads weekly routes.
// Without it those routes can only ever report a window ending today, which makes
// backfilling a missed week impossible. Strictly validated (calendar-checked, never
// in the future) and only ever interpolated as a BigQuery DATE literal, so it cannot
// carry SQL. Returns '' when absent/invalid, which keeps the original CURRENT_DATE()
// behaviour byte-for-byte.
function readReportEndDate(request) {
  const raw = String(new URL(request.url).searchParams.get('end') || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) return '';
  if (raw > new Date().toISOString().slice(0, 10)) return '';
  return raw;
}

// BigQuery expression for the end of the reporting window.
const reportEndDateSql = (endDate) => (endDate ? `DATE('${endDate}')` : 'CURRENT_DATE()');

function reportUnauthorizedResponse() {
  return new Response(JSON.stringify({ error: 'Unauthorized' }), {
    status: 401,
    headers: CORS_HEADERS,
  });
}

function parseBigQueryCell(cell, field) {
  const value = cell?.v;
  if (value === undefined || value === null) return null;
  const type = String(field?.type || '').toUpperCase();
  if (type === 'INTEGER' || type === 'INT64') return Number(value);
  if (['FLOAT', 'FLOAT64', 'NUMERIC', 'BIGNUMERIC'].includes(type)) return Number(value);
  if (type === 'BOOLEAN' || type === 'BOOL') return value === true || value === 'true';
  return String(value);
}

function parseBigQueryRows(body) {
  const fields = body?.schema?.fields || [];
  return (body?.rows || []).map((row) => Object.fromEntries(
    (row.f || []).map((cell, index) => [fields[index]?.name || `field_${index}`, parseBigQueryCell(cell, fields[index])]),
  ));
}

async function runBigQueryQuery(env, query, label, maxResults = 1000, queryParameters = null) {
  if (!env.GA4_SA_JSON) throw new Error('GA4_SA_JSON is not configured for BigQuery reads');
  const projectId = cleanText(env.BIGQUERY_PROJECT_ID || BIGQUERY_PROJECT_ID, 120) || BIGQUERY_PROJECT_ID;
  const accessToken = await getServiceAccountAccessToken(
    env.GA4_SA_JSON,
    'https://www.googleapis.com/auth/bigquery.readonly',
    'BigQuery',
  );
  const body = await googleJsonFetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/queries`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      useLegacySql: false,
      maxResults,
      timeoutMs: SOURCE_TIMEOUT_MS,
      ...(queryParameters ? { parameterMode: 'NAMED', queryParameters } : {}),
    }),
    label,
  });
  if (body.jobComplete === false) throw new Error(`${label || 'BigQuery query'} did not complete within timeout`);
  return {
    rows: parseBigQueryRows(body),
    jobReference: body.jobReference || null,
    totalRows: Number(body.totalRows || 0),
    totalBytesProcessed: Number(body.totalBytesProcessed || 0),
  };
}

function utcDateDaysAgo(daysAgo) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - Math.max(0, Number(daysAgo || 0)));
  return date.toISOString().slice(0, 10);
}

function ga4MetricValue(row, index) {
  return Number(row?.metricValues?.[index]?.value || 0);
}

function ga4DimensionValue(row, index) {
  return row?.dimensionValues?.[index]?.value || '';
}

function shouldUseGa4ApiFallback(summary, days) {
  const nativeDataDays = Number(summary?.data_days || 0);
  return Number(days || 0) > 1 && nativeDataDays < Number(days || 0);
}

async function readGa4WeeklyFromApi(env, days, generatedAt, requestedEndDate = '') {
  const intervalDays = days - 1;
  const endDate = requestedEndDate || utcDateDaysAgo(0);
  const startDate = new Date(`${endDate}T00:00:00Z`);
  startDate.setUTCDate(startDate.getUTCDate() - intervalDays);
  const startDateIso = startDate.toISOString().slice(0, 10);
  const eventNameFilter = {
    filter: {
      fieldName: 'eventName',
      inListFilter: { values: ['page_view', 'generate_lead', 'phone_call_click', 'email_click'] },
    },
  };

  const [summaryBody, eventBody, pageBody] = await Promise.all([
    runGA4Report(env, {
      dateRanges: [{ startDate: startDateIso, endDate }],
      metrics: [{ name: 'screenPageViews' }, { name: 'totalUsers' }],
    }, 'GA4 weekly fallback summary'),
    runGA4Report(env, {
      dateRanges: [{ startDate: startDateIso, endDate }],
      dimensions: [{ name: 'eventName' }],
      metrics: [{ name: 'eventCount' }],
      dimensionFilter: eventNameFilter,
      limit: 20,
    }, 'GA4 weekly fallback event counts'),
    runGA4Report(env, {
      dateRanges: [{ startDate: startDateIso, endDate }],
      dimensions: [{ name: 'pageLocation' }, { name: 'eventName' }],
      metrics: [{ name: 'eventCount' }, { name: 'totalUsers' }],
      dimensionFilter: eventNameFilter,
      limit: 1000,
    }, 'GA4 weekly fallback rows'),
  ]);

  const eventCounts = {};
  for (const row of eventBody.rows || []) {
    eventCounts[ga4DimensionValue(row, 0)] = ga4MetricValue(row, 0);
  }

  const pageRows = new Map();
  for (const row of pageBody.rows || []) {
    const pageLocation = ga4DimensionValue(row, 0) || '(not set)';
    const eventName = ga4DimensionValue(row, 1);
    const entry = pageRows.get(pageLocation) || {
      landing_page: pageLocation,
      pageviews: 0,
      users: 0,
      generate_leads: 0,
    };
    if (eventName === 'page_view') {
      entry.pageviews += ga4MetricValue(row, 0);
      entry.users = Math.max(entry.users, ga4MetricValue(row, 1));
    } else if (eventName === 'generate_lead') {
      entry.generate_leads += ga4MetricValue(row, 0);
    }
    pageRows.set(pageLocation, entry);
  }

  const summaryRow = summaryBody.rows?.[0] || {};
  const rows = Array.from(pageRows.values())
    .filter((row) => row.pageviews > 0 || row.generate_leads > 0)
    .sort((a, b) => (b.pageviews - a.pageviews) || (b.generate_leads - a.generate_leads))
    .slice(0, 100);

  return {
    success: true,
    source: 'ga4_data_api_fallback',
    generated_at: generatedAt,
    pulled_at: generatedAt,
    max_data_date: endDate,
    window_days: days,
    window_end: endDate,
    counts: {
      pageviews: ga4MetricValue(summaryRow, 0),
      users: ga4MetricValue(summaryRow, 1),
      generate_leads: eventCounts.generate_lead || 0,
      phone_clicks: eventCounts.phone_call_click || 0,
      email_clicks: eventCounts.email_click || 0,
    },
    rows,
  };
}

async function handleAdminGa4Weekly(request, env) {
  // Read-only weekly feed: the read-only report token is sufficient, exactly as for
  // /admin/api/weekly-report. Mutating routes keep their DC_ADMIN-only guard.
  if (!(await isWeeklyReportAuthorized(request, env))) return reportUnauthorizedResponse();

  const days = readReportDays(request, 7);
  const endDate = readReportEndDate(request);
  const endDateSql = reportEndDateSql(endDate);
  const intervalDays = days - 1;
  const generatedAt = new Date().toISOString();
  const dailyTable = `\`${BIGQUERY_PROJECT_ID}.analytics_536974508.events_*\``;
  const intradayTable = `\`${BIGQUERY_PROJECT_ID}.analytics_536974508.events_intraday_*\``;
  const startDateSql = `DATE_SUB(${endDateSql}, INTERVAL ${intervalDays} DAY)`;
  const windowEventsSql = `
      WITH ga4_window_events AS (
        SELECT event_timestamp, event_date, event_name, user_pseudo_id, event_params
        FROM ${dailyTable}
        WHERE _TABLE_SUFFIX BETWEEN FORMAT_DATE('%Y%m%d', ${startDateSql})
                                AND FORMAT_DATE('%Y%m%d', LEAST(${endDateSql}, DATE_SUB(CURRENT_DATE(), INTERVAL 1 DAY)))
        UNION ALL
        SELECT event_timestamp, event_date, event_name, user_pseudo_id, event_params
        FROM ${intradayTable}
        WHERE _TABLE_SUFFIX = FORMAT_DATE('%Y%m%d', CURRENT_DATE())
          AND ${endDateSql} = CURRENT_DATE()
          AND CURRENT_DATE() BETWEEN ${startDateSql} AND ${endDateSql}
      )
  `;

  try {
    const summarySql = `
      ${windowEventsSql}
      SELECT
        FORMAT_TIMESTAMP('%FT%TZ', MAX(TIMESTAMP_MICROS(event_timestamp))) AS pulled_at,
        CAST(MAX(PARSE_DATE('%Y%m%d', event_date)) AS STRING) AS max_data_date,
        COUNTIF(event_name = 'page_view') AS pageviews,
        COUNT(DISTINCT user_pseudo_id) AS users,
        COUNTIF(event_name = 'generate_lead') AS generate_leads,
        COUNTIF(event_name = 'phone_call_click') AS phone_clicks,
        COUNTIF(event_name = 'email_click') AS email_clicks,
        COUNT(DISTINCT event_date) AS data_days
      FROM ga4_window_events
    `;
    const landingSql = `
      ${windowEventsSql},
      events AS (
        SELECT
          event_name,
          user_pseudo_id,
          COALESCE((SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'page_location'), '(not set)') AS page_location
        FROM ga4_window_events
      )
      SELECT
        page_location AS landing_page,
        COUNTIF(event_name = 'page_view') AS pageviews,
        COUNT(DISTINCT user_pseudo_id) AS users,
        COUNTIF(event_name = 'generate_lead') AS generate_leads
      FROM events
      GROUP BY landing_page
      HAVING pageviews > 0 OR generate_leads > 0
      ORDER BY pageviews DESC, generate_leads DESC
      LIMIT 100
    `;
    const summaryResult = await runBigQueryQuery(env, summarySql, 'GA4 weekly BigQuery summary', 10);
    const summary = summaryResult.rows[0] || {};
    if (shouldUseGa4ApiFallback(summary, days)) {
      return new Response(JSON.stringify(await readGa4WeeklyFromApi(env, days, generatedAt, endDate)), {
        status: 200, headers: CORS_HEADERS,
      });
    }

    const rowsResult = await runBigQueryQuery(env, landingSql, 'GA4 weekly BigQuery rows', 100);
    return new Response(JSON.stringify({
      success: true,
      source: 'ga4_native_bigquery_export',
      generated_at: generatedAt,
      pulled_at: summary.pulled_at || generatedAt,
      max_data_date: summary.max_data_date || '',
      window_days: days,
      window_end: endDate || utcDateDaysAgo(0),
      counts: {
        pageviews: summary.pageviews || 0,
        users: summary.users || 0,
        generate_leads: summary.generate_leads || 0,
        phone_clicks: summary.phone_clicks || 0,
        email_clicks: summary.email_clicks || 0,
      },
      rows: rowsResult.rows,
    }), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('GA4 weekly report error:', err.message);
    return new Response(JSON.stringify({ success: false, error: 'GA4 weekly report error', detail: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function handleAdminGscWeekly(request, env) {
  if (!(await isAdminAuthorized(request, env))) return reportUnauthorizedResponse();

  const days = readReportDays(request, 7);
  const intervalDays = days - 1;
  const generatedAt = new Date().toISOString();

  try {
    const summarySql = `
      SELECT
        FORMAT_TIMESTAMP('%FT%TZ', (SELECT MAX(publish_time) FROM \`${BIGQUERY_PROJECT_ID}.searchconsole_dolphincentrifuge.ExportLog\`)) AS pulled_at,
        CAST(MAX(data_date) AS STRING) AS max_data_date,
        SUM(clicks) AS clicks,
        SUM(impressions) AS impressions,
        ROUND(SAFE_DIVIDE(SUM(clicks), SUM(impressions)) * 100, 2) AS ctr_pct,
        ROUND(SAFE_DIVIDE(SUM(sum_position), SUM(impressions)) + 1, 1) AS avg_position,
        SUM(IF(query IS NULL, clicks, 0)) AS anonymized_clicks,
        SUM(IF(query IS NULL, impressions, 0)) AS anonymized_impressions
      FROM \`${BIGQUERY_PROJECT_ID}.searchconsole_dolphincentrifuge.searchdata_url_impression\`
      WHERE data_date BETWEEN DATE_SUB(CURRENT_DATE(), INTERVAL ${intervalDays} DAY) AND CURRENT_DATE()
        AND search_type = 'WEB'
    `;
    const rowsSql = `
      SELECT
        COALESCE(query, '(anonymized)') AS query,
        url,
        SUM(clicks) AS clicks,
        SUM(impressions) AS impressions,
        ROUND(SAFE_DIVIDE(SUM(clicks), SUM(impressions)) * 100, 2) AS ctr_pct,
        ROUND(SAFE_DIVIDE(SUM(sum_position), SUM(impressions)) + 1, 1) AS avg_position
      FROM \`${BIGQUERY_PROJECT_ID}.searchconsole_dolphincentrifuge.searchdata_url_impression\`
      WHERE data_date BETWEEN DATE_SUB(CURRENT_DATE(), INTERVAL ${intervalDays} DAY) AND CURRENT_DATE()
        AND search_type = 'WEB'
        AND query IS NOT NULL
      GROUP BY query, url
      ORDER BY clicks DESC, impressions DESC
      LIMIT 150
    `;
    const [summaryResult, rowsResult] = await Promise.all([
      runBigQueryQuery(env, summarySql, 'GSC weekly BigQuery summary', 10),
      runBigQueryQuery(env, rowsSql, 'GSC weekly BigQuery rows', 150),
    ]);
    const summary = summaryResult.rows[0] || {};
    return new Response(JSON.stringify({
      success: true,
      source: 'gsc_native_bulk_export',
      generated_at: generatedAt,
      pulled_at: summary.pulled_at || generatedAt,
      max_data_date: summary.max_data_date || '',
      window_days: days,
      counts: {
        clicks: summary.clicks || 0,
        impressions: summary.impressions || 0,
        ctr_pct: summary.ctr_pct || 0,
        avg_position: summary.avg_position || 0,
        // Google hides rare queries; their clicks still count in the totals above but have no keyword row below.
        anonymized_clicks: summary.anonymized_clicks || 0,
        anonymized_impressions: summary.anonymized_impressions || 0,
      },
      rows: rowsResult.rows,
    }), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('GSC weekly report error:', err.message);
    return new Response(JSON.stringify({ success: false, error: 'GSC weekly report error', detail: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── Dashboard read cache ────────────────────────────────────
// The summary tiles and the Pages report each scan the whole date range of visitor_events, and D1 bills every row
// read against the forms Worker's daily share (read-meter.js). Before this cache a handful of dashboard loads in one
// day used the whole 250,000-row dashboard share and locked the dashboard until 00:00 UTC (2026-12-16). Answers are
// now kept in the Cloudflare edge cache: 10 minutes when the range includes today, 6 hours for a range that has ended.
// The key is a synthetic .invalid URL (same pattern as sourceCacheRequest), so nothing outside this Worker can read it,
// and auth is always checked before the cache is touched. ?fresh=1 skips the cached copy.
const ADMIN_CACHE_LIVE_SECONDS = 10 * 60;
const ADMIN_CACHE_CLOSED_SECONDS = 6 * 60 * 60;
const SEO_TREND_CACHE_SECONDS = 60 * 60;

export function adminRangeCacheSeconds(request, today = new Date().toISOString().slice(0, 10)) {
  const end = new URL(request.url).searchParams.get('end');
  return end && ISO_DATE_RE.test(end) && end < today ? ADMIN_CACHE_CLOSED_SECONDS : ADMIN_CACHE_LIVE_SECONDS;
}

export function adminCacheKey(request) {
  const url = new URL(request.url);
  url.searchParams.delete('fresh');
  url.searchParams.sort();
  const query = url.searchParams.toString();
  return new Request(`https://dolphin-admin-cache.invalid${url.pathname}${query ? `?${query}` : ''}`);
}

// Never a blank dashboard (owner order 2026-12-16): every good answer also goes into a 30-day "saved copy". If the live read
// fails (the daily read share is used up, or D1 errors), the saved copy is served with X-Admin-Stale-At, and the page says so.
// ttlSeconds 0 = no short-term cache (lists that change when you grade or tag), saved copy only.
const ADMIN_SAVED_COPY_SECONDS = 30 * 24 * 60 * 60;

export function adminSavedCopyKey(request) {
  const key = new URL(adminCacheKey(request).url);
  key.hostname = 'dolphin-admin-saved.invalid';
  return new Request(key.toString());
}

export async function cachedAdminResponse(request, env, ctx, authorize, ttlSeconds, handler) {
  if (!(await authorize(request, env))) return reportUnauthorizedResponse();
  const cache = (typeof caches !== 'undefined' && caches.default) ? caches.default : null;
  const fresh = new URL(request.url).searchParams.get('fresh') === '1';
  const key = adminCacheKey(request);
  const savedKey = adminSavedCopyKey(request);
  const finish = (response, state) => {
    const out = new Response(response.body, response);
    out.headers.set('Cache-Control', 'private, no-store');
    out.headers.set('X-Admin-Cache', state);
    return out;
  };
  const later = (promise) => {
    const p = promise.catch((err) => console.error('Admin cache put failed:', err && err.message));
    if (ctx && ctx.waitUntil) ctx.waitUntil(p); else return p;
    return null;
  };
  const savedCopy = async () => {
    if (!cache) return null;
    const hit = await cache.match(savedKey).catch(() => null);
    return hit ? finish(hit, 'saved') : null;
  };
  if (cache && !fresh && ttlSeconds > 0) {
    const hit = await cache.match(key).catch(() => null);
    if (hit) return finish(hit, 'hit');
  }
  let response;
  try {
    response = await handler(request, env, ctx);
  } catch (err) {
    const saved = await savedCopy();
    if (saved) return saved;
    throw err;
  }
  if (response.status >= 500) {
    const saved = await savedCopy();
    if (saved) return saved;
  }
  // A partial answer (one source failed) is shown but never cached, so the next load tries again.
  if (cache && response.status === 200 && response.headers.get('X-Partial') !== '1') {
    const body = await response.clone().arrayBuffer();
    const savedAt = new Date().toISOString();
    const waits = [];
    if (ttlSeconds > 0) {
      waits.push(later(cache.put(key, new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ttlSeconds}` },
      }))));
    }
    waits.push(later(cache.put(savedKey, new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ADMIN_SAVED_COPY_SECONDS}`, 'X-Admin-Stale-At': savedAt },
    }))));
    await Promise.all(waits.filter(Boolean));
  }
  return finish(response, cache ? 'miss' : 'off');
}

// ── Search & AI view: Google Search Console trend from the BigQuery bulk export ──
// BigQuery only, no D1 reads. Gives the dashboard what the weekly ranking check could not: one consistent,
// non-personalized position per keyword per day (Google's own numbers), daily site totals to line up against
// ship dates, and per-page daily numbers for before/after views.
// Keywords: the tracked list (DEFAULT_TRACKED_KEYWORDS, or ?kw=a,b,c) plus the top 40 named queries by impressions
// in the last 28 days of the window. Read-only; the read-only report token works too (weekly automation).
export const DEFAULT_TRACKED_KEYWORDS = [
  'industrial centrifuge',
  'disc stack centrifuge',
  'decanter centrifuge',
  'alfa laval centrifuge',
  'alfa laval centrifuge repair',
  'used alfa laval centrifuge',
  'used alfa laval centrifuge for sale',
  'alfa laval centrifuge parts',
  'mopx 207',
  'oil centrifuge',
  'waste oil centrifuge',
  'used centrifuge for sale',
];

export function readTrackedKeywords(request) {
  const raw = new URL(request.url).searchParams.getAll('kw').join(',');
  const picked = raw
    .split(',')
    .map((k) => k.toLowerCase().replace(/[^a-z0-9 .&/-]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((k) => k.length >= 2 && k.length <= 80);
  const unique = [...new Set(picked)].slice(0, 25);
  return unique.length ? unique : DEFAULT_TRACKED_KEYWORDS.slice();
}

export function readSeoTrendWindow(request, today = new Date().toISOString().slice(0, 10)) {
  const url = new URL(request.url);
  const days = Math.min(180, Math.max(14, Math.round(Number(url.searchParams.get('days') || 120)) || 120));
  const endRaw = String(url.searchParams.get('end') || '').trim();
  let end = today;
  if (/^\d{4}-\d{2}-\d{2}$/.test(endRaw)) {
    const parsed = new Date(`${endRaw}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === endRaw && endRaw <= today) end = endRaw;
  }
  const startDate = new Date(`${end}T00:00:00Z`);
  startDate.setUTCDate(startDate.getUTCDate() - (days - 1));
  return { days, start: startDate.toISOString().slice(0, 10), end };
}

async function handleAdminSeoTrend(request, env) {
  if (!(await isWeeklyReportAuthorized(request, env))) return reportUnauthorizedResponse();
  const { days, start, end } = readSeoTrendWindow(request);
  const tracked = readTrackedKeywords(request);
  const generatedAt = new Date().toISOString();
  const dataset = `\`${BIGQUERY_PROJECT_ID}.searchconsole_dolphincentrifuge`;
  const siteTable = `${dataset}.searchdata_site_impression\``;
  const urlTable = `${dataset}.searchdata_url_impression\``;
  // start/end are validated YYYY-MM-DD strings (readSeoTrendWindow); keywords hold only [a-z0-9 .&/-] (readTrackedKeywords),
  // so they can sit inside single-quoted literals. (Named query parameters were refused by BigQuery with a 400 on 2026-12-16.)
  const range = `data_date BETWEEN DATE '${start}' AND DATE '${end}' AND search_type = 'WEB'`;
  const recent = `data_date BETWEEN DATE_SUB(DATE '${end}', INTERVAL 27 DAY) AND DATE '${end}' AND search_type = 'WEB'`;
  const trackedList = tracked.map((k) => `'${k}'`).join(', ');
  const pickedCte = `
    picked AS (
      SELECT query FROM (
        SELECT query FROM ${siteTable}
        WHERE ${recent} AND query IS NOT NULL
        GROUP BY query ORDER BY SUM(impressions) DESC LIMIT 40
      )
      UNION DISTINCT
      SELECT kw AS query FROM UNNEST([${trackedList}]) AS kw
    )`;

  const dailySql = `
    SELECT
      CAST(data_date AS STRING) AS d,
      SUM(clicks) AS clicks,
      SUM(impressions) AS impressions,
      ROUND(SAFE_DIVIDE(SUM(sum_top_position), SUM(impressions)) + 1, 2) AS position
    FROM ${siteTable}
    WHERE ${range}
    GROUP BY d ORDER BY d`;
  const keywordSql = `
    WITH ${pickedCte}
    SELECT
      CAST(data_date AS STRING) AS d,
      query,
      SUM(clicks) AS clicks,
      SUM(impressions) AS impressions,
      ROUND(SAFE_DIVIDE(SUM(sum_top_position), SUM(impressions)) + 1, 2) AS position
    FROM ${siteTable} AS t
    JOIN picked AS p USING (query)
    WHERE ${range}
    GROUP BY d, query ORDER BY d, query`;
  const keywordUrlSql = `
    WITH ${pickedCte}
    SELECT query, ARRAY_AGG(url ORDER BY imp DESC LIMIT 1)[OFFSET(0)] AS url
    FROM (
      SELECT query, url, SUM(impressions) AS imp
      FROM ${urlTable} AS t
      JOIN picked AS p USING (query)
      WHERE ${recent}
      GROUP BY query, url
    )
    GROUP BY query`;
  const pageSql = `
    WITH top_pages AS (
      SELECT url FROM ${urlTable}
      WHERE ${range}
      GROUP BY url ORDER BY SUM(impressions) DESC LIMIT 60
    )
    SELECT
      CAST(data_date AS STRING) AS d,
      url,
      SUM(clicks) AS clicks,
      SUM(impressions) AS impressions,
      ROUND(SAFE_DIVIDE(SUM(sum_position), SUM(impressions)) + 1, 2) AS position
    FROM ${urlTable}
    WHERE ${range} AND url IN (SELECT url FROM top_pages)
    GROUP BY d, url ORDER BY d, url`;
  const metaSql = `
    SELECT FORMAT_TIMESTAMP('%FT%TZ', MAX(publish_time)) AS pulled_at
    FROM ${dataset}.ExportLog\``;

  try {
    // Each part stands alone: one failing query leaves the others on screen and is named in `errors`.
    const settled = await Promise.allSettled([
      runBigQueryQuery(env, dailySql, 'SEO trend daily', 400),
      runBigQueryQuery(env, keywordSql, 'SEO trend keywords', 20000),
      runBigQueryQuery(env, keywordUrlSql, 'SEO trend keyword pages', 200),
      runBigQueryQuery(env, pageSql, 'SEO trend pages', 20000),
      runBigQueryQuery(env, metaSql, 'SEO trend export log', 1),
    ]);
    const errors = settled.filter((r) => r.status === 'rejected').map((r) => cleanText(r.reason?.message || String(r.reason), 400));
    if (settled[0].status === 'rejected') throw new Error(errors.join(' | '));
    const [daily, keywords, keywordUrls, pages, meta] = settled.map((r) => (r.status === 'fulfilled' ? r.value : { rows: [] }));
    for (const e of errors) console.error('SEO trend part failed:', e);
    const dailyRows = daily.rows || [];
    return new Response(JSON.stringify({
      success: true,
      source: 'gsc_native_bulk_export',
      generated_at: generatedAt,
      pulled_at: meta.rows?.[0]?.pulled_at || '',
      max_data_date: dailyRows.length ? dailyRows[dailyRows.length - 1].d : '',
      window: { start, end, days },
      tracked,
      daily: dailyRows,
      keywords: keywords.rows || [],
      keyword_urls: Object.fromEntries((keywordUrls.rows || []).map((r) => [r.query, r.url])),
      pages: pages.rows || [],
      errors,
    }), { status: 200, headers: { ...CORS_HEADERS, ...(errors.length ? { 'X-Partial': '1' } : {}) } });
  } catch (err) {
    console.error('SEO trend error:', err.message);
    return new Response(JSON.stringify({ success: false, error: 'SEO trend error', detail: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function handleAdminAdsWeekly(request, env) {
  // Read-only weekly feed: the read-only report token is sufficient, exactly as for
  // /admin/api/weekly-report. Mutating routes keep their DC_ADMIN-only guard.
  if (!(await isWeeklyReportAuthorized(request, env))) return reportUnauthorizedResponse();

  const days = readReportDays(request, 7);
  const endDate = readReportEndDate(request);
  const endDateSql = reportEndDateSql(endDate);
  const intervalDays = days - 1;
  const generatedAt = new Date().toISOString();

  try {
    const summarySql = `
      WITH meta AS (
        SELECT FORMAT_TIMESTAMP('%FT%TZ', TIMESTAMP_MILLIS(MAX(last_modified_time))) AS pulled_at
        FROM \`${BIGQUERY_PROJECT_ID}.dolphin_seo_monitoring.__TABLES__\`
        WHERE table_id IN ('p_ads_SearchQueryStats_3917484159', 'ads_SearchQueryStats_3917484159')
      )
      SELECT
        (SELECT pulled_at FROM meta) AS pulled_at,
        CAST(MAX(segments_date) AS STRING) AS max_data_date,
        ROUND(SUM(metrics_cost_micros) / 1000000, 2) AS spend,
        SUM(metrics_clicks) AS clicks,
        SUM(metrics_impressions) AS impressions,
        ROUND(SUM(metrics_conversions), 2) AS conversions
      FROM \`${BIGQUERY_PROJECT_ID}.dolphin_seo_monitoring.p_ads_SearchQueryStats_3917484159\`
      WHERE segments_date BETWEEN DATE_SUB(${endDateSql}, INTERVAL ${intervalDays} DAY) AND ${endDateSql}
    `;
    // ads_Keyword_* is a per-day snapshot table: it holds one row per keyword per
    // day. Joining it directly fanned every stats row out by the number of days the
    // keyword existed, inflating per-term spend/clicks/conversions ~46x against the
    // (correct, unjoined) summary above. Collapse it to one row per criterion first
    // so the join can only ever attach a label, never multiply a metric.
    const rowsSql = `
      WITH keyword_labels AS (
        SELECT
          campaign_id,
          ad_group_id,
          ad_group_criterion_criterion_id,
          ANY_VALUE(ad_group_criterion_keyword_text) AS keyword_text,
          ANY_VALUE(ad_group_criterion_keyword_match_type) AS keyword_match_type
        FROM \`${BIGQUERY_PROJECT_ID}.dolphin_seo_monitoring.ads_Keyword_3917484159\`
        GROUP BY campaign_id, ad_group_id, ad_group_criterion_criterion_id
      )
      SELECT
        s.search_term_view_search_term AS term,
        COALESCE(k.keyword_text, '') AS matched_keyword,
        COALESCE(k.keyword_match_type, '') AS match_type,
        ROUND(SUM(s.metrics_cost_micros) / 1000000, 2) AS spend,
        SUM(s.metrics_clicks) AS clicks,
        SUM(s.metrics_impressions) AS impressions,
        ROUND(SUM(s.metrics_conversions), 2) AS conversions
      FROM \`${BIGQUERY_PROJECT_ID}.dolphin_seo_monitoring.p_ads_SearchQueryStats_3917484159\` s
      LEFT JOIN keyword_labels k
        ON k.ad_group_criterion_criterion_id = SAFE_CAST(REGEXP_EXTRACT(s.segments_keyword_ad_group_criterion, r'~([0-9]+)$') AS INT64)
       AND k.ad_group_id = s.ad_group_id
       AND k.campaign_id = s.campaign_id
      WHERE s.segments_date BETWEEN DATE_SUB(${endDateSql}, INTERVAL ${intervalDays} DAY) AND ${endDateSql}
      GROUP BY term, matched_keyword, match_type
      HAVING spend > 0 OR clicks > 0
      ORDER BY spend DESC, clicks DESC
      LIMIT 1000
    `;
    const [summaryResult, rowsResult] = await Promise.all([
      runBigQueryQuery(env, summarySql, 'Ads weekly BigQuery summary', 10),
      runBigQueryQuery(env, rowsSql, 'Ads weekly BigQuery rows', 1000),
    ]);
    const summary = summaryResult.rows[0] || {};
    return new Response(JSON.stringify({
      success: true,
      source: 'google_ads_bigquery_data_transfer',
      transfer_config: '6a512f10-0000-2ccd-b05c-d43a2cc8773f',
      generated_at: generatedAt,
      pulled_at: summary.pulled_at || generatedAt,
      max_data_date: summary.max_data_date || '',
      window_days: days,
      window_end: endDate || utcDateDaysAgo(0),
      counts: {
        spend: summary.spend || 0,
        clicks: summary.clicks || 0,
        impressions: summary.impressions || 0,
        conversions: summary.conversions || 0,
      },
      rows: rowsResult.rows,
    }), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('Ads weekly report error:', err.message);
    return new Response(JSON.stringify({ success: false, error: 'Ads weekly report error', detail: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function loadWeeklyReportBuckets(env, since) {
  const weekStartSql = (column) => `date(${column}, '-' || ((CAST(strftime('%w', ${column}) AS INTEGER) + 6) % 7) || ' days')`;
  const load = async (includeGrades) => {
    const gradeColumns = includeGrades ? `
          SUM(CASE WHEN grade = 'A' THEN 1 ELSE 0 END) AS grade_a,
          SUM(CASE WHEN grade = 'B' OR grade IS NULL OR grade NOT IN ('A','B','C') THEN 1 ELSE 0 END) AS grade_b,
          SUM(CASE WHEN grade = 'C' THEN 1 ELSE 0 END) AS grade_c` : `
          0 AS grade_a,
          COUNT(*) AS grade_b,
          0 AS grade_c`;
    const { results } = await env.DB.prepare(`
      WITH submission_weeks AS (
        SELECT
          ${weekStartSql('created_at')} AS week_start,
          COUNT(*) AS form_leads,
          ${gradeColumns}
        FROM submissions
        WHERE +deleted = 0 AND created_at >= ?
        GROUP BY week_start
      ),
      event_weeks AS (
        SELECT
          ${weekStartSql('created_at')} AS week_start,
          SUM(CASE WHEN event_type = 'phone_click' THEN 1 ELSE 0 END) AS phone_clicks,
          SUM(CASE WHEN event_type = 'email_click' THEN 1 ELSE 0 END) AS email_clicks
        FROM visitor_events
        WHERE created_at >= ? AND event_type IN ('phone_click', 'email_click')
        GROUP BY week_start
      ),
      weeks AS (
        SELECT week_start FROM submission_weeks
        UNION
        SELECT week_start FROM event_weeks
      )
      SELECT
        weeks.week_start,
        COALESCE(submission_weeks.form_leads, 0) AS form_leads,
        COALESCE(submission_weeks.grade_a, 0) AS grade_a,
        COALESCE(submission_weeks.grade_b, 0) AS grade_b,
        COALESCE(submission_weeks.grade_c, 0) AS grade_c,
        COALESCE(event_weeks.phone_clicks, 0) AS phone_clicks,
        COALESCE(event_weeks.email_clicks, 0) AS email_clicks
      FROM weeks
      LEFT JOIN submission_weeks USING (week_start)
      LEFT JOIN event_weeks USING (week_start)
      ORDER BY weeks.week_start ASC
    `).bind(since, since).all();
    return (results || []).map((row) => ({
      week_start: row.week_start,
      form_leads: Number(row.form_leads || 0),
      grade_a: Number(row.grade_a || 0),
      grade_b: Number(row.grade_b || 0),
      grade_c: Number(row.grade_c || 0),
      phone_clicks: Number(row.phone_clicks || 0),
      email_clicks: Number(row.email_clicks || 0),
    }));
  };

  try {
    return await load(true);
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) throw err;
    return load(false);
  }
}

async function loadKillPatternSpend(env, days = 7) {
  const intervalDays = Math.max(0, Number(days || 7) - 1);
  const sql = `
    SELECT
      CAST(MAX(segments_date) AS STRING) AS max_data_date,
      ROUND(SUM(IF(
        REGEXP_CONTAINS(LOWER(search_term_view_search_term), r'(^|[^a-z0-9])(small|mini|home|diy|cheap|hobby|benchtop|lab scale|tabletop|juice|milk|blood|laboratory|cream separator|filter cartridge|oil filter|rental|rent|how to build|homemade|manual pdf|free|craigslist|ebay|alibaba)([^a-z0-9]|$)')
        OR (
          REGEXP_CONTAINS(LOWER(search_term_view_search_term), r'(^|[^a-z0-9])portable([^a-z0-9]|$)')
          AND NOT REGEXP_CONTAINS(LOWER(search_term_view_search_term), r'(^|[^a-z0-9])mobile skid([^a-z0-9]|$)')
        ),
        metrics_cost_micros,
        0
      )) / 1000000, 2) AS spend_kill_pattern
    FROM \`${BIGQUERY_PROJECT_ID}.dolphin_seo_monitoring.p_ads_SearchQueryStats_3917484159\`
    WHERE segments_date BETWEEN DATE_SUB(CURRENT_DATE(), INTERVAL ${intervalDays} DAY) AND CURRENT_DATE()
  `;
  const result = await runBigQueryQuery(env, sql, 'Ads kill-pattern spend', 10);
  const row = result.rows[0] || {};
  return {
    status: 'OK',
    window_days: days,
    max_data_date: row.max_data_date || '',
    spend: Number(row.spend_kill_pattern || 0),
  };
}

async function handleAdminWeeklyReport(request, env) {
  if (!(await isWeeklyReportAuthorized(request, env))) return reportUnauthorizedResponse();

  const url = new URL(request.url);
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days') || 14)));
  // Private fields (e.g. email) are opt-in only: ?include=email keeps them out of the default report.
  const includeFields = String(url.searchParams.get('include') || '')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const includeEmail = includeFields.includes('email');
  let funnelWindow;
  try { funnelWindow = chatgptFunnelWindow(url, new Date(), days); }
  catch (error) { return Response.json({ error: error.message }, { status: 400, headers: CORS_HEADERS }); }
  // The read-only report token gets the 15-minute cache always; only the admin token may force a fresh (expensive) read.
  const noCache = truthyParam(url.searchParams.get('nocache')) && await tokenMatchesHash(bearerTokenFromRequest(request), env.DC_ADMIN_TOKEN_HASH);
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const generatedAt = new Date().toISOString();
  const now = new Date();

  try {
    // --- Leads list ---
    let leads = [];
    try {
      const { results } = await env.DB.prepare(`
        SELECT
          s.id, s.created_at,
          s.first_name, s.last_name, s.company, s.email,
          s.attribution_source, s.attribution_medium, s.attribution_gclid,
          s.attribution_landing_page, s.form_type,
          s.grade, s.grade_source, s.grade_reason, s.graded_at,
          vp.contact_name, vp.contact_company
        FROM submissions s
        LEFT JOIN visitor_profiles vp ON s.attribution_visitor_id = vp.visitor_id
        WHERE +s.deleted = 0 AND s.created_at >= ?
        ORDER BY s.created_at DESC
        LIMIT 500
      `).bind(since).all();
      leads = results || [];
    } catch (e) {
      if (!isMissingColumnError(e) && !isMissingTableError(e)) throw e;
      // grade column not migrated yet — query without it
      const { results } = await env.DB.prepare(`
        SELECT s.id, s.created_at, s.first_name, s.last_name, s.company, s.email,
               s.attribution_source, s.attribution_medium, s.attribution_gclid,
               s.attribution_landing_page, s.form_type
        FROM submissions s
        WHERE +s.deleted = 0 AND s.created_at >= ?
        ORDER BY s.created_at DESC LIMIT 500
      `).bind(since).all();
      leads = (results || []).map(r => ({ ...r, grade: null }));
    }

    // --- Aggregate counts ---
    const AI_REFERRAL_DOMAINS = ['chatgpt.com','perplexity.ai','claude.ai','gemini.google.com','copilot.microsoft.com','you.com','phind.com'];

    let totalProfiles = 0, paidProfiles = 0;
    let formLeadCount = 0, gradeA = 0, gradeBExplicit = 0, gradeB = 0, gradeC = 0, ungraded = 0;
    try {
      const { results: gradeRows } = await env.DB.prepare(`
        SELECT
          COUNT(*) AS form_leads,
          SUM(CASE WHEN grade = 'A' THEN 1 ELSE 0 END) AS grade_a,
          SUM(CASE WHEN grade = 'B' THEN 1 ELSE 0 END) AS grade_b_explicit,
          SUM(CASE WHEN grade = 'C' THEN 1 ELSE 0 END) AS grade_c,
          SUM(CASE WHEN grade IS NULL OR grade NOT IN ('A','B','C') THEN 1 ELSE 0 END) AS ungraded
        FROM submissions
        WHERE +deleted = 0 AND created_at >= ?
      `).bind(since).all();
      const row = gradeRows[0] || {};
      formLeadCount = Number(row.form_leads || 0);
      gradeA = Number(row.grade_a || 0);
      gradeBExplicit = Number(row.grade_b_explicit || 0);
      gradeC = Number(row.grade_c || 0);
      ungraded = Number(row.ungraded || 0);
      gradeB = gradeBExplicit + ungraded; // Ungraded counts as B for reporting.
    } catch (e) {
      if (!isMissingColumnError(e) && !isMissingTableError(e)) throw e;
      const { results: countRows } = await env.DB.prepare(
        `SELECT COUNT(*) AS form_leads FROM submissions WHERE +deleted = 0 AND created_at >= ?`
      ).bind(since).all();
      formLeadCount = Number(countRows[0]?.form_leads || leads.length || 0);
      ungraded = formLeadCount;
      gradeB = formLeadCount;
    }

    // Total profiles active in window
    try {
      const { results: vp } = await env.DB.prepare(
        `SELECT gclid, gbraid, wbraid, source, medium FROM visitor_profiles WHERE last_seen_at >= ? LIMIT ${ADMIN_LIST_LIMIT}`
      ).bind(since).all();
      totalProfiles = vp.length;
      for (const v of vp) {
        const med = String(v.medium || '').toLowerCase();
        const src = String(v.source || '').toLowerCase();
        if (v.gclid || v.gbraid || v.wbraid || ['cpc','ppc','paid'].includes(med) || src.includes('googleads')) paidProfiles++;
      }
    } catch (e) { /* non-fatal */ }

    // Pageviews, sessions
    let pageviews = 0, sessions = 0;
    try {
      const { results: pvRes } = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt, COUNT(DISTINCT session_id) AS sess FROM visitor_events WHERE created_at >= ? AND event_type='pageview'`
      ).bind(since).all();
      pageviews = Number(pvRes[0]?.cnt || 0);
      sessions = Number(pvRes[0]?.sess || 0);
    } catch (e) { /* non-fatal */ }

    // Phone clicks
    let phoneClicks = 0;
    try {
      const { results: phRes } = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM visitor_events WHERE created_at >= ? AND event_type='phone_click'`
      ).bind(since).all();
      phoneClicks = Number(phRes[0]?.cnt || 0);
    } catch (e) { /* non-fatal */ }

    // Email clicks
    let emailClicks = 0;
    try {
      const { results: emRes } = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM visitor_events WHERE created_at >= ? AND event_type='email_click'`
      ).bind(since).all();
      emailClicks = Number(emRes[0]?.cnt || 0);
    } catch (e) { /* non-fatal */ }

    // AI referral profiles (referrer domain in AI list)
    let aiReferralProfiles = 0;
    try {
      const { results: aiRes } = await env.DB.prepare(
        `SELECT referrer FROM visitor_profiles WHERE last_seen_at >= ? AND referrer != '' LIMIT ${ADMIN_LIST_LIMIT}`
      ).bind(since).all();
      for (const v of aiRes) {
        try {
          const host = new URL(String(v.referrer)).hostname.replace(/^www\./, '');
          if (AI_REFERRAL_DOMAINS.some(d => host === d || host.endsWith('.' + d))) aiReferralProfiles++;
        } catch (e) { /* bad url */ }
      }
    } catch (e) { /* non-fatal */ }

    const [leadMonitor, trafficHealth, weeklyBuckets, killPatternSpend, chatgptFunnel] = await Promise.all([
      safeRunLeadMonitor(env, { days: 14, endOffsetDays: 1, now, source: 'weekly-report', noCache }),
      buildTrafficHealthSnapshot(env, now, noCache),
      loadWeeklyReportBuckets(env, since),
      loadKillPatternSpend(env, 7).catch((err) => ({
        status: 'ERROR',
        window_days: 7,
        max_data_date: '',
        spend: null,
        detail: err.message,
      })),
      loadChatgptFunnel(env.DB, funnelWindow),
    ]);
    const overallFreshness = buildTopLevelFreshness([trafficHealth, leadMonitor], now);

    return new Response(JSON.stringify({
      success: true,
      generated_at: generatedAt,
      fetched_at: generatedAt,
      window_days: days,
      nocache: noCache,
      freshness_gate: overallFreshness.freshness_gate,
      freshness_message: overallFreshness.freshness_message,
      freshness: overallFreshness.freshness,
      days: weeklyBuckets,
      spend_kill_pattern: killPatternSpend.spend,
      spend_kill_pattern_status: killPatternSpend.status,
      spend_kill_pattern_window_days: killPatternSpend.window_days,
      spend_kill_pattern_max_data_date: killPatternSpend.max_data_date,
      leads: leads.map(r => {
        const lead = {
          date: String(r.created_at || '').slice(0, 10),
          name: [r.contact_name || r.first_name, r.last_name].filter(Boolean).join(' ').trim() || '',
          company: r.contact_company || r.company || '',
          grade: r.grade || null,
          source: [r.attribution_source, r.attribution_medium].filter(Boolean).join('/') || 'direct',
          landing_page: r.attribution_landing_page || '',
        };
        // email is private and leaves the auth boundary once saved — opt-in only via ?include=email.
        if (includeEmail) lead.email = r.email || '';
        return lead;
      }),
      counts: {
        pageviews,
        sessions,
        total_profiles: totalProfiles,
        paid_profiles: paidProfiles,
        ai_referral_profiles: aiReferralProfiles,
        phone_clicks: phoneClicks,
        email_clicks: emailClicks,
        form_leads: formLeadCount || leads.length,
        grade_a: gradeA,
        grade_b: gradeB,
        grade_b_explicit: gradeBExplicit,
        grade_c: gradeC,
        ungraded,
      },
      traffic_health: trafficHealth,
      lead_monitor: leadMonitor,
      chatgpt_funnel: chatgptFunnel,
    }), { status: 200, headers: CORS_HEADERS });
  } catch (err) {
    console.error('Weekly report error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error', detail: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value || '')));
  return Buffer.from(new Uint8Array(digest)).toString('hex');
}

function bearerTokenFromRequest(request) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function tokenMatchesHash(token, hash) {
  if (!token || !hash) return false;
  return (await sha256Hex(token)) === String(hash).trim().toLowerCase();
}

async function isAdminAuthorized(request, env) {
  return tokenMatchesHash(bearerTokenFromRequest(request), env.DC_ADMIN_TOKEN_HASH);
}

async function isWeeklyReportAuthorized(request, env) {
  const token = bearerTokenFromRequest(request);
  return (
    await tokenMatchesHash(token, env.REPORT_TOKEN_HASH)
    || await tokenMatchesHash(token, env.DC_ADMIN_TOKEN_HASH)
  );
}

async function isGradeBackfillAuthorized(request, env) {
  return tokenMatchesHash(bearerTokenFromRequest(request), env.GRADE_BACKFILL_TOKEN_HASH);
}

async function handleAdminBackfillGrades(request, env) {
  if (String(env.ENABLE_GRADE_BACKFILL || '') !== '1') {
    return new Response(JSON.stringify({ error: 'Backfill disabled' }), {
      status: 404, headers: CORS_HEADERS,
    });
  }

  const authorized = (await isAdminAuthorized(request, env)) || (await isGradeBackfillAuthorized(request, env));
  if (!authorized) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: CORS_HEADERS,
    });
  }

  try {
    const url = new URL(request.url);
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 1000)));
    const summary = await runLeadGradeBackfill(env, { limit });
    return new Response(JSON.stringify({ success: true, ...summary }), {
      status: 200, headers: CORS_HEADERS,
    });
  } catch (err) {
    console.error('Grade backfill error:', err.message);
    return new Response(JSON.stringify({ error: 'Database error', detail: err.message }), {
      status: 500, headers: CORS_HEADERS,
    });
  }
}

// ── PARTS REQUEST: Handle a parts-list submission ───────────
function cleanText(value, max = 500) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, max);
}

function esc(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
  ));
}

function safeJson(value, max = 20000) {
  try {
    return JSON.stringify(value || null).slice(0, max);
  } catch (e) {
    return '';
  }
}

// What a stored page view keeps of the attribution. It used to store the whole object (including rawJson, firstTouchJson and
// the page trail, which repeat the same data several times, up to 12,000 characters a row). Owner order 2026-12-04: stop that
// growth at the source. The only readers of visitor_events.attribution_json are the ChatGPT funnel (reads $.content, needs
// valid JSON) and the dashboard timeline (reads target and link_text, which page views do not carry). The page, referrer,
// source, medium, campaign and term already have their own columns. Always valid JSON, at most EVENT_ATTRIBUTION_MAX characters.
const EVENT_ATTRIBUTION_MAX = 2000;
export function compactEventAttribution(attribution, max = EVENT_ATTRIBUTION_MAX) {
  const a = attribution || {};
  const kept = {
    content: a.content || '',
    gclid: a.gclid || '',
    gbraid: a.gbraid || '',
    wbraid: a.wbraid || '',
    msclkid: a.msclkid || '',
    ga_client_id: a.gaClientId || '',
    ga_session_id: a.gaSessionId || '',
    first_touch_id: a.firstTouchId || '',
    landing_page: a.landingPage || '',
    form_name: a.formName || '',
  };
  for (const key of Object.keys(kept)) if (!kept[key]) delete kept[key];
  // Only crafted input can pass the cap; shed the longest optional fields first so the result stays valid JSON.
  for (const key of ['landing_page', 'msclkid', 'wbraid', 'gbraid', 'gclid', 'first_touch_id', 'ga_client_id', 'ga_session_id', 'form_name']) {
    if (JSON.stringify(kept).length <= max) break;
    delete kept[key];
  }
  if (JSON.stringify(kept).length > max) return JSON.stringify({ content: String(kept.content || '').slice(0, 200) });
  return JSON.stringify(kept);
}

function parseMaybeJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch (e) {
    return null;
  }
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch (e) {
    return '';
  }
}

async function readJsonRequest(request) {
  const text = await request.text();
  if (!text) return {};
  return JSON.parse(text);
}

function firstString(...values) {
  for (const value of values) {
    if (Array.isArray(value)) {
      const joined = value.map((item) => cleanText(item, 300)).filter(Boolean).join(', ');
      if (joined) return joined;
      continue;
    }
    const text = cleanText(value, 5000);
    if (text) return text;
  }
  return '';
}

function normalizePhoneDigits(value) {
  let digits = String(value || '').replace(/\D+/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  return digits;
}

function normalizePhoneE164(value) {
  const originalDigits = String(value || '').replace(/\D+/g, '');
  const key = normalizePhoneDigits(value);
  if (key.length === 10) return `+1${key}`;
  if (originalDigits.length >= 8 && originalDigits.length <= 15) return `+${originalDigits}`;
  return '';
}

function normalizeIsoTimestamp(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback || new Date().toISOString();
  if (typeof value === 'number' || /^\d{12,}$/.test(String(value))) {
    const d = new Date(Number(value));
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  const text = cleanText(value, 80);
  const d = new Date(text);
  if (!isNaN(d.getTime())) return d.toISOString();
  return fallback || new Date().toISOString();
}

function parseDurationSeconds(value) {
  if (Number.isFinite(Number(value))) return Math.max(0, Math.round(Number(value)));
  const text = String(value || '').toLowerCase();
  let total = 0;
  const hour = text.match(/(\d+(?:\.\d+)?)\s*h(?:ou)?rs?/);
  const minute = text.match(/(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?/);
  const second = text.match(/(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?/);
  if (hour) total += Number(hour[1]) * 3600;
  if (minute) total += Number(minute[1]) * 60;
  if (second) total += Number(second[1]);
  return Math.max(0, Math.round(total || 0));
}

function firstAudioAttachment(raw) {
  const attachments = Array.isArray(raw.attachments) ? raw.attachments : [];
  return attachments.find((attachment) => {
    const filename = String(attachment && attachment.filename || '').toLowerCase();
    const mime = String(attachment && attachment.mime_type || attachment && attachment.mimeType || '').toLowerCase();
    return filename.endsWith('.m4a') || filename.endsWith('.mp3') || mime.startsWith('audio/');
  }) || {};
}

function normalizeCallRecord(raw) {
  const now = new Date().toISOString();
  const callerRaw = firstString(
    raw.caller_raw,
    raw.caller,
    raw.caller_number,
    raw.callerNumber,
    raw.from_number,
    raw.fromNumber,
    raw.voice_message_from
  );
  const audio = raw.audio && typeof raw.audio === 'object' ? raw.audio : firstAudioAttachment(raw);
  const transcriptRaw = firstString(
    raw.transcript_snippet,
    raw.transcriptSnippet,
    raw.transcript,
    raw.message,
    raw.transcription,
    raw.body_transcript
  );
  const noTranscript = /^\[?no transcription is available\.?\]?$/i.test(transcriptRaw);
  const createdAt = normalizeIsoTimestamp(
    raw.created_at || raw.email_ts || raw.source_email_ts || raw.date || raw.internal_date,
    now
  );

  return {
    createdAt,
    ingestedAt: now,
    updatedAt: now,
    source: cleanText(raw.source || 'talkroute_gmail', 80),
    sourceMessageId: firstString(raw.source_message_id, raw.gmail_message_id, raw.message_id, raw.id),
    sourceThreadId: firstString(raw.source_thread_id, raw.gmail_thread_id, raw.thread_id),
    sourceEmailTs: normalizeIsoTimestamp(raw.source_email_ts || raw.email_ts || raw.date || raw.internal_date, createdAt),
    sourceDisplayUrl: cleanText(raw.source_display_url || raw.gmail_display_url || raw.display_url, 700),
    emailSubject: cleanText(raw.email_subject || raw.subject, 300),
    emailFrom: cleanText(raw.email_from || raw.from_ || raw.from, 300),
    emailTo: firstString(raw.email_to, raw.to),
    callerRaw,
    callerPhoneE164: normalizePhoneE164(callerRaw),
    callerPhoneDigits: normalizePhoneDigits(callerRaw),
    mailbox: cleanText(raw.mailbox, 120),
    durationSeconds: parseDurationSeconds(raw.duration_seconds || raw.message_length || raw.duration),
    transcriptSnippet: noTranscript ? '' : makeTranscriptSnippet(transcriptRaw),
    transcriptAvailable: noTranscript || !transcriptRaw ? 0 : 1,
    audioFilename: cleanText(audio.filename || raw.audio_filename, 240),
    audioMimeType: cleanText(audio.mime_type || audio.mimeType || raw.audio_mime_type, 120),
    audioSizeBytes: Math.max(0, Math.round(Number(audio.size_bytes || audio.size || raw.audio_size_bytes || 0) || 0)),
    matchedSubmissionId: null,
    matchedVisitorId: '',
    matchStatus: 'unmatched',
    matchConfidence: '',
    matchedAt: '',
  };
}

async function findCallPhoneMatch(env, callerDigits) {
  if (!env.DB || !callerDigits) {
    return { status: 'unmatched', confidence: '', submissionId: null, visitorId: '', submission: null };
  }
  if (callerDigits.length < 10) {
    return { status: 'unmatched', confidence: '', submissionId: null, visitorId: '', submission: null };
  }

  // Candidate spellings of the same number: with and without the leading 1 of a North American number.
  const candidates = callerDigits.length === 10 ? [callerDigits, '1' + callerDigits] : [callerDigits];
  const marks = candidates.map(() => '?').join(',');

  try {
    // Indexed search on the normalised phone, then the same exact comparison as before. A bounded look at the 50 newest
    // rows catches numbers written with letters or extensions that the index expression does not normalise.
    const response = await env.DB.prepare(`
      SELECT
        id, created_at, first_name, last_name, company, email, phone, form_type,
        attribution_visitor_id, attribution_visitor_first_seen_at
      FROM submissions
      WHERE +deleted = 0 AND ${phoneNormSql('phone')} IN (${marks})
      ORDER BY created_at DESC
      LIMIT 20
    `).bind(...candidates).all();
    let rows = response.results || [];
    if (!rows.some((row) => normalizePhoneDigits(row.phone) === callerDigits)) {
      const recent = await env.DB.prepare(`
        SELECT
          id, created_at, first_name, last_name, company, email, phone, form_type,
          attribution_visitor_id, attribution_visitor_first_seen_at
        FROM submissions
        WHERE +deleted = 0 AND COALESCE(phone, '') != ''
        ORDER BY id DESC
        LIMIT 50
      `).all();
      rows = rows.concat(recent.results || []);
    }
    for (const row of rows) {
      if (normalizePhoneDigits(row.phone) === callerDigits) {
        return {
          status: row.attribution_visitor_id ? 'matched_submission_phone' : 'matched_submission_phone_no_visitor',
          confidence: 'exact-phone',
          submissionId: Number(row.id || 0) || null,
          visitorId: cleanText(row.attribution_visitor_id, 140),
          submission: row,
        };
      }
    }
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) throw err;
  }

  try {
    // Partial index: only profiles that have a contact phone are indexed, so this never walks the whole profile table.
    const response = await env.DB.prepare(`
      SELECT visitor_id, contact_phone
      FROM visitor_profiles
      WHERE contact_phone != '' AND ${phoneNormSql('contact_phone')} IN (${marks})
      LIMIT 20
    `).bind(...candidates).all();
    let rows = response.results || [];
    if (!rows.some((row) => normalizePhoneDigits(row.contact_phone) === callerDigits)) {
      const withPhone = await env.DB.prepare(`
        SELECT visitor_id, contact_phone FROM visitor_profiles WHERE contact_phone != '' LIMIT 50
      `).all();
      rows = rows.concat(withPhone.results || []);
    }
    for (const row of rows) {
      if (normalizePhoneDigits(row.contact_phone) === callerDigits) {
        return {
          status: 'matched_visitor_phone',
          confidence: 'exact-phone',
          submissionId: null,
          visitorId: cleanText(row.visitor_id, 140),
          submission: null,
        };
      }
    }
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) throw err;
  }

  return { status: 'unmatched', confidence: '', submissionId: null, visitorId: '', submission: null };
}

async function updateVisitorIdentityFromCallMatch(env, submission, call) {
  const visitorId = cleanText(submission.attribution_visitor_id, 140);
  if (!visitorId) return;

  const contactName = [cleanText(submission.first_name, 120), cleanText(submission.last_name, 120)].filter(Boolean).join(' ');
  const contactCompany = cleanText(submission.company, 180);
  const contactEmail = cleanText(submission.email, 180).toLowerCase();
  const contactPhone = cleanText(submission.phone || call.callerRaw || call.callerPhoneE164, 80);
  const label = contactLabelFromRow({
    firstName: submission.first_name,
    lastName: submission.last_name,
    company: submission.company,
    email: submission.email,
    phone: contactPhone,
  });
  const now = call.matchedAt || new Date().toISOString();

  try {
    await env.DB.prepare(`
      INSERT INTO visitor_profiles (
        visitor_id, first_seen_at, last_seen_at,
        label, contact_name, contact_company, contact_email, contact_phone,
        identity_source, identity_confidence, identity_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(visitor_id) DO UPDATE SET
        first_seen_at = CASE WHEN visitor_profiles.first_seen_at = '' THEN excluded.first_seen_at ELSE visitor_profiles.first_seen_at END,
        last_seen_at = CASE WHEN visitor_profiles.last_seen_at = '' THEN excluded.last_seen_at ELSE visitor_profiles.last_seen_at END,
        label = CASE WHEN visitor_profiles.label = '' THEN excluded.label ELSE visitor_profiles.label END,
        contact_name = CASE WHEN excluded.contact_name != '' THEN excluded.contact_name ELSE visitor_profiles.contact_name END,
        contact_company = CASE WHEN excluded.contact_company != '' THEN excluded.contact_company ELSE visitor_profiles.contact_company END,
        contact_email = CASE WHEN excluded.contact_email != '' THEN excluded.contact_email ELSE visitor_profiles.contact_email END,
        contact_phone = CASE WHEN excluded.contact_phone != '' THEN excluded.contact_phone ELSE visitor_profiles.contact_phone END,
        identity_source = CASE
          WHEN visitor_profiles.identity_source = 'manual' THEN visitor_profiles.identity_source
          ELSE excluded.identity_source
        END,
        identity_confidence = CASE
          WHEN visitor_profiles.identity_confidence LIKE 'manual%' THEN visitor_profiles.identity_confidence
          ELSE excluded.identity_confidence
        END,
        identity_updated_at = excluded.identity_updated_at
    `).bind(
      visitorId,
      cleanText(submission.attribution_visitor_first_seen_at || submission.created_at || call.createdAt, 40),
      cleanText(submission.created_at || call.createdAt, 40),
      label,
      contactName,
      contactCompany,
      contactEmail,
      contactPhone,
      'phone+form match',
      'exact-phone-confirmed',
      now
    ).run();
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) {
      console.error('Visitor phone identity update skipped:', err.message);
    }
  }
}

async function upsertCallRecord(env, call, raw) {
  const existing = await env.DB.prepare(
    `SELECT id FROM calls WHERE source = ? AND source_message_id = ?`
  ).bind(call.source, call.sourceMessageId).first();

  await env.DB.prepare(`
    INSERT INTO calls (
      created_at, ingested_at, updated_at,
      source, source_message_id, source_thread_id, source_email_ts, source_display_url,
      email_subject, email_from, email_to,
      caller_raw, caller_phone_e164, caller_phone_digits,
      mailbox, duration_seconds, transcript_snippet, transcript_available,
      audio_filename, audio_mime_type, audio_size_bytes,
      matched_submission_id, matched_visitor_id, match_status, match_confidence, matched_at,
      raw_json, deleted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(source, source_message_id) DO UPDATE SET
      created_at = excluded.created_at,
      ingested_at = CASE WHEN calls.ingested_at != '' THEN calls.ingested_at ELSE excluded.ingested_at END,
      updated_at = excluded.updated_at,
      source_thread_id = excluded.source_thread_id,
      source_email_ts = excluded.source_email_ts,
      source_display_url = excluded.source_display_url,
      email_subject = excluded.email_subject,
      email_from = excluded.email_from,
      email_to = excluded.email_to,
      caller_raw = excluded.caller_raw,
      caller_phone_e164 = excluded.caller_phone_e164,
      caller_phone_digits = excluded.caller_phone_digits,
      mailbox = excluded.mailbox,
      duration_seconds = excluded.duration_seconds,
      transcript_snippet = excluded.transcript_snippet,
      transcript_available = excluded.transcript_available,
      audio_filename = excluded.audio_filename,
      audio_mime_type = excluded.audio_mime_type,
      audio_size_bytes = excluded.audio_size_bytes,
      matched_submission_id = excluded.matched_submission_id,
      matched_visitor_id = excluded.matched_visitor_id,
      match_status = excluded.match_status,
      match_confidence = excluded.match_confidence,
      matched_at = excluded.matched_at,
      raw_json = excluded.raw_json,
      deleted = 0
  `).bind(
    call.createdAt,
    call.ingestedAt,
    call.updatedAt,
    call.source,
    call.sourceMessageId,
    call.sourceThreadId,
    call.sourceEmailTs,
    call.sourceDisplayUrl,
    call.emailSubject,
    call.emailFrom,
    call.emailTo,
    call.callerRaw,
    call.callerPhoneE164,
    call.callerPhoneDigits,
    call.mailbox,
    call.durationSeconds,
    call.transcriptSnippet,
    call.transcriptAvailable,
    call.audioFilename,
    call.audioMimeType,
    call.audioSizeBytes,
    call.matchedSubmissionId,
    call.matchedVisitorId,
    call.matchStatus,
    call.matchConfidence,
    call.matchedAt,
    safeJson(callRawMetadata(raw, call), 3000)
  ).run();

  const row = await env.DB.prepare(
    `SELECT id FROM calls WHERE source = ? AND source_message_id = ?`
  ).bind(call.source, call.sourceMessageId).first();
  return { existed: Boolean(existing), id: row?.id || existing?.id || null };
}

function makeTranscriptSnippet(value) {
  const text = cleanText(value, 1000);
  if (!text) return '';
  return text.length > 200 ? `${text.slice(0, 197).trim()}...` : text;
}

function callRawMetadata(raw, call) {
  return {
    source: call.source,
    message_id: call.sourceMessageId,
    thread_id: call.sourceThreadId,
    from: call.emailFrom,
    subject: call.emailSubject,
    message_length: call.durationSeconds,
    mailbox: call.mailbox,
    source_email_ts: call.sourceEmailTs,
    created_at: call.createdAt,
    ingested_at: call.ingestedAt,
    updated_at: call.updatedAt,
    raw_message_size: Math.max(0, Math.round(Number(raw.raw_message_size || raw.sizeEstimate || raw.size_estimate || 0) || 0)),
  };
}

function normalizePages(pages) {
  if (!Array.isArray(pages)) return [];
  return pages.slice(-20).map((page) => ({
    at: cleanText(page && page.at, 40),
    path: cleanText(page && page.path, 700),
    title: cleanText(page && page.title, 200),
    referrer: cleanText(page && page.referrer, 700),
  })).filter((page) => page.path || page.title);
}

function normalizeAttribution(raw, defaultFormName = 'unknown_form') {
  const data = parseMaybeJson(raw) || {};
  const pages = normalizePages(data.pages);
  const attribution = {
    internal: data.internal === true || data.openai_ads?.internal === true,
    formName: cleanText(data.form_name || defaultFormName, 100),
    visitorId: cleanText(data.visitor_id, 140),
    visitorFirstSeenAt: cleanText(data.visitor_first_seen_at, 40),
    visitorLastSeenAt: cleanText(data.visitor_last_seen_at, 40),
    visitorVisitCount: Number.isFinite(Number(data.visitor_visit_count)) ? Number(data.visitor_visit_count) : 0,
    visitorIsReturning: Number(data.visitor_is_returning) ? 1 : 0,
    sessionId: cleanText(data.session_id, 120),
    firstTouchId: cleanText(data.first_touch_id, 120),
    firstTouchJson: safeJson(data.first_touch || {}, 8000),
    openAiClickReference: data.openai_ads?.allowed === true && typeof data.openai_ads.oppref === 'string'
      && data.openai_ads.oppref.length <= 8192 ? data.openai_ads.oppref : '',
    openAiSuppressionReason: data.openai_ads?.allowed === false ? cleanText(data.openai_ads.reason || 'permission_missing', 40) : '',
    landingPage: cleanText(data.landing_page, 700),
    currentPage: cleanText(data.current_page, 700),
    referrer: cleanText(data.referrer, 700),
    source: cleanText(data.source, 120),
    medium: cleanText(data.medium, 120),
    campaign: cleanText(data.campaign, 160),
    term: cleanText(data.term, 180),
    content: cleanText(data.content, 180),
    gclid: cleanText(data.gclid, 250),
    gbraid: cleanText(data.gbraid, 250),
    wbraid: cleanText(data.wbraid, 250),
    msclkid: cleanText(data.msclkid, 250),
    gaClientId: cleanText(data.ga_client_id, 120),
    gaSessionId: cleanText(data.ga_session_id, 120),
    statcounterVisitorId: cleanText(data.statcounter_visitor_id, 120),
    firstSeenAt: cleanText(data.first_seen_at, 40),
    formStartedAt: cleanText(data.form_started_at, 40),
    formSubmittedAt: cleanText(data.form_submitted_at, 40),
    pageCount: Number.isFinite(Number(data.page_count)) ? Number(data.page_count) : pages.length,
    pages,
    rawJson: safeJson(data, 20000),
  };

  if (!attribution.source && attribution.gclid) {
    attribution.source = 'google';
    attribution.medium = 'cpc';
  }
  if (!attribution.source) attribution.source = 'unknown';
  if (!attribution.medium) attribution.medium = 'unknown';
  if (attribution.pageCount < pages.length) attribution.pageCount = pages.length;

  return attribution;
}

function firstHeaderValue(value) {
  return cleanText(String(value || '').split(',')[0], 120);
}

function normalizeVisitorContext(raw) {
  const data = raw || {};
  return {
    internal: data.internal === true,
    ip: cleanText(data.ip, 80),
    userAgent: cleanText(data.userAgent, 1000),
    acceptLanguage: cleanText(data.acceptLanguage, 300),
    country: cleanText(data.country, 80),
    region: cleanText(data.region, 120),
    city: cleanText(data.city, 120),
    timezone: cleanText(data.timezone, 80),
    asn: cleanText(data.asn, 40),
    asOrganization: cleanText(data.asOrganization, 200),
    cfRay: cleanText(data.cfRay, 120),
  };
}

function getVisitorContext(request, internal = false) {
  const cf = request.cf || {};
  return normalizeVisitorContext({
    internal: internal === true || String(request.headers.get('Cookie') || '').split(';').some(part => part.trim() === 'dc_internal=1'),
    ip: request.headers.get('CF-Connecting-IP')
      || firstHeaderValue(request.headers.get('X-Forwarded-For'))
      || '',
    userAgent: request.headers.get('User-Agent') || '',
    acceptLanguage: request.headers.get('Accept-Language') || '',
    country: cf.country || request.headers.get('CF-IPCountry') || '',
    region: cf.region || cf.regionCode || '',
    city: cf.city || '',
    timezone: cf.timezone || '',
    asn: cf.asn || '',
    asOrganization: cf.asOrganization || '',
    cfRay: request.headers.get('CF-Ray') || '',
  });
}

// Click references belong to saved inquiries, not visitor browsing history.
function withoutVisitorClickReference(value) {
  if (Array.isArray(value)) return value.map(withoutVisitorClickReference);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !['oppref', 'openaiclickreference'].includes(key.toLowerCase()))
      .map(([key, item]) => [key, withoutVisitorClickReference(item)]));
  }
  if (typeof value !== 'string' || !value.includes('?')) return value;
  const queryAt = value.indexOf('?');
  const hashAt = value.indexOf('#', queryAt);
  const query = value.slice(queryAt + 1, hashAt < 0 ? undefined : hashAt);
  const remaining = query.split('&').filter(part => {
    try { return decodeURIComponent(part.split('=')[0]).toLowerCase() !== 'oppref'; }
    catch { return true; }
  });
  return value.slice(0, queryAt) + (remaining.length ? '?' + remaining.join('&') : '')
    + (hashAt < 0 ? '' : value.slice(hashAt));
}

// Refused beacons cost no D1 rows. The page ignores the answer, so a refusal never shows a visitor anything.
function beaconRefused(check) {
  return new Response(JSON.stringify({ success: false, recorded: false, reason: check.reason }), {
    status: check.status, headers: CORS_HEADERS,
  });
}

// Per-address share, then the shared daily budget (beacon-guard.js reserveBeaconRows). The first shared refusal of a UTC day
// sends ONE alert email to the owner, also counted against the beacon-alert email cap; it never delays the beacon answer.
async function takeBeaconBudget(request, env, ctx, rows) {
  const result = await reserveBeaconRows(env, request, rows);
  if (!result.ok && result.firstToday) {
    const alert = (async () => {
      try {
        if (!(await reserveDailyRows(env, 'beacon-alert', 1, dailyBudget(env, 'BEACON_ALERT_DAILY', BEACON_ALERT_DAILY_DEFAULT)))) return;
        const mail = beaconBudgetEmail(env, await beaconRowsUsed(env));
        await sendLeadMonitorEmail(env, mail.subject, mail.text, mail.html);
      } catch (err) {
        console.error('Beacon budget alert email failed:', err && err.message);
      }
    })();
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(alert); else await alert;
  }
  return result;
}

async function handlePageview(request, env, ctx) {
  const check = await checkBeaconRequest(request, env);
  if (!check.ok) return beaconRefused(check);
  let body = {};
  try {
    body = await readBeaconBody(request);
  } catch (e) {
    const tooLarge = e && e.message === 'too_large';
    return new Response(JSON.stringify({ success: false, error: tooLarge ? 'Body too large' : 'Invalid JSON body' }), {
      status: tooLarge ? 413 : 400, headers: CORS_HEADERS,
    });
  }

  body = withoutVisitorClickReference({ ...body, attribution: parseMaybeJson(body.attribution) });
  const attribution = normalizeAttribution(body.attribution || body, 'pageview');
  delete attribution.openAiClickReference;
  const page = body.page && typeof body.page === 'object' ? body.page : {};
  const visitorContext = getVisitorContext(request, body.internal === true || attribution.internal);

  if (!isWellFormedVisitorId(attribution.visitorId)) {
    return new Response(JSON.stringify({ success: true, recorded: false, reason: 'visitor_id' }), {
      status: 200, headers: CORS_HEADERS,
    });
  }
  // The profile read tells us whether this visitor is new (12 rows written) or known (about 7) before we spend budget.
  const existing = await getVisitorProfile(env, attribution.visitorId);
  const budget = await takeBeaconBudget(request, env, ctx, existing ? ROWS_KNOWN_VISITOR : ROWS_NEW_VISITOR);
  if (!budget.ok) {
    return new Response(JSON.stringify({ success: true, recorded: false, reason: budget.reason }), {
      status: 200, headers: CORS_HEADERS,
    });
  }

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(recordVisitorPageview(env, attribution, visitorContext, page, existing));
  } else {
    await recordVisitorPageview(env, attribution, visitorContext, page, existing);
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200, headers: CORS_HEADERS,
  });
}

// form_start / form_error measure lead-form abandonment against D1 submissions.
const VISITOR_INTENT_EVENT_TYPES = new Set(['phone_click', 'email_click', 'form_start', 'form_error']);

async function handleVisitorEvent(request, env, ctx) {
  const check = await checkBeaconRequest(request, env);
  if (!check.ok) return beaconRefused(check);
  let body = {};
  try {
    body = await readBeaconBody(request);
  } catch (e) {
    const tooLarge = e && e.message === 'too_large';
    return new Response(JSON.stringify({ success: false, error: tooLarge ? 'Body too large' : 'Invalid JSON body' }), {
      status: tooLarge ? 413 : 400, headers: CORS_HEADERS,
    });
  }

  const eventType = cleanText(body.event_type, 40);
  if (!VISITOR_INTENT_EVENT_TYPES.has(eventType)) {
    return new Response(JSON.stringify({ success: false, error: 'Unsupported event_type' }), {
      status: 400, headers: CORS_HEADERS,
    });
  }

  body = withoutVisitorClickReference({ ...body, attribution: parseMaybeJson(body.attribution) });
  const attribution = normalizeAttribution(body.attribution || {}, eventType);
  delete attribution.openAiClickReference;
  const page = body.page && typeof body.page === 'object' ? body.page : {};
  const target = cleanText(body.target, 220);
  const linkText = cleanText(body.link_text, 220);
  const visitorContext = getVisitorContext(request, body.internal === true || attribution.internal);

  if (!isWellFormedVisitorId(attribution.visitorId) || !attribution.sessionId) {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  const budget = await takeBeaconBudget(request, env, ctx, ROWS_NEW_VISITOR);
  if (!budget.ok) return new Response(null, { status: 204, headers: CORS_HEADERS });

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(recordVisitorIntentEvent(env, eventType, target, linkText, attribution, visitorContext, page));
  } else {
    await recordVisitorIntentEvent(env, eventType, target, linkText, attribution, visitorContext, page);
  }

  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

async function recordVisitorIntentEvent(env, eventType, target, linkText, attribution, visitor, page) {
  if (!env.DB || !attribution.visitorId) return;

  const now = new Date().toISOString();
  const pagePath = cleanText((page && page.path) || attribution.currentPage || attribution.landingPage, 700);
  const pageTitle = cleanText((page && page.title) || '', 200);
  const attributionJson = safeJson({ target, link_text: linkText }, 2000);

  try {
    await env.DB.prepare(`
      INSERT INTO visitor_events (
        created_at, visitor_id, session_id, event_type,
        page_path, page_title, referrer,
        source, medium, campaign, term,
        visitor_ip, visitor_country, visitor_region, visitor_city,
        attribution_json, visitor_context_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      now,
      attribution.visitorId,
      attribution.sessionId,
      eventType,
      pagePath,
      pageTitle,
      attribution.referrer,
      attribution.source,
      attribution.medium,
      attribution.campaign,
      attribution.term,
      visitor.ip,
      visitor.country,
      visitor.region,
      visitor.city,
      attributionJson,
      safeJson(visitor, 4000)
    ).run();

    await env.DB.prepare(`
      INSERT INTO visitor_profiles (
        visitor_id, first_seen_at, last_seen_at, last_session_id,
        first_landing_page, last_page, last_title, referrer,
        source, medium, campaign, term,
        gclid, gbraid, wbraid, ga_client_id, statcounter_visitor_id,
        visitor_ip, visitor_user_agent, visitor_country, visitor_region, visitor_city,
        visitor_timezone, visitor_asn, visitor_as_organization,
        visit_count, pageview_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(visitor_id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        last_session_id = CASE WHEN excluded.last_session_id != '' THEN excluded.last_session_id ELSE visitor_profiles.last_session_id END,
        last_page = CASE WHEN excluded.last_page != '' THEN excluded.last_page ELSE visitor_profiles.last_page END,
        last_title = CASE WHEN excluded.last_title != '' THEN excluded.last_title ELSE visitor_profiles.last_title END,
        source = CASE WHEN visitor_profiles.source = '' THEN excluded.source ELSE visitor_profiles.source END,
        medium = CASE WHEN visitor_profiles.medium = '' THEN excluded.medium ELSE visitor_profiles.medium END,
        campaign = CASE WHEN visitor_profiles.campaign = '' THEN excluded.campaign ELSE visitor_profiles.campaign END,
        term = CASE WHEN visitor_profiles.term = '' THEN excluded.term ELSE visitor_profiles.term END,
        gclid = CASE WHEN excluded.gclid != '' THEN excluded.gclid ELSE visitor_profiles.gclid END,
        gbraid = CASE WHEN excluded.gbraid != '' THEN excluded.gbraid ELSE visitor_profiles.gbraid END,
        wbraid = CASE WHEN excluded.wbraid != '' THEN excluded.wbraid ELSE visitor_profiles.wbraid END,
        ga_client_id = CASE WHEN excluded.ga_client_id != '' THEN excluded.ga_client_id ELSE visitor_profiles.ga_client_id END,
        statcounter_visitor_id = CASE WHEN excluded.statcounter_visitor_id != '' THEN excluded.statcounter_visitor_id ELSE visitor_profiles.statcounter_visitor_id END,
        visitor_ip = CASE WHEN excluded.visitor_ip != '' THEN excluded.visitor_ip ELSE visitor_profiles.visitor_ip END,
        visitor_user_agent = CASE WHEN excluded.visitor_user_agent != '' THEN excluded.visitor_user_agent ELSE visitor_profiles.visitor_user_agent END,
        visitor_country = CASE WHEN excluded.visitor_country != '' THEN excluded.visitor_country ELSE visitor_profiles.visitor_country END,
        visitor_region = CASE WHEN excluded.visitor_region != '' THEN excluded.visitor_region ELSE visitor_profiles.visitor_region END,
        visitor_city = CASE WHEN excluded.visitor_city != '' THEN excluded.visitor_city ELSE visitor_profiles.visitor_city END,
        visitor_timezone = CASE WHEN excluded.visitor_timezone != '' THEN excluded.visitor_timezone ELSE visitor_profiles.visitor_timezone END,
        visitor_asn = CASE WHEN excluded.visitor_asn != '' THEN excluded.visitor_asn ELSE visitor_profiles.visitor_asn END,
        visitor_as_organization = CASE WHEN excluded.visitor_as_organization != '' THEN excluded.visitor_as_organization ELSE visitor_profiles.visitor_as_organization END,
        visit_count = CASE WHEN excluded.visit_count > visitor_profiles.visit_count THEN excluded.visit_count ELSE visitor_profiles.visit_count END
    `).bind(
      attribution.visitorId,
      attribution.visitorFirstSeenAt || now,
      now,
      attribution.sessionId,
      attribution.landingPage,
      pagePath,
      pageTitle,
      attribution.referrer,
      attribution.source,
      attribution.medium,
      attribution.campaign,
      attribution.term,
      attribution.gclid,
      attribution.gbraid,
      attribution.wbraid,
      attribution.gaClientId,
      attribution.statcounterVisitorId,
      visitor.ip,
      visitor.userAgent,
      visitor.country,
      visitor.region,
      visitor.city,
      visitor.timezone,
      visitor.asn,
      visitor.asOrganization,
      attribution.visitorVisitCount,
      0
    ).run();
  } catch (err) {
    if (!isMissingColumnError(err) && !isMissingTableError(err)) {
      console.error('Visitor intent event error:', err.message);
    }
  }
}

async function recordVisitorPageview(env, attribution, visitor, page, knownProfile) {
  if (!env.DB || !attribution.visitorId) return;

  const now = new Date().toISOString();
  const pagePath = cleanText((page && page.path) || attribution.currentPage || attribution.landingPage, 700);
  const pageTitle = cleanText((page && page.title) || '', 200);
  const existing = knownProfile === undefined ? await getVisitorProfile(env, attribution.visitorId) : knownProfile;
  const previousSessionId = existing && existing.last_session_id ? existing.last_session_id : '';
  const isNewSession = Boolean(previousSessionId && previousSessionId !== attribution.sessionId);

  try {
    await env.DB.prepare(`
      INSERT INTO visitor_events (
        created_at, visitor_id, session_id, event_type,
        page_path, page_title, referrer,
        source, medium, campaign, term,
        visitor_ip, visitor_country, visitor_region, visitor_city,
        attribution_json, visitor_context_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      now,
      attribution.visitorId,
      attribution.sessionId,
      'pageview',
      pagePath,
      pageTitle,
      attribution.referrer,
      attribution.source,
      attribution.medium,
      attribution.campaign,
      attribution.term,
      visitor.ip,
      visitor.country,
      visitor.region,
      visitor.city,
      compactEventAttribution(attribution),
      safeJson(visitor, 4000)
    ).run();

    await env.DB.prepare(`
      INSERT INTO visitor_profiles (
        visitor_id, first_seen_at, last_seen_at, last_session_id,
        first_landing_page, last_page, last_title, referrer,
        source, medium, campaign, term,
        gclid, gbraid, wbraid, ga_client_id, statcounter_visitor_id,
        visitor_ip, visitor_user_agent, visitor_country, visitor_region, visitor_city,
        visitor_timezone, visitor_asn, visitor_as_organization,
        visit_count, pageview_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(visitor_id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        last_session_id = excluded.last_session_id,
        last_page = excluded.last_page,
        last_title = excluded.last_title,
        referrer = excluded.referrer,
        source = excluded.source,
        medium = excluded.medium,
        campaign = excluded.campaign,
        term = excluded.term,
        gclid = CASE WHEN excluded.gclid != '' THEN excluded.gclid ELSE visitor_profiles.gclid END,
        gbraid = CASE WHEN excluded.gbraid != '' THEN excluded.gbraid ELSE visitor_profiles.gbraid END,
        wbraid = CASE WHEN excluded.wbraid != '' THEN excluded.wbraid ELSE visitor_profiles.wbraid END,
        ga_client_id = CASE WHEN excluded.ga_client_id != '' THEN excluded.ga_client_id ELSE visitor_profiles.ga_client_id END,
        statcounter_visitor_id = CASE WHEN excluded.statcounter_visitor_id != '' THEN excluded.statcounter_visitor_id ELSE visitor_profiles.statcounter_visitor_id END,
        visitor_ip = excluded.visitor_ip,
        visitor_user_agent = excluded.visitor_user_agent,
        visitor_country = excluded.visitor_country,
        visitor_region = excluded.visitor_region,
        visitor_city = excluded.visitor_city,
        visitor_timezone = excluded.visitor_timezone,
        visitor_asn = excluded.visitor_asn,
        visitor_as_organization = excluded.visitor_as_organization,
        visit_count = CASE WHEN excluded.visit_count > visitor_profiles.visit_count THEN excluded.visit_count ELSE visitor_profiles.visit_count END,
        pageview_count = visitor_profiles.pageview_count + 1
    `).bind(
      attribution.visitorId,
      attribution.visitorFirstSeenAt || now,
      now,
      attribution.sessionId,
      attribution.landingPage,
      pagePath,
      pageTitle,
      attribution.referrer,
      attribution.source,
      attribution.medium,
      attribution.campaign,
      attribution.term,
      attribution.gclid,
      attribution.gbraid,
      attribution.wbraid,
      attribution.gaClientId,
      attribution.statcounterVisitorId,
      visitor.ip,
      visitor.userAgent,
      visitor.country,
      visitor.region,
      visitor.city,
      visitor.timezone,
      visitor.asn,
      visitor.asOrganization,
      attribution.visitorVisitCount,
      1
    ).run();

    // A flood that varies session_id must not turn into an email per request: at most a few alert emails a day.
    if (existing && Number(existing.alert_enabled) && isNewSession && existing.last_alerted_session_id !== attribution.sessionId
        && await reserveDailyRows(env, 'beacon-alert', 1, dailyBudget(env, 'BEACON_ALERT_DAILY', BEACON_ALERT_DAILY_DEFAULT))) {
      await sendVisitorReturnAlert(env, existing, attribution, visitor, pagePath, pageTitle);
      await env.DB.prepare(`
        UPDATE visitor_profiles
        SET last_alerted_session_id = ?
        WHERE visitor_id = ?
      `).bind(attribution.sessionId, attribution.visitorId).run();
    }
  } catch (err) {
    if (!isMissingColumnError(err)) {
      console.error('Visitor pageview error:', err.message);
    }
  }
}

async function getVisitorProfile(env, visitorId) {
  try {
    return await env.DB.prepare(`
      SELECT *
      FROM visitor_profiles
      WHERE visitor_id = ?
    `).bind(visitorId).first();
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    return null;
  }
}

async function sendVisitorReturnAlert(env, profile, attribution, visitor, pagePath, pageTitle) {
  if (!env.RESEND_API_KEY) return;
  const label = profile.label || 'Labeled visitor';
  const to = staffAlertRecipients(env, profile.alert_email);
  const currentPageUrl = absoluteSiteUrl(pagePath);
  const currentPageLabel = pageTitle ? `${pagePath} (${pageTitle})` : pagePath;
  const dashboardUrl = adminDashboardUrl(env, attribution.visitorId);
  const sessionTrail = buildAttributionPageTrail(attribution, pagePath, pageTitle);
  const recentEvents = await getRecentVisitorEvents(env, attribution.visitorId);
  const recentKnownTrail = recentEvents.map((event) => ({
    at: event.created_at || '',
    path: event.page_path || '',
    title: event.page_title || '',
  })).filter((event) => event.path || event.title);
  const location = [visitor.city, visitor.region, visitor.country].filter(Boolean).join(', ');
  const network = [visitor.asn ? `AS${visitor.asn}` : '', visitor.asOrganization].filter(Boolean).join(' ');
  const sourceMedium = [attribution.source, attribution.medium].filter(Boolean).join(' / ');
  const firstSeen = profile.first_seen_at || attribution.visitorFirstSeenAt || attribution.firstSeenAt || '';
  const previousSeen = profile.last_seen_at || attribution.visitorLastSeenAt || '';
  const visitCount = attribution.visitorVisitCount || profile.visit_count || '';
  const pageviewCount = profile.pageview_count ? Number(profile.pageview_count) + 1 : '';
  const googleClickId = attribution.gclid ? 'Present' : '';
  const subjectPage = pageTitle || pagePath || 'site';
  const subject = `Dolphin alert: ${label} returned`;
  const summaryRows = [
    ['Visitor label', label],
    ['Visitor ID', attribution.visitorId],
    ['Visit count', visitCount],
    ['Known pageviews', pageviewCount],
    ['First seen', formatAlertTime(firstSeen)],
    ['Previous seen', formatAlertTime(previousSeen)],
    ['Current session', attribution.sessionId],
  ];
  const attributionRows = [
    ['Source / medium', sourceMedium],
    ['Campaign', attribution.campaign],
    ['Keyword', attribution.term],
    ['Google Ads click ID', googleClickId],
    ['GA client ID', attribution.gaClientId],
    ['StatCounter visitor ID', attribution.statcounterVisitorId],
    ['Landing page', attribution.landingPage],
    ['Referrer', attribution.referrer],
  ];
  const visitorRows = [
    ['IP address', visitor.ip],
    ['Location', location],
    ['Network', network],
    ['Language', visitor.acceptLanguage],
    ['Browser', summarizeUserAgent(visitor.userAgent)],
    ['CF-Ray', visitor.cfRay],
  ];
  const text = [
    `Dolphin visitor returned: ${label}`,
    '',
    `Just visited: ${subjectPage}`,
    currentPageUrl ? `URL: ${currentPageUrl}` : '',
    '',
    'Visitor:',
    ...summaryRows.filter((row) => row[1]).map((row) => `${row[0]}: ${row[1]}`),
    '',
    'Attribution:',
    ...attributionRows.filter((row) => row[1]).map((row) => `${row[0]}: ${row[1]}`),
    '',
    'Visitor context:',
    ...visitorRows.filter((row) => row[1]).map((row) => `${row[0]}: ${row[1]}`),
    '',
    'This visit so far:',
    ...formatTextTrail(sessionTrail),
    '',
    'Recent known pages:',
    ...formatTextTrail(recentKnownTrail),
    '',
    `Dashboard: ${dashboardUrl}`,
  ].filter((line) => line !== '').join('\n');
  const html = `
    <div style="font-family:Arial,sans-serif;color:#1f2937;max-width:760px;line-height:1.45;">
      <div style="border-bottom:4px solid #c9a45c;padding-bottom:12px;margin-bottom:18px;">
        <p style="margin:0 0 4px;color:#64748b;font-size:13px;text-transform:uppercase;letter-spacing:.04em;">Dolphin first-party visitor alert</p>
        <h2 style="color:#0a2540;margin:0;font-size:24px;">${esc(label)} returned</h2>
      </div>

      <div style="background:#f8fafc;border:1px solid #d9e2ec;border-radius:8px;padding:14px 16px;margin-bottom:18px;">
        <p style="margin:0 0 6px;font-size:13px;color:#64748b;">Just visited</p>
        <p style="margin:0;font-size:18px;font-weight:bold;color:#0a2540;">${esc(pageTitle || pagePath || 'Unknown page')}</p>
        ${currentPageUrl ? `<p style="margin:6px 0 0;"><a href="${esc(currentPageUrl)}" style="color:#145c9e;">${esc(currentPageLabel)}</a></p>` : ''}
      </div>

      ${renderAlertTable('Visitor', summaryRows)}
      ${renderTrailSection('This visit so far', sessionTrail)}
      ${renderTrailSection('Recent known pages', recentKnownTrail)}
      ${renderAlertTable('Google and attribution', attributionRows)}
      ${renderAlertTable('Visitor context', visitorRows)}

      <p style="margin:24px 0 8px;">
        <a href="${esc(dashboardUrl)}" style="display:inline-block;background:#0a2540;color:#fff;text-decoration:none;padding:11px 16px;border-radius:6px;font-weight:bold;">Open dashboard filtered to this visitor</a>
      </p>
      <p style="font-size:12px;color:#64748b;margin-top:18px;">This alert came from Dolphin first-party visitor tracking. StatCounter sends a link; this email includes the useful context directly.</p>
    </div>
  `;

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'Dolphin Visitor Alerts <noreply@dolphincentrifuge.com>',
      to,
      subject,
      text,
      html,
    }),
  });
  if (!response.ok) {
    console.error('Visitor alert email error:', { status: response.status });
  }
}

async function getRecentVisitorEvents(env, visitorId) {
  if (!env.DB || !visitorId) return [];
  try {
    const { results } = await env.DB.prepare(`
      SELECT created_at, page_path, page_title
      FROM visitor_events
      WHERE visitor_id = ?
      ORDER BY created_at DESC
      LIMIT 10
    `).bind(visitorId).all();
    return results || [];
  } catch (err) {
    if (!isMissingColumnError(err)) {
      console.error('Visitor event trail error:', err.message);
    }
    return [];
  }
}

function adminDashboardUrl(env, visitorId) {
  const fallback = 'https://dolphincentrifuge.com/admin/submissions/';
  const rawBase = cleanText(env.ADMIN_DASHBOARD_URL || env.DASHBOARD_URL || fallback, 700);
  try {
    const url = new URL(rawBase || fallback);
    if (visitorId) url.searchParams.set('q', visitorId);
    return url.href;
  } catch (e) {
    return `${fallback}?q=${encodeURIComponent(visitorId || '')}`;
  }
}

function absoluteSiteUrl(pathOrUrl) {
  const value = cleanText(pathOrUrl, 700);
  if (!value) return '';
  try {
    return new URL(value, 'https://dolphincentrifuge.com').href;
  } catch (e) {
    return '';
  }
}

function formatAlertTime(value) {
  const clean = cleanText(value, 80);
  if (!clean) return '';
  const date = new Date(clean);
  if (Number.isNaN(date.getTime())) return clean;
  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function summarizeUserAgent(userAgent) {
  const ua = cleanText(userAgent, 300);
  if (!ua) return '';
  const browser = ua.includes('Edg/') ? 'Edge'
    : ua.includes('Chrome/') ? 'Chrome'
      : ua.includes('Firefox/') ? 'Firefox'
        : ua.includes('Safari/') ? 'Safari'
          : 'Browser';
  const os = ua.includes('Windows') ? 'Windows'
    : ua.includes('Mac OS X') ? 'macOS'
      : ua.includes('Android') ? 'Android'
        : ua.includes('iPhone') || ua.includes('iPad') ? 'iOS'
          : '';
  return [browser, os].filter(Boolean).join(' on ') || ua.slice(0, 120);
}

function buildAttributionPageTrail(attribution, pagePath, pageTitle) {
  const pages = Array.isArray(attribution.pages) ? attribution.pages.slice(-8) : [];
  const current = {
    at: new Date().toISOString(),
    path: pagePath || attribution.currentPage || '',
    title: pageTitle || '',
  };
  const trail = pages.concat(current).filter((page) => page.path || page.title);
  const deduped = [];
  for (const page of trail) {
    const previous = deduped[deduped.length - 1];
    if (previous && previous.path === page.path && previous.title === page.title) continue;
    deduped.push(page);
  }
  return deduped.slice(-8);
}

function renderAlertTable(title, rows) {
  const visibleRows = rows.filter((row) => row[1] !== undefined && row[1] !== null && String(row[1]).trim() !== '');
  if (!visibleRows.length) return '';
  const body = visibleRows.map((row) => `
    <tr>
      <th style="text-align:left;vertical-align:top;width:170px;padding:7px 9px;border:1px solid #d9e2ec;background:#f8fafc;color:#475569;font-weight:600;">${esc(row[0])}</th>
      <td style="padding:7px 9px;border:1px solid #d9e2ec;color:#1f2937;">${esc(row[1])}</td>
    </tr>
  `).join('');
  return `
    <h3 style="margin:20px 0 8px;color:#0a2540;font-size:16px;">${esc(title)}</h3>
    <table style="border-collapse:collapse;width:100%;font-size:14px;">${body}</table>
  `;
}

function renderTrailSection(title, pages) {
  const visiblePages = (Array.isArray(pages) ? pages : []).filter((page) => page.path || page.title).slice(0, 10);
  if (!visiblePages.length) return '';
  const items = visiblePages.map((page) => {
    const url = absoluteSiteUrl(page.path);
    const label = page.title ? `${page.path || ''} (${page.title})` : page.path;
    const when = formatAlertTime(page.at || page.created_at || '');
    return `
      <li style="margin:0 0 8px;">
        ${url ? `<a href="${esc(url)}" style="color:#145c9e;">${esc(label || url)}</a>` : esc(label)}
        ${when ? `<div style="font-size:12px;color:#64748b;">${esc(when)}</div>` : ''}
      </li>
    `;
  }).join('');
  return `
    <h3 style="margin:20px 0 8px;color:#0a2540;font-size:16px;">${esc(title)}</h3>
    <ol style="margin:0 0 0 22px;padding:0;font-size:14px;">${items}</ol>
  `;
}

function formatTextTrail(pages) {
  const visiblePages = (Array.isArray(pages) ? pages : []).filter((page) => page.path || page.title).slice(0, 10);
  if (!visiblePages.length) return ['No page trail available yet.'];
  return visiblePages.map((page, index) => {
    const label = page.title ? `${page.path || ''} (${page.title})` : page.path;
    const when = formatAlertTime(page.at || page.created_at || '');
    return `${index + 1}. ${label}${when ? ` at ${when}` : ''}`;
  });
}

function isMissingColumnError(err) {
  const message = err && err.message ? String(err.message).toLowerCase() : '';
  return message.includes('no such column') || message.includes('has no column named');
}

// A whole table (not just a column) being absent — used by best-effort read paths
// (e.g. the summary KPIs) that should degrade to 0 rather than 500 on a fresh DB.
function isMissingTableError(err) {
  const message = err && err.message ? String(err.message).toLowerCase() : '';
  return message.includes('no such table');
}

function splitName(fullName) {
  const parts = cleanText(fullName, 200).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

function contactLabelFromRow(row) {
  const name = [cleanText(row.firstName, 120), cleanText(row.lastName, 120)].filter(Boolean).join(' ');
  const company = cleanText(row.company, 180);
  const email = cleanText(row.email, 180);
  const phone = cleanText(row.phone, 80);
  if (name && company) return `${name} - ${company}`.slice(0, 160);
  return (name || company || email || phone || '').slice(0, 160);
}

async function updateVisitorIdentityFromSubmission(env, row, attribution, createdAt) {
  if (!attribution || !attribution.visitorId) return;

  const contactName = [cleanText(row.firstName, 120), cleanText(row.lastName, 120)].filter(Boolean).join(' ');
  const contactCompany = cleanText(row.company, 180);
  const contactEmail = cleanText(row.email, 180).toLowerCase();
  const contactPhone = cleanText(row.phone, 80);
  const label = contactLabelFromRow(row);

  if (!contactName && !contactCompany && !contactEmail && !contactPhone && !label) return;

  const now = createdAt || new Date().toISOString();
  const source = cleanText(`form:${row.formType || attribution.formName || 'contact'}`, 80);

  try {
    await env.DB.prepare(`
      INSERT INTO visitor_profiles (
        visitor_id, first_seen_at, last_seen_at,
        label, contact_name, contact_company, contact_email, contact_phone,
        identity_source, identity_confidence, identity_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(visitor_id) DO UPDATE SET
        label = CASE WHEN visitor_profiles.label = '' THEN excluded.label ELSE visitor_profiles.label END,
        contact_name = CASE WHEN excluded.contact_name != '' THEN excluded.contact_name ELSE visitor_profiles.contact_name END,
        contact_company = CASE WHEN excluded.contact_company != '' THEN excluded.contact_company ELSE visitor_profiles.contact_company END,
        contact_email = CASE WHEN excluded.contact_email != '' THEN excluded.contact_email ELSE visitor_profiles.contact_email END,
        contact_phone = CASE WHEN excluded.contact_phone != '' THEN excluded.contact_phone ELSE visitor_profiles.contact_phone END,
        identity_source = CASE
          WHEN visitor_profiles.identity_source = 'manual' THEN visitor_profiles.identity_source
          ELSE excluded.identity_source
        END,
        identity_confidence = CASE
          WHEN visitor_profiles.identity_confidence = 'manual-confirmed' THEN visitor_profiles.identity_confidence
          ELSE excluded.identity_confidence
        END,
        identity_updated_at = excluded.identity_updated_at
    `).bind(
      attribution.visitorId,
      attribution.visitorFirstSeenAt || now,
      now,
      label,
      contactName,
      contactCompany,
      contactEmail,
      contactPhone,
      source,
      'form-confirmed',
      now
    ).run();
  } catch (err) {
    console.error('Visitor identity update skipped:', err.message);
  }
}

async function insertSubmission(env, row) {
  const attribution = row.attribution || normalizeAttribution(null, row.formType || 'contact');
  const visitor = normalizeVisitorContext(row.visitorContext);
  const createdAt = row.createdAt || new Date().toISOString();
  const baseValues = [
    createdAt,
    cleanText(row.firstName, 120),
    cleanText(row.lastName, 120),
    cleanText(row.company, 180),
    cleanText(row.email, 180),
    cleanText(row.phone, 80),
    cleanText(row.contactMethod, 80),
    cleanText(row.country, 120),
    cleanText(row.usState, 120),
    cleanText(row.fluidType, 180),
    cleanText(row.capacity, 180),
    cleanText(row.solidsPercentage, 120),
    cleanText(row.centrifugeCondition, 120),
    cleanText(row.additionalDetails, 5000),
    row.isReconnect ? 1 : 0,
    row.reconnectMatchId || null,
  ];

  try {
    const result = await env.DB.prepare(`
      INSERT INTO submissions (
        created_at, first_name, last_name, company, email, phone,
        contact_method, country, us_state,
        fluid_type, capacity, solids_percentage,
        centrifuge_condition, additional_details,
        is_reconnect, reconnect_match_id,
        form_type,
        attribution_first_touch_json, attribution_openai_click_ref, attribution_openai_suppression_reason,
        attribution_session_id, attribution_first_touch_id,
        attribution_visitor_id, attribution_visitor_first_seen_at, attribution_visitor_last_seen_at,
        attribution_visit_count, attribution_is_returning,
        attribution_landing_page, attribution_current_page, attribution_referrer,
        attribution_source, attribution_medium, attribution_campaign, attribution_term, attribution_content,
        attribution_gclid, attribution_gbraid, attribution_wbraid, attribution_msclkid,
        attribution_ga_client_id, attribution_ga_session_id, attribution_statcounter_visitor_id,
        attribution_first_seen_at, attribution_form_started_at, attribution_form_submitted_at,
        attribution_page_count, attribution_pages_json, attribution_raw_json,
        parts_json, parts_count,
        visitor_ip, visitor_user_agent, visitor_accept_language,
        visitor_country, visitor_region, visitor_city, visitor_timezone,
        visitor_asn, visitor_as_organization, visitor_cf_ray
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?,
        ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?
      )
    `).bind(
      ...baseValues,
      cleanText(row.formType || attribution.formName || 'contact', 100),
      attribution.firstTouchJson,
      attribution.openAiClickReference,
      attribution.openAiSuppressionReason,
      attribution.sessionId,
      attribution.firstTouchId,
      attribution.visitorId,
      attribution.visitorFirstSeenAt,
      attribution.visitorLastSeenAt,
      attribution.visitorVisitCount,
      attribution.visitorIsReturning,
      attribution.landingPage,
      attribution.currentPage,
      attribution.referrer,
      attribution.source,
      attribution.medium,
      attribution.campaign,
      attribution.term,
      attribution.content,
      attribution.gclid,
      attribution.gbraid,
      attribution.wbraid,
      attribution.msclkid,
      attribution.gaClientId,
      attribution.gaSessionId,
      attribution.statcounterVisitorId,
      attribution.firstSeenAt,
      attribution.formStartedAt,
      attribution.formSubmittedAt,
      attribution.pageCount,
      safeJson(attribution.pages, 12000),
      attribution.rawJson,
      cleanText(row.partsJson, 10000),
      Number.isFinite(Number(row.partsCount)) ? Number(row.partsCount) : 0,
      visitor.ip,
      visitor.userAgent,
      visitor.acceptLanguage,
      visitor.country,
      visitor.region,
      visitor.city,
      visitor.timezone,
      visitor.asn,
      visitor.asOrganization,
      visitor.cfRay
    ).run();
    await updateVisitorIdentityFromSubmission(env, row, attribution, createdAt);
    return result;
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;

    try {
      return await env.DB.prepare(`
        INSERT INTO submissions (
          created_at, first_name, last_name, company, email, phone,
          contact_method, country, us_state,
          fluid_type, capacity, solids_percentage,
          centrifuge_condition, additional_details,
          is_reconnect, reconnect_match_id,
          form_type,
          attribution_session_id, attribution_first_touch_id,
          attribution_landing_page, attribution_current_page, attribution_referrer,
          attribution_source, attribution_medium, attribution_campaign, attribution_term, attribution_content,
          attribution_gclid, attribution_gbraid, attribution_wbraid, attribution_msclkid,
          attribution_ga_client_id, attribution_ga_session_id, attribution_statcounter_visitor_id,
          attribution_first_seen_at, attribution_form_started_at, attribution_form_submitted_at,
          attribution_page_count, attribution_pages_json, attribution_raw_json,
          parts_json, parts_count
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?,
          ?,
          ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?
        )
      `).bind(
        ...baseValues,
        cleanText(row.formType || attribution.formName || 'contact', 100),
        attribution.sessionId,
        attribution.firstTouchId,
        attribution.landingPage,
        attribution.currentPage,
        attribution.referrer,
        attribution.source,
        attribution.medium,
        attribution.campaign,
        attribution.term,
        attribution.content,
        attribution.gclid,
        attribution.gbraid,
        attribution.wbraid,
        attribution.msclkid,
        attribution.gaClientId,
        attribution.gaSessionId,
        attribution.statcounterVisitorId,
        attribution.firstSeenAt,
        attribution.formStartedAt,
        attribution.formSubmittedAt,
        attribution.pageCount,
        safeJson(attribution.pages, 12000),
        attribution.rawJson,
        cleanText(row.partsJson, 10000),
        Number.isFinite(Number(row.partsCount)) ? Number(row.partsCount) : 0
      ).run();
    } catch (fallbackErr) {
      if (!isMissingColumnError(fallbackErr)) throw fallbackErr;
    }

    try {
      return await env.DB.prepare(`
        INSERT INTO submissions (
          created_at, first_name, last_name, company, email, phone,
          contact_method, country, us_state,
          fluid_type, capacity, solids_percentage,
          centrifuge_condition, additional_details,
          is_reconnect, reconnect_match_id,
          form_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        ...baseValues,
        cleanText(row.formType || attribution.formName || 'contact', 100)
      ).run();
    } catch (formTypeErr) {
      if (!isMissingColumnError(formTypeErr)) throw formTypeErr;
      // Absolute last resort: original base columns only (form_type column truly absent).
      return env.DB.prepare(`
        INSERT INTO submissions (
          created_at, first_name, last_name, company, email, phone,
          contact_method, country, us_state,
          fluid_type, capacity, solids_percentage,
          centrifuge_condition, additional_details,
          is_reconnect, reconnect_match_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(...baseValues).run();
    }
  }
}

function insertedLeadId(result) {
  const id = Number(result && result.meta && result.meta.last_row_id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

function scheduleLeadAutoGrade(ctx, env, insertResult) {
  const leadId = insertedLeadId(insertResult);
  if (!leadId) {
    console.error('Lead auto-grade skipped: D1 insert did not return last_row_id');
    return;
  }
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(gradeLead(env, leadId));
    return;
  }
  gradeLead(env, leadId);
}

// One email a day when the form caps are reached (form-guard.js). A failure to send it is only logged.
async function sendFormLimitSummary(env, formKind) {
  try {
    const mail = summaryEmail(env, formKind);
    await sendLeadMonitorEmail(env, mail.subject, mail.text, mail.html);
  } catch (err) {
    console.error('Form limit summary email failed:', err && err.message);
  }
}

// The visitor's page shows the phone number and a ready email for any 5xx answer (public/form-fallback.js).
function formLimitResponse() {
  return new Response(
    JSON.stringify({ success: false, error: 'Our online form is not taking requests right now. Please call (248) 522-2573 or email sales@dolphincentrifuge.com.' }),
    { status: 503, headers: CORS_HEADERS }
  );
}

async function handlePartsSubmit(request, env, ctx) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch (e) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid JSON body' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Honeypot spam check
    if (body['bot-field']) {
      return new Response(
        JSON.stringify({ success: false, error: 'Bot detected' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Required Turnstile verification. A Siteverify outage answers 503 so the page shows the call or email box.
    const turnstile = await checkTurnstile(
      body['cf-turnstile-response'], env.TURNSTILE_SECRET_KEY, request, 'parts_rfq'
    );
    if (turnstile === 'unavailable') return formLimitResponse();
    if (turnstile !== 'ok') {
      return new Response(
        JSON.stringify({ success: false, error: 'Please complete the security verification and try again. If it cannot load, call (248) 522-2573.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Customer info
    const customer = body.customer || {};
    const name = (customer.name || '').trim();
    const company = (customer.company || '').trim();
    const email = (customer.email || '').trim();
    const phone = (customer.phone || '').trim();

    if (!name || !company || !email || !phone) {
      return new Response(
        JSON.stringify({ success: false, error: 'Name, company, email, and phone are all required' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid email address' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Parts list
    const rawParts = Array.isArray(body.parts) ? body.parts : [];
    const cleanParts = [];
    for (const p of rawParts) {
      const partNumber = (p.part_number || '').trim();
      const description = (p.description || '').trim();
      const qtyRaw = p.quantity;
      const quantity = parseInt(qtyRaw, 10);
      if (!partNumber && !description && (!qtyRaw || isNaN(quantity))) continue; // skip fully-empty rows
      if (!partNumber || !description || isNaN(quantity) || quantity < 1) {
        return new Response(
          JSON.stringify({ success: false, error: 'Each part row needs a Part Number, Description, and positive Quantity' }),
          { status: 400, headers: CORS_HEADERS }
        );
      }
      cleanParts.push({ partNumber, description, quantity });
    }
    if (cleanParts.length === 0) {
      return new Response(
        JSON.stringify({ success: false, error: 'Add at least one part row' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const attribution = normalizeAttribution(body.attribution || body.dolphin_attribution, 'parts_request_form');
    const visitorContext = getVisitorContext(request, attribution.internal);

    // Build email
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
    const subject = `Parts Request from ${company} - ${cleanParts.length} part${cleanParts.length === 1 ? '' : 's'}`;
    const rowsHtml = cleanParts.map((p) => `
      <tr>
        <td style="padding:8px;border:1px solid #ddd;font-family:monospace;">${esc(p.partNumber)}</td>
        <td style="padding:8px;border:1px solid #ddd;">${esc(p.description)}</td>
        <td style="padding:8px;border:1px solid #ddd;text-align:center;">${p.quantity}</td>
      </tr>
    `).join('');
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:640px;color:#1f2937;">
        <h2 style="color:#0a2540;border-bottom:2px solid #c9a45c;padding-bottom:6px;">Parts Request</h2>
        <p><strong>From:</strong> ${esc(name)}</p>
        <p><strong>Company:</strong> ${esc(company)}</p>
        <p><strong>Email:</strong> <a href="mailto:${esc(email)}">${esc(email)}</a></p>
        <p><strong>Phone:</strong> ${esc(phone)}</p>
        <h3 style="margin-top:24px;">Requested Parts (${cleanParts.length})</h3>
        <table style="border-collapse:collapse;width:100%;font-size:14px;">
          <thead>
            <tr style="background:#0a2540;color:#fff;">
              <th style="padding:8px;border:1px solid #ddd;text-align:left;">Part Number</th>
              <th style="padding:8px;border:1px solid #ddd;text-align:left;">Description</th>
              <th style="padding:8px;border:1px solid #ddd;text-align:center;">Qty</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <p style="margin-top:24px;font-size:12px;color:#6b7280;">Submitted via dolphincentrifuge.com /alfa-laval-centrifuge-parts/</p>
      </div>
    `;

    let openaiEventId = null;
    let stored = false;
    let storedId = null;
    // Save to D1 before email so an email outage cannot lose the lead.
    // Daily cap on stored posts (form-guard.js): past it the post is not stored but the owner email still goes out, marked NOT SAVED.
    if (env.DB && (await takeFormStoreSlot(env)) !== 'over') {
      try {
        const nameParts = splitName(name);
        const partsSummary = cleanParts.map((part) => (
          `${part.quantity} x ${part.partNumber} - ${part.description}`
        )).join('\n');

        const insertResult = await insertSubmission(env, {
          firstName: nameParts.firstName,
          lastName: nameParts.lastName,
          company,
          email,
          phone,
          contactMethod: '',
          country: '',
          usState: '',
          fluidType: 'Parts Request',
          capacity: `${cleanParts.length} part${cleanParts.length === 1 ? '' : 's'}`,
          solidsPercentage: '',
          centrifugeCondition: '',
          additionalDetails: partsSummary,
          isReconnect: 0,
          reconnectMatchId: null,
          formType: attribution.formName || 'parts_request_form',
          attribution,
          visitorContext,
          partsJson: safeJson(cleanParts, 10000),
          partsCount: cleanParts.length,
        });
        stored = Boolean(insertResult && insertResult.success !== false);
        storedId = insertResult?.meta?.last_row_id ?? null;
        scheduleLeadAutoGrade(ctx, env, insertResult);
        openaiEventId = savedLeadEventId(insertResult);
        scheduleOpenAiLead(ctx, { env, request, attribution: body.attribution || body.dolphin_attribution, eventId: openaiEventId, email });
      } catch (dbErr) {
        console.error('D1 insert error (parts):', { status: 'unavailable' });
      }
    }

    if (!stored) {
      const slot = await takeNotSavedEmailSlot(env);
      if (!slot.send) {
        if (slot.summary) await sendFormLimitSummary(env, 'parts');
        return formLimitResponse();
      }
    }
    const resendResponse = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'Dolphin Centrifuge <noreply@dolphincentrifuge.com>',
        to: formNotifyRecipients(env),
        reply_to: email,
        subject: stored ? subject : subject + ' | NOT SAVED TO DASHBOARD',
        html: html,
      }),
    });

    // The visitor is told "received" only when the lead reached sales (email) or was stored (dashboard).
    // If only one of the two worked, say so where the owner will see it.
    if (!resendResponse.ok) {
      console.error('Resend API error (parts):', { status: resendResponse.status });
      if (!stored) {
        return new Response(
          JSON.stringify({ success: false, error: 'Email send failed - please call (248) 522-2573' }),
          { status: 500, headers: CORS_HEADERS }
        );
      }
      await markLeadEmailNotSent(env, storedId, resendResponse.status);
    }

    return new Response(
      JSON.stringify({ success: true, openai_event_id: openaiEventId }),
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (err) {
    console.error('Parts submit error:', err && err.message);
    return new Response(
      JSON.stringify({ success: false, error: 'Server error - please call (248) 522-2573' }),
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

// ── FORM: Handle a contact form submission ───────────────────
// Daily cap on quotes that arrive through the MCP key. Counts today's stored MCP quotes (index idx_attribution_source holds
// only a handful of 'mcp' rows). 'unknown' (D1 cannot answer) fails closed: without a count the cap cannot be kept.
const MCP_QUOTES_PER_DAY_DEFAULT = 25;
async function mcpDailyQuoteState(env) {
  if (!env.DB) return 'unknown';
  try {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM submissions WHERE attribution_source = 'mcp' AND created_at >= ?`
    ).bind(utcDay()).first();
    return Number(row?.n || 0) >= dailyBudget(env, 'MCP_QUOTES_PER_DAY', MCP_QUOTES_PER_DAY_DEFAULT) ? 'full' : 'ok';
  } catch (err) {
    console.error('MCP quote cap unavailable:', err && err.message);
    return 'unknown';
  }
}

// A lead that was saved but whose email to sales failed: say so on the saved row (the dashboard shows it) so the daily
// lead monitor can tell the owner. One row written, only on failure.
async function markLeadEmailNotSent(env, submissionId, status) {
  if (!env.DB || !submissionId) return;
  try {
    await env.DB.prepare(
      `UPDATE submissions SET admin_notes = ? WHERE id = ?`
    ).bind(`EMAIL NOT SENT to sales (HTTP ${Number(status) || 0}) at ${new Date().toISOString()}. Reply to this lead from the dashboard.`, submissionId).run();
  } catch (err) {
    console.error('Could not mark lead as not emailed:', err && err.message);
  }
}

// True when the request carries the dolphin-mcp shared secret (constant-time compare).
async function isMcpSubmission(request, env) {
  const given = request.headers.get('X-Dolphin-MCP-Key');
  if (!given || !env.MCP_SUBMIT_KEY) return false;
  const digest = async (v) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
  const [a, b] = await Promise.all([digest(given), digest(env.MCP_SUBMIT_KEY)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function handleFormSubmit(request, env, ctx) {
  try {
    // Parse form data
    const contentType = request.headers.get('Content-Type') || '';
    let fields = {};
    try {
      if (contentType.includes('application/json')) {
        fields = await request.json();
      } else {
        const formData = await request.formData();
        for (const [key, value] of formData.entries()) {
          fields[key] = value;
        }
      }
    } catch (e) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid body' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Honeypot spam check
    if (fields['bot-field']) {
      return new Response(
        JSON.stringify({ success: false, error: 'Bot detected' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Required Turnstile verification. The dolphin-mcp Worker (service binding)
    // authenticates with the shared MCP_SUBMIT_KEY secret instead.
    const viaMcp = await isMcpSubmission(request, env);
    let submissionId = null;
    // A Siteverify outage answers 503 (formLimitResponse) so the page shows the call or email box; a rejected token stays 400.
    const turnstile = viaMcp ? 'ok' : await checkTurnstile(
      fields['cf-turnstile-response'], env.TURNSTILE_SECRET_KEY, request, 'contact'
    );
    if (turnstile === 'unavailable') return formLimitResponse();
    if (turnstile !== 'ok') {
      return new Response(
        JSON.stringify({ success: false, error: 'Please complete the security verification and try again. If it cannot load, call (248) 522-2573.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    // MCP quotes skip Turnstile (an agent cannot solve it), so they have a hard daily cap instead.
    // Per caller first (3 a UTC day, form-guard.js takeMcpCallerSlot, one usage_meter upsert), then the world-wide 25.
    if (viaMcp) {
      const callerState = await takeMcpCallerSlot(env, request);
      if (callerState !== 'ok') {
        return new Response(
          JSON.stringify({ success: false, error: 'This AI agent has reached its daily limit for quote requests. Please email sales@dolphincentrifuge.com or call (248) 522-2573.' }),
          { status: callerState === 'over' ? 429 : 503, headers: CORS_HEADERS }
        );
      }
      const mcpState = await mcpDailyQuoteState(env);
      if (mcpState !== 'ok') {
        return new Response(
          JSON.stringify({ success: false, error: 'Quote requests through AI agents are at their daily limit. Please email sales@dolphincentrifuge.com or call (248) 522-2573.' }),
          { status: mcpState === 'full' ? 429 : 503, headers: CORS_HEADERS }
        );
      }
    }

    // Extract fields
    const firstName         = (fields['first_name'] || '').trim();
    const lastName          = (fields['last_name'] || '').trim();
    const company           = (fields['company'] || '').trim();
    const email             = (fields['email'] || '').trim();
    const emailConfirm      = (fields['email_confirm'] || '').trim();
    const phone             = (fields['phone'] || '').trim();
    const contactMethod     = (fields['contact_method'] || '').trim();
    const country           = (fields['country'] || '').trim();
    const usState           = (fields['us_state'] || '').trim();
    const fluidType         = (fields['fluid_type'] || '').trim();
    const capacity          = (fields['required_flow_rate'] || fields['capacity'] || '').trim();
    const solidsPercentage  = (fields['solids_percentage'] || '').trim();
    const centrifugeCondition = (fields['centrifuge_condition'] || '').trim();
    const additionalDetails = (fields['additional_details'] || '').trim();
    const countryOther      = (fields['country_other'] || '').trim();
    const attribution       = normalizeAttribution(fields['dolphin_attribution'] || fields.attribution, 'centrifuge_contact_form');
    const visitorContext    = getVisitorContext(request, attribution.internal);
    const countryDisplay    = country === 'Other' && countryOther ? `Other — ${countryOther}` : country;

    // Basic validation
    if (!firstName || !lastName || !email || !company || !phone || !fluidType) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please fill in all required fields.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (!emailConfirm) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please confirm your email address.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (!contactMethod) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please select your preferred method of contact.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (!country) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please select your country.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (country === 'Other' && !countryOther) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please specify your country.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (!centrifugeCondition) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please select the required centrifuge condition.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please enter a valid email address.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (email !== emailConfirm) {
      return new Response(
        JSON.stringify({ success: false, error: 'Email addresses do not match. Please check and try again.' }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // ── Reconnect check ──────────────────────────────────────
    let isReconnect = 0;
    let reconnectMatchId = null;
    let reconnectMatch = null;

    if (env.DB) {
      try {
        const phoneStripped = phone.replace(/[\s\-().+]/g, '');
        const { results: matches } = await env.DB.prepare(`
          SELECT id, first_name, last_name, company, email, created_at
          FROM submissions
          WHERE +deleted = 0 AND (
            LOWER(email) = LOWER(?)
            OR ${phoneNormSql('phone')} = ?
            OR LOWER(company) = LOWER(?)
          )
          ORDER BY created_at DESC
          LIMIT 1
        `).bind(email, phoneStripped, company).all();

        if (matches && matches.length > 0) {
          isReconnect = 1;
          reconnectMatch = matches[0];
          reconnectMatchId = reconnectMatch.id;
        }
      } catch (dbErr) {
        console.error('Reconnect check error:', dbErr.message);
        // Non-fatal — continue with submission
      }
    }

    // ── Format labels for email ──────────────────────────────
    const contactMethodMap = {
      'phone_dolphin_calls': 'Phone — Dolphin Centrifuge will call them',
      'phone_you_call':      'Phone — They will call Dolphin: (248) 522-2573',
      'email':               'Email',
    };
    const contactMethodLabel = contactMethodMap[contactMethod] || contactMethod;
    // Highlight the contact-method row when the customer asked Dolphin to call THEM
    // (an action item for us) so it stands out in the emailed form.
    const callFromDolphin = contactMethod === 'phone_dolphin_calls';

    const conditionMap = {
      'new_required':      'New centrifuge required',
      'remanufactured_ok': 'Remanufactured acceptable',
    };
    const conditionLabel = conditionMap[centrifugeCondition] || centrifugeCondition;

    // ── Format U.S. phone for email display only ─────────────
    const formatUsPhone = (raw, ctry) => {
      if (ctry !== 'US') return raw;
      const digits = raw.replace(/\D/g, '');
      if (digits.length === 10) return `(${digits.slice(0,3)}) ${digits.slice(3,6)}-${digits.slice(6)}`;
      if (digits.length === 11 && digits[0] === '1') return `(${digits.slice(1,4)}) ${digits.slice(4,7)}-${digits.slice(7)}`;
      return raw;
    };
    const phoneDisplay = formatUsPhone(phone, country);

    // ── Build standard inquiry email HTML ────────────────────
    const row = (label, value, shade, highlight) => `
      <tr style="background-color:${highlight || (shade ? '#f0f0f0' : '#ffffff')}">
        <td style="padding:8px 12px; font-family:Arial,sans-serif; font-size:13px; font-weight:bold; color:#333; border:1px solid #ddd; width:42%; vertical-align:top;">${label}</td>
        <td style="padding:8px 12px; font-family:Arial,sans-serif; font-size:13px; color:#333; border:1px solid #ddd;">${value}</td>
      </tr>`;

    const sectionHeader = (title) => `
      <tr>
        <td colspan="2" style="padding:10px 12px; font-family:Arial,sans-serif; font-size:14px; font-weight:bold; color:#333; background-color:#c8c8c8; border:1px solid #ddd;">${title}</td>
      </tr>`;

    const emailHtml = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Centrifuge Information Request</title></head>
<body style="margin:0; padding:20px; font-family:Arial,sans-serif; background-color:#ffffff;">
  <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; max-width:640px;">
    ${sectionHeader('Customer Details')}
    ${row('Name', `${firstName} ${lastName}`, false)}
    ${row('Company Name', company, true)}
    ${row('Email', `<a href="mailto:${email}" style="color:#1155CC;">${email}</a>`, false)}
    ${row('Phone', phoneDisplay, true)}
    ${row('Preferred method of contact:', callFromDolphin ? `<strong>${contactMethodLabel}</strong>` : contactMethodLabel, false, callFromDolphin ? '#FFE0B2' : null)}
    ${row('Country', countryDisplay, true)}
    ${row('US State', usState || '—', false)}
    ${sectionHeader('Application Details')}
    ${row('Type of Fluid', fluidType, false)}
    ${row('Required Flow Rate', capacity, true)}
    ${row('Percentage of Solids by Volume', solidsPercentage || '—', false)}
    ${row('Do you require a New Centrifuge or is a Remanufactured centrifuge acceptable?', conditionLabel, true)}
    ${row('Additional Details', additionalDetails ? additionalDetails.replace(/\n/g, '<br>') : '—', false)}
  </table>
</body>
</html>`;

    let openaiEventId = null;
    let stored = false;
    // Save to D1 before email so an email outage cannot lose the lead. Daily cap on stored posts (form-guard.js).
    if (env.DB && (await takeFormStoreSlot(env)) !== 'over') {
      try {
        const insertResult = await insertSubmission(env, {
          firstName,
          lastName,
          company,
          email,
          phone,
          contactMethod,
          country,
          usState,
          fluidType,
          capacity,
          solidsPercentage,
          centrifugeCondition,
          additionalDetails,
          isReconnect,
          reconnectMatchId,
          formType: 'contact',
          attribution,
          visitorContext,
          partsJson: '',
          partsCount: 0,
        });
        stored = Boolean(insertResult && insertResult.success !== false);
        scheduleLeadAutoGrade(ctx, env, insertResult);
        openaiEventId = savedLeadEventId(insertResult);
        submissionId = insertResult?.meta?.last_row_id ?? null;
        scheduleOpenAiLead(ctx, { env, request, attribution: fields.dolphin_attribution || fields.attribution, eventId: openaiEventId, email });
      } catch (dbErr) {
        console.error('D1 insert error:', { status: 'unavailable' });
      }
    }

    // ── Send standard inquiry email ──────────────────────────
    if (!stored) {
      const slot = await takeNotSavedEmailSlot(env);
      if (!slot.send) {
        if (slot.summary) await sendFormLimitSummary(env, 'contact');
        return formLimitResponse();
      }
    }
    // A network throw from the send is handled like a failed send (status 0): a stored lead is marked not emailed and the
    // visitor still gets the success answer.
    let resendResponse;
    try {
      resendResponse = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from:     `${firstName} ${lastName} <noreply@dolphincentrifuge.com>`,
          to:       formNotifyRecipients(env),
          reply_to: email,
          subject:  `Centrifuge Information Request | ${firstName} ${lastName}${viaMcp ? ' | via AI agent (MCP)' : ''}${stored ? '' : ' | NOT SAVED TO DASHBOARD'}`,
          html:     emailHtml,
        }),
      });
    } catch (sendErr) {
      console.error('Resend API unreachable:', sendErr && sendErr.message);
      resendResponse = { ok: false, status: 0 };
    }

    // The visitor is told "received" only when the lead reached sales (email) or was stored (dashboard).
    // If only one of the two worked, say so where the owner will see it.
    if (!resendResponse.ok) {
      console.error('Resend API error:', { status: resendResponse.status });
      if (!stored) throw new Error('Email delivery failed. Please call us at (248) 522-2573.');
      await markLeadEmailNotSent(env, submissionId, resendResponse.status);
    }

    // ── Send reconnect alert email if applicable ─────────────
    if (isReconnect && reconnectMatch && env.RESEND_API_KEY) {
      const reconnectHtml = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Returning Customer Alert</title></head>
<body style="margin:0; padding:20px; font-family:Arial,sans-serif; background-color:#fff7e6;">
  <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; max-width:640px;">
    <tr>
      <td style="padding:16px 20px; background-color:#e8c204; font-family:Arial,sans-serif; font-size:18px; font-weight:bold; color:#1a2a4a;">
        ⚡ Returning Customer Alert
      </td>
    </tr>
    <tr>
      <td style="padding:16px 20px; font-family:Arial,sans-serif; font-size:14px; color:#333; background-color:#fff7e6;">
        <p>A new form submission matches an existing entry in your database. This may be a high-value reconnection.</p>
        <table width="100%" style="border-collapse:collapse; margin-top:12px;">
          <tr style="background:#ffffff;">
            <td style="padding:8px 12px; font-weight:bold; border:1px solid #ddd; width:50%;">New Submission</td>
            <td style="padding:8px 12px; font-weight:bold; border:1px solid #ddd;">Previous Match</td>
          </tr>
          <tr style="background:#f9f9f9;">
            <td style="padding:8px 12px; border:1px solid #ddd;">${firstName} ${lastName}</td>
            <td style="padding:8px 12px; border:1px solid #ddd;">${reconnectMatch.first_name} ${reconnectMatch.last_name}</td>
          </tr>
          <tr style="background:#ffffff;">
            <td style="padding:8px 12px; border:1px solid #ddd;">${company}</td>
            <td style="padding:8px 12px; border:1px solid #ddd;">${reconnectMatch.company}</td>
          </tr>
          <tr style="background:#f9f9f9;">
            <td style="padding:8px 12px; border:1px solid #ddd;">${email}</td>
            <td style="padding:8px 12px; border:1px solid #ddd;">${reconnectMatch.email}</td>
          </tr>
          <tr style="background:#ffffff;">
            <td style="padding:8px 12px; border:1px solid #ddd;">Submitted just now</td>
            <td style="padding:8px 12px; border:1px solid #ddd;">Previously: ${reconnectMatch.created_at?.substring(0, 10) || 'unknown'}</td>
          </tr>
        </table>
        <p style="margin-top:16px;">Review both entries in your <strong>Admin Dashboard</strong>.</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

      // Not awaited (it must not fail the main request), but handed to waitUntil so the Worker is not stopped before it is sent.
      const reconnectSend = fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from:    'Dolphin CRM <noreply@dolphincentrifuge.com>',
          to:      formNotifyRecipients(env),
          subject: `⚡ Returning Customer — ${firstName} ${lastName} | ${company}`,
          html:    reconnectHtml,
        }),
      }).catch(err => console.error('Reconnect email error:', err.message));
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(reconnectSend);
    }

    // ── Success ──────────────────────────────────────────────
    return new Response(
      JSON.stringify({
        success: true,
        openai_event_id: openaiEventId,
        submission_id: submissionId,
        message: 'Your inquiry has been received! Our team will respond within a few business days.',
      }),
      { status: 200, headers: CORS_HEADERS }
    );

  } catch (error) {
    console.error('Worker error:', error.message);
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message || 'An unexpected error occurred. Please call us at (248) 522-2573.',
      }),
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
