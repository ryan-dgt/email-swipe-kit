/**
 * Email Swipe Kit: Gmail bridge.
 *
 * Runs inside the swipe Gmail account (script.google.com, signed in as that account).
 * Every 5 minutes it asks the worker which recent emails it hasn't seen yet, then sends
 * each one (the raw email, untouched) to the worker, which screenshots it, breaks it down
 * with Claude and files it in Notion. It never deletes, moves or replies to anything; it only
 * adds a "Swipe" label so you can see what has been sent.
 *
 * Setup (once):
 *   1. Project Settings (cog) > Script properties > add
 *        WORKER_URL  = your worker URL (the PUBLIC_URL in wrangler.jsonc, e.g. https://email-swipe.<you>.workers.dev)
 *        INGEST_KEY  = the INGEST_KEY from your .env
 *   2. Select `setup` in the toolbar and press Run. Approve the Gmail permissions.
 *      That creates the 5-minute trigger and sends the last 2 days straight away.
 *   3. Optional: run `backfill` to send older mail (up to 365 days; re-run until it says 0 left).
 */

var LOOKBACK = '2d';            // how far back each 5-minute run looks (overlap is fine: the worker dedupes)
var MAX_PER_RUN = 25;           // emails sent per run (Apps Script runs are capped at 6 minutes)
var LABEL = 'Swipe';
var QUERY = 'in:anywhere -in:sent -in:drafts -in:trash -in:chats -from:me';

function setup() {
  cfg_(); // fails early if the script properties are missing
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  Logger.log('Trigger set: sync() every 5 minutes.');
  sync();
}

/** The 5-minute job. */
function sync() {
  run_(LOOKBACK, MAX_PER_RUN);
}

/** Send older mail too. Safe to run as often as you like. */
function backfill() {
  var left = run_('365d', 40);
  Logger.log(left > 0 ? left + ' older emails still to send: run backfill again (or let the trigger catch up).' : 'Backfill complete.');
}

/** Stop the 5-minute job. */
function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(t);
  });
  Logger.log('Stopped.');
}

function cfg_() {
  var p = PropertiesService.getScriptProperties();
  var url = (p.getProperty('WORKER_URL') || '').replace(/\/+$/, '');
  var key = p.getProperty('INGEST_KEY') || '';
  if (!url || !key) throw new Error('Set WORKER_URL and INGEST_KEY in Project Settings > Script properties first.');
  return { url: url, key: key };
}

function run_(window, max) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return 0; // the previous run is still going
  try {
    var c = cfg_();
    var me = Session.getActiveUser().getEmail();
    var threads = GmailApp.search(QUERY + ' newer_than:' + window, 0, 300);
    var msgs = [];
    threads.forEach(function (t) {
      t.getMessages().forEach(function (m) {
        if (m.isInTrash() || m.isDraft()) return;
        msgs.push(m);
      });
    });
    if (!msgs.length) return 0;

    var missing = {};
    for (var i = 0; i < msgs.length; i += 500) {
      var ids = msgs.slice(i, i + 500).map(function (m) { return m.getId(); });
      var res = call_(c, '/pending', { method: 'post', contentType: 'application/json', payload: JSON.stringify({ ids: ids }) });
      JSON.parse(res.getContentText()).missing.forEach(function (id) { missing[id] = true; });
    }
    var todo = msgs.filter(function (m) { return missing[m.getId()]; });
    todo.sort(function (a, b) { return a.getDate() - b.getDate(); }); // oldest first
    var label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);

    var sent = 0;
    var started = Date.now();
    for (var k = 0; k < todo.length && sent < max; k++) {
      if (Date.now() - started > 4.5 * 60 * 1000) break; // stay inside the 6-minute limit
      var m = todo[k];
      var raw = Utilities.newBlob(m.getRawContent()).getBytes();
      call_(c, '/ingest', {
        method: 'post',
        contentType: 'message/rfc822',
        payload: raw,
        headers: {
          'X-Gmail-Id': m.getId(),
          'X-Thread-Id': m.getThread().getId(),
          'X-Account': me,
          'X-Received-At': String(m.getDate().getTime()),
        },
      });
      m.getThread().addLabel(label);
      sent++;
    }
    Logger.log('Sent ' + sent + ' of ' + todo.length + ' new emails (' + msgs.length + ' checked).');
    return todo.length - sent;
  } finally {
    lock.releaseLock();
  }
}

function call_(c, path, opts) {
  opts.headers = opts.headers || {};
  opts.headers.Authorization = 'Bearer ' + c.key;
  opts.muteHttpExceptions = true;
  for (var attempt = 0; attempt < 3; attempt++) {
    var res = UrlFetchApp.fetch(c.url + path, opts);
    var code = res.getResponseCode();
    if (code >= 200 && code < 300) return res;
    if (code === 401) throw new Error('Worker said unauthorised: check INGEST_KEY.');
    if (code < 500 && code !== 429) throw new Error(path + ' failed ' + code + ': ' + res.getContentText().slice(0, 300));
    Utilities.sleep(2000 * (attempt + 1));
  }
  throw new Error(path + ' kept failing: ' + res.getResponseCode());
}
