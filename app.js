/* Job tracker — vanilla JS, no build step, no dependencies.
   Talks to Supabase over its own HTTPS endpoints (Auth + PostgREST),
   so there is no CDN and nothing external to break. */
(function () {
  'use strict';

  var CFG = window.JOB_TRACKER_CONFIG || {};
  var SESSION_KEY = 'job-tracker.session.v1';

  var STATUSES = [
    { value: 'to_apply', label: 'Not applied' },
    { value: 'applied', label: 'Applied' },
    { value: 'replied', label: 'Replied' },
    { value: 'interview', label: 'Interview' },
    { value: 'rejected', label: 'Rejected' },
    { value: 'no_answer', label: 'No answer' }
  ];
  var STATUS_LABEL = STATUSES.reduce(function (m, s) { m[s.value] = s.label; return m; }, {});

  var authError = '';

  var state = {
    session: null,
    email: '',
    rows: [],
    q: '',
    status: 'all',
    sort: 'date_desc'
  };

  /* ---------- tiny helpers ---------- */
  function $(sel) { return document.querySelector(sel); }

  function el(tag, attrs, kids) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    (kids || []).forEach(function (kid) { if (kid) node.appendChild(kid); });
    return node;
  }

  function show(node, visible) { if (node) node.hidden = !visible; }

  var toastTimer = null;
  function toast(message, isError) {
    var t = $('#toast');
    t.textContent = message;
    t.className = 'toast' + (isError ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 9000 : 3500);
  }

  function configured() {
    return !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
  }

  function base() { return String(CFG.SUPABASE_URL || '').replace(/\/+$/, ''); }

  /* ---------- Supabase plumbing ---------- */
  function authHeaders() {
    return {
      'apikey': CFG.SUPABASE_ANON_KEY,
      'Authorization': 'Bearer ' + (state.session ? state.session.access_token : CFG.SUPABASE_ANON_KEY),
      'Content-Type': 'application/json'
    };
  }

  function request(path, opts) {
    opts = opts || {};
    var init = {
      method: opts.method || 'GET',
      headers: Object.assign(authHeaders(), opts.headers || {})
    };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);

    return fetch(base() + path, init).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
        if (!res.ok) {
          var msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
          if (data && data.hint) msg += ' — ' + data.hint;
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  /* ---------- session ---------- */
  function saveSession(s) {
    state.session = s;
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {}
  }

  function clearSession() {
    state.session = null;
    state.email = '';
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }

  function storedSession() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      return (s && s.access_token) ? s : null;
    } catch (e) { return null; }
  }

  function sessionFromHash() {
    if (!location.hash || location.hash.length < 2) return null;
    var p = new URLSearchParams(location.hash.slice(1));
    var token = p.get('access_token');
    if (!token) return null;
    var expiresIn = parseInt(p.get('expires_in') || '0', 10);
    return {
      access_token: token,
      refresh_token: p.get('refresh_token') || '',
      expires_at: expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : null,
      token_type: p.get('token_type') || 'bearer'
    };
  }

  function needsRefresh(s) {
    return !!(s && s.expires_at && (Date.now() / 1000) > (s.expires_at - 60));
  }

  function refreshSession() {
    if (!state.session || !state.session.refresh_token) return Promise.resolve(false);
    return request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: { refresh_token: state.session.refresh_token }
    }).then(function (data) {
      if (!data || !data.access_token) return false;
      saveSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token || state.session.refresh_token,
        expires_at: data.expires_in ? Math.floor(Date.now() / 1000) + data.expires_in : null,
        token_type: data.token_type || 'bearer'
      });
      return true;
    }).catch(function () { return false; });
  }

  function loadEmail() {
    return request('/auth/v1/user').then(function (user) {
      if (user && user.email) { state.email = user.email; }
      return user;
    }).catch(function () { return null; });
  }

  function sendMagicLink(email) {
    return request('/auth/v1/otp', {
      method: 'POST',
      body: {
        email: email,
        create_user: true,
        redirect_to: location.origin + location.pathname
      }
    });
  }

  function signInWithPassword(email, password) {
    return request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email: email, password: password }
    });
  }

  function signOut() {
    var done = function () {
      clearSession();
      render();
    };
    request('/auth/v1/logout', { method: 'POST' }).then(done).catch(done);
  }

  /* ---------- data ---------- */
  function loadRows() {
    return request('/rest/v1/applications?select=*&order=applied_on.desc.nullslast').then(function (rows) {
      state.rows = Array.isArray(rows) ? rows : [];
      render();
    });
  }

  function fmtWhen(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString(undefined, {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
      });
    } catch (e) { return ''; }
  }

  function shortHost(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; }
  }

  function setDecision(row, value) {
    var decidedAt = new Date().toISOString();
    patchRow(row.id, { decision: value, decided_at: decidedAt }).then(function () {
      row.decision = value;
      row.decided_at = decidedAt;
      renderTable();
      toast(value === 'apply' ? 'Sent: apply to this one' : 'Sent: do not apply');
    }).catch(function (err) {
      toast('Could not save that: ' + (err && err.message ? err.message : 'try again'), true);
    });
  }

  function renderThread(msgs, list) {
    if (!list) return;
    list.innerHTML = '';
    if (!msgs.length) {
      list.appendChild(el('li', { class: 'msg msg-empty', text: 'Nothing about this job yet.' }));
      return;
    }
    msgs.forEach(function (m) {
      var li = el('li', { class: 'msg ' + (m.author === 'agent' ? 'from-agent' : 'from-her') });
      li.appendChild(el('p', { class: 'msg-body', text: m.body }));
      li.appendChild(el('span', {
        class: 'msg-meta',
        text: (m.author === 'agent' ? 'Assistant' : 'You') + ' \u00b7 ' + fmtWhen(m.created_at)
      }));
      list.appendChild(li);
    });
  }

  function loadRowMessages(applicationId, list) {
    if (!applicationId) return Promise.resolve();
    return request('/rest/v1/messages?select=id,author,body,created_at&application_id=eq.' +
        encodeURIComponent(applicationId) + '&order=created_at.asc')
      .then(function (rows) { renderThread(Array.isArray(rows) ? rows : [], list); })
      .catch(function () {});
  }

  function submitRowMessage(e, row, list) {
    e.preventDefault();
    var input = e.target.querySelector('input');
    var body = (input.value || '').trim();
    if (!body) return;
    input.disabled = true;
    request('/rest/v1/messages', {
      method: 'POST',
      headers: { 'Prefer': 'return=minimal' },
      body: { body: body, author: 'user', application_id: row.id }
    }).then(function () {
      input.value = '';
      input.disabled = false;
      return loadRowMessages(row.id, list);
    }).catch(function (err) {
      input.disabled = false;
      toast('Could not send that: ' + (err && err.message ? err.message : 'try again'), true);
    });
  }

  function loadMessages() {
    return request('/rest/v1/messages?select=id,author,body,created_at&application_id=is.null&order=created_at.asc')
      .then(function (rows) { renderMessages(Array.isArray(rows) ? rows : []); })
      .catch(function () {});
  }

  function renderMessages(msgs) {
    var list = $('#msg-list');
    if (!list) return;
    list.innerHTML = '';
    if (!msgs.length) {
      list.appendChild(el('li', { class: 'msg msg-empty', text: 'No messages yet. Write one below.' }));
      return;
    }
    msgs.forEach(function (m) {
      var li = el('li', { class: 'msg ' + (m.author === 'agent' ? 'from-agent' : 'from-her') });
      li.appendChild(el('p', { class: 'msg-body', text: m.body }));
      li.appendChild(el('span', {
        class: 'msg-meta',
        text: (m.author === 'agent' ? 'Assistant' : 'You') + ' · ' + fmtWhen(m.created_at)
      }));
      list.appendChild(li);
    });
    list.scrollTop = list.scrollHeight;
  }

  function submitMessage(e) {
    e.preventDefault();
    var input = $('#msg-body');
    var body = input.value.trim();
    if (!body) return;
    input.disabled = true;
    request('/rest/v1/messages', {
      method: 'POST',
      headers: { 'Prefer': 'return=minimal' },
      body: { body: body, author: 'user' }
    }).then(function () {
      input.value = '';
      input.disabled = false;
      return loadMessages();
    }).catch(function (err) {
      input.disabled = false;
      toast('Could not send that: ' + (err && err.message ? err.message : 'try again'), true);
    });
  }

  function closeCv() {
    var modal = $('#cv-modal');
    var frame = $('#cv-frame');
    if (frame) frame.removeAttribute('src');
    if (modal) modal.hidden = true;
  }

  function viewCv(path, name) {
    var modal = $('#cv-modal');
    var frame = $('#cv-frame');
    if (!modal || !frame) { openCv(path, name); return; }
    $('#cv-modal-title').textContent = name || 'CV';
    frame.removeAttribute('src');
    modal.hidden = false;
    request('/storage/v1/object/sign/cvs/' + path, {
      method: 'POST',
      body: { expiresIn: 900 }
    }).then(function (data) {
      if (!data || !data.signedURL) throw new Error('no link came back');
      var url = CFG.SUPABASE_URL + '/storage/v1' + data.signedURL;
      $('#cv-modal-open').href = url;
      frame.src = url;
    }).catch(function (err) {
      closeCv();
      toast('Could not open the CV: ' + (err && err.message ? err.message : 'try again'), true);
    });
  }

  function openCv(path, name) {
    request('/storage/v1/object/sign/cvs/' + path, {
      method: 'POST',
      body: { expiresIn: 600 }
    }).then(function (data) {
      if (!data || !data.signedURL) throw new Error('no link came back');
      return fetch(CFG.SUPABASE_URL + '/storage/v1' + data.signedURL)
        .then(function (r) { if (!r.ok) throw new Error('the file did not come back'); return r.blob(); })
        .then(function (blob) {
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = name || path.split('/').pop() || 'cv.pdf';
          if (!/\.pdf$/i.test(a.download)) a.download += '.pdf';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
        });
    }).catch(function (err) {
      toast('Could not open the CV: ' + (err && err.message ? err.message : 'try again'), true);
    });
  }

  function createRow(payload) {
    return request('/rest/v1/applications', {
      method: 'POST',
      headers: { 'Prefer': 'return=representation' },
      body: payload
    });
  }

  function patchRow(id, patch) {
    return request('/rest/v1/applications?id=eq.' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Prefer': 'return=minimal' },
      body: patch
    });
  }

  function deleteRow(id) {
    return request('/rest/v1/applications?id=eq.' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: { 'Prefer': 'return=minimal' }
    });
  }

  /* ---------- rendering ---------- */
  function render() {
    var isConfigured = configured();
    show($('#setup'), !isConfigured);
    show($('#auth'), isConfigured && !state.session);
    show($('#app'), isConfigured && !!state.session);
    show($('#who'), isConfigured && !!state.session);
    show($('#talk'), isConfigured && !!state.session);
    if (state.session) $('#who-email').textContent = state.email || 'signed in';
    if (!isConfigured) return;

    if (!state.session) {
      $('#auth-note').textContent = authError;
      $('#auth-note').className = 'auth-note' + (authError ? ' err' : '');
      return;
    }

    var counts = {};
    STATUSES.forEach(function (s) { counts[s.value] = 0; });
    state.rows.forEach(function (r) { if (counts[r.status] !== undefined) counts[r.status] += 1; });
    var total = state.rows.length;
    var waiting = (counts.applied || 0) + (counts.no_answer || 0);
    var parts = [total + (total === 1 ? ' application' : ' applications')];
    if (waiting) parts.push(waiting + ' still waiting on a reply');
    if (counts.interview) parts.push(counts.interview + ' interview' + (counts.interview === 1 ? '' : 's'));
    if (counts.rejected) parts.push(counts.rejected + ' rejected');
    var pending = state.rows.filter(function (r) { return r.status === 'to_apply'; }).length;
    if (pending) parts.push(pending + ' not applied');
    $('#counts').textContent = parts.join(' · ');

    renderTable();
  }

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var rows = state.rows.filter(function (r) {
      if (state.status !== 'all' && r.status !== state.status) return false;
      if (!q) return true;
      return ['company', 'role', 'notes', 'cv_name', 'reference', 'location', 'job_url']
        .some(function (k) { return (r[k] || '').toLowerCase().indexOf(q) !== -1; });
    });

    var statusOrder = STATUSES.reduce(function (m, s, i) { m[s.value] = i; return m; }, {});
    rows.sort(function (a, b) {
      if (state.sort === 'date_asc' || state.sort === 'date_desc') {
        var da = a.applied_on || '', db = b.applied_on || '';
        if (da === db) return (a.company || '').localeCompare(b.company || '');
        return state.sort === 'date_desc' ? (da < db ? 1 : -1) : (da > db ? 1 : -1);
      }
      if (state.sort === 'status') {
        var sa = statusOrder[a.status] === undefined ? 99 : statusOrder[a.status];
        var sb = statusOrder[b.status] === undefined ? 99 : statusOrder[b.status];
        if (sa !== sb) return sa - sb;
        return (b.applied_on || '').localeCompare(a.applied_on || '');
      }
      return (a.company || '').localeCompare(b.company || '');
    });
    return rows;
  }

  function cellInput(row, field, opts) {
    opts = opts || {};
    var input = el('input', {
      type: opts.type || 'text',
      class: 'cell-input',
      value: row[field] === null || row[field] === undefined ? '' : row[field],
      placeholder: opts.placeholder || ''
    });
    if (opts.type === 'date') input.value = row[field] || '';
    input.addEventListener('change', function () { saveField(row, field, input); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    });
    return input;
  }

function cellSelect(row, field, options) {
  var sel = el('select', { class: 'cell-input cell-select' });
  sel.appendChild(el('option', { value: '', text: '\u2014' }));
  options.forEach(function (v) {
    var opt = el('option', { value: v, text: v });
    if (row[field] === v) opt.selected = true;
    sel.appendChild(opt);
  });
  if (!row[field]) sel.value = '';
  sel.addEventListener('change', function () { saveField(row, field, sel); });
  return sel;
}

function cellTextarea(row, field) {
  var ta = el('textarea', { class: 'cell-input cell-textarea', rows: 4, placeholder: 'Paste the job description' });
  ta.value = row[field] === null || row[field] === undefined ? '' : row[field];
  ta.addEventListener('change', function () { saveField(row, field, ta); });
  return ta;
}

  function saveField(row, field, input) {
    var value = input.value;
    if (field === 'applied_on' && !value) {
      input.value = row[field] || '';
      toast('A date is needed for the application.', true);
      return;
    }
    if ((field === 'company' || field === 'role') && !value.trim()) {
      input.value = row[field] || '';
      toast(field === 'company' ? 'Company cannot be empty.' : 'Role cannot be empty.', true);
      return;
    }
    if ((row[field] || '') === value) return;

    var patch = {};
 var textFields = ['notes', 'reference', 'location', 'job_url', 'cv_name', 'employment_type', 'work_arrangement', 'required_skills', 'experience_level', 'ats_tool', 'job_description'];
 if (field === 'ats_score') {
   patch[field] = value === '' ? null : Number(value);
 } else {
   patch[field] = value === '' ? (textFields.indexOf(field) !== -1 ? null : value) : value;
 }

    patchRow(row.id, patch).then(function () {
      row[field] = patch[field];
      input.classList.add('saved');
      setTimeout(function () { input.classList.remove('saved'); }, 900);
    }).catch(function (err) {
      input.classList.add('err');
      input.value = row[field] || '';
      toast('Not saved: ' + err.message, true);
    });
  }

  function statusSelect(row) {
    var sel = el('select', { class: 'status-select', 'data-status': row.status });
    STATUSES.forEach(function (s) {
      var opt = el('option', { value: s.value, text: s.label });
      if (s.value === row.status) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener('change', function () {
      var next = sel.value;
      patchRow(row.id, { status: next }).then(function () {
        row.status = next;
        sel.setAttribute('data-status', next);
        render();
        toast('Status set to ' + STATUS_LABEL[next] + '.');
      }).catch(function (err) {
        sel.value = row.status;
        toast('Not saved: ' + err.message, true);
      });
    });
    return sel;
  }

  function renderTable() {
    var tbody = $('#tbody');
    tbody.innerHTML = '';
    var rows = visibleRows();

    rows.forEach(function (row) {
      var tr = el('tr', { 'data-id': row.id });

      var companyTd = el('td', { class: 'company', 'data-label': 'Company' });
      companyTd.appendChild(el('div', { class: 'company-text', text: row.company || '' }));
      if (row.reference) {
        companyTd.appendChild(el('div', { class: 'sub sub-text', text: row.reference }));
      }
      tr.appendChild(companyTd);

      var roleTd = el('td', { class: 'role', 'data-label': 'Role' });
      roleTd.appendChild(el('div', { class: 'role-text', text: row.role || '' }));
      if (row.location) {
        roleTd.appendChild(el('div', { class: 'sub sub-text', text: row.location }));
      }
      tr.appendChild(roleTd);

      var linkTd = el('td', { 'data-label': 'Job link' });
      var linkWrap = el('div', { class: 'link-cell' });
      if (row.job_url && /^https?:\/\//i.test(row.job_url)) {
        linkWrap.appendChild(el('a', {
          class: 'open host', href: row.job_url, target: '_blank', rel: 'noopener noreferrer',
          title: row.job_url, 'aria-label': 'Open the job posting in a new tab',
          text: shortHost(row.job_url) + ' ↗'
        }));
      } else {
        linkWrap.appendChild(el('span', { class: 'muted small', text: 'no link' }));
      }
      linkTd.appendChild(linkWrap);
      tr.appendChild(linkTd);

      var dateTd = el('td', { class: 'date', 'data-label': 'Applied' });
      dateTd.appendChild(cellInput(row, 'applied_on', { type: 'date' }));
      tr.appendChild(dateTd);

      tr.appendChild(el('td', { 'data-label': 'Status' }, [statusSelect(row)]));

      var decisionTd = el('td', { class: 'decision', 'data-label': 'Decision' });
      decisionTd.appendChild(el('div', { class: 'decision-btns' }, [
        el('button', {
          type: 'button', class: 'btn-mini' + (row.decision === 'apply' ? ' on' : ''), text: 'Apply',
          title: 'Ask me to apply to this one',
          onclick: function () { setDecision(row, 'apply'); }
        }),
        el('button', {
          type: 'button', class: 'btn-mini' + (row.decision === 'skip' ? ' on' : ''), text: 'Don’t',
          title: 'Tell me not to apply to this one',
          onclick: function () { setDecision(row, 'skip'); }
        })
      ]));
      if (row.decision && row.decided_at) {
        decisionTd.appendChild(el('span', { class: 'sub decided', text: fmtWhen(row.decided_at) }));
      }
      tr.appendChild(decisionTd);


      var answers = Array.isArray(row.answers) ? row.answers : [];
      var detailTr = el('tr', { class: 'detail-row', hidden: 'hidden' });
      var dtd = el('td', { colspan: '7' });
      if (answers.length) {
        var dl = el('dl', { class: 'answers' });
        answers.forEach(function (a) {
          dl.appendChild(el('dt', { text: a.label || '' }));
          dl.appendChild(a.value
            ? el('dd', { text: a.value })
            : el('dd', { class: 'answer-empty', text: '\u2014' }));
        });
        dtd.appendChild(dl);
      }
        if (row.cv_path) {
          var cvName = row.cv_name || 'Amira Hussein - CV';
          dtd.appendChild(el('p', { class: 'cv-line' }, [
            el('a', {
              href: '#', class: 'cv-link', text: 'View the CV here',
              onclick: function (e) { e.preventDefault(); viewCv(row.cv_path, cvName); }
            }),
            el('a', {
              href: '#', class: 'cv-link cv-link-alt', text: 'Download it',
              onclick: function (e) { e.preventDefault(); openCv(row.cv_path, cvName); }
            })
          ]));
        }
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Job link' }),
        cellInput(row, 'job_url')
      ]));
      if (row.status === 'to_apply') {
        dtd.appendChild(el('p', {
          class: 'draft-note',
          text: 'Draft for your review. Nothing has been submitted. A dash marks a value only you can give. Send it in the message box below, then tap Apply or Don\u2019t.'
        }));
      }
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Company' }),
        cellInput(row, 'company')
      ]));
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Role' }),
        cellInput(row, 'role')
      ]));
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Job location' }),
        cellInput(row, 'location')
      ]));
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Reference' }),
        cellInput(row, 'reference')
      ]));
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'CV sent' }),
        cellInput(row, 'cv_name')
      ]));
      dtd.appendChild(el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Notes' }),
        cellInput(row, 'notes')
      ]));

    dtd.appendChild(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'thread-title', text: 'From the job description' }),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Employment type' }),
        cellSelect(row, 'employment_type', ['Full time', 'Part time', 'Contract', 'Full time, contractor', 'Internship'])
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Work arrangement' }),
        cellSelect(row, 'work_arrangement', ['Remote', 'Hybrid', 'On site'])
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Required skills' }),
        cellInput(row, 'required_skills', { placeholder: 'Comma separated' })
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Experience level' }),
        cellInput(row, 'experience_level')
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'ATS match score' }),
        cellInput(row, 'ats_score', { type: 'number' })
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'ATS grade' }),
        cellInput(row, 'ats_grade', { placeholder: 'A, B, C' })
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'ATS tool' }),
        cellInput(row, 'ats_tool')
      ]),
      el('div', { class: 'detail-field' }, [
        el('span', { class: 'detail-label', text: 'Job description' }),
        cellTextarea(row, 'job_description')
      ])
    ]));

      var rowList = el('ul', { class: 'msg-list msg-list-small' });
      var rowForm = el('form', { class: 'thread-form' }, [
        el('input', { type: 'text', placeholder: 'Ask about this job', autocomplete: 'off' }),
        el('button', { type: 'submit', class: 'btn-mini', text: 'Send' })
      ]);
      rowForm.addEventListener('submit', function (e) { submitRowMessage(e, row, rowList); });
      dtd.appendChild(el('div', { class: 'thread' }, [
        el('h4', { class: 'thread-title', text: 'Messages about this job' }),
        rowList,
        rowForm
      ]));
      detailTr.__thread = rowList;
      detailTr.appendChild(dtd);

      var actionsTd = el('td', { class: 'actions' });
      actionsTd.appendChild(el('button', {
        type: 'button', class: 'btn-icon', title: 'Delete this application',
        'aria-label': 'Delete application at ' + (row.company || 'this row'),
        text: '✕',
        onclick: function () { confirmDelete(row); }
      }));
      if (detailTr) {
        actionsTd.insertBefore(el('button', {
          type: 'button', class: 'btn-icon', text: '\u25B8',
          title: 'Show what was submitted',
          'aria-label': 'Show what was submitted for ' + (row.company || 'this application'),
          onclick: function (e) {
            var opening = detailTr.hidden;
            detailTr.hidden = !opening;
            e.currentTarget.textContent = opening ? '\u25BE' : '\u25B8';
            if (opening && detailTr.__thread) loadRowMessages(row.id, detailTr.__thread);
          }
        }), actionsTd.firstChild);
      }
      tr.appendChild(actionsTd);

      tbody.appendChild(tr);
      if (detailTr) tbody.appendChild(detailTr);
    });

    var empty = $('#empty');
    if (!rows.length) {
      empty.hidden = false;
      empty.textContent = state.rows.length
        ? 'Nothing matches that search or filter.'
        : 'No applications yet. Use “Add application” to record the first one.';
    } else {
      empty.hidden = true;
    }
  }

  function confirmDelete(row) {
    var name = row.company || 'this application';
    if (!window.confirm('Delete the application at ' + name + '? This cannot be undone.')) return;
    deleteRow(row.id).then(function () {
      state.rows = state.rows.filter(function (r) { return r.id !== row.id; });
      render();
      toast('Deleted.');
    }).catch(function (err) {
      toast('Not deleted: ' + err.message, true);
    });
  }

  /* ---------- add form ---------- */
  function openAddForm() {
    var form = $('#add-form');
    form.hidden = false;
    var statusSelectEl = form.querySelector('[name="status"]');
    if (!statusSelectEl.options.length) {
      STATUSES.forEach(function (s) {
        statusSelectEl.appendChild(el('option', { value: s.value, text: s.label }));
      });
    }
    var dateInput = form.querySelector('[name="applied_on"]');
    if (!dateInput.value) dateInput.value = new Date().toISOString().slice(0, 10);
    form.querySelector('[name="company"]').focus();
  }

  function closeAddForm() {
    var form = $('#add-form');
    form.reset();
    form.hidden = true;
    $('#add-note').textContent = '';
  }

  function submitAdd(e) {
    e.preventDefault();
    var form = e.target;
    var note = $('#add-note');
    note.textContent = '';
    var get = function (name) { return form.querySelector('[name="' + name + '"]').value.trim(); };
    var payload = {
      company: get('company'),
      role: get('role'),
      job_url: get('job_url') || null,
      location: get('location') || null,
      applied_on: get('applied_on') || null,
      cv_name: get('cv_name') || null,
      status: get('status') || 'applied',
      reference: get('reference') || null,
      notes: get('notes') || null
    };
    if (!payload.company || !payload.role) {
      note.textContent = 'Company and role are needed.';
      return;
    }
    var button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    createRow(payload).then(function () {
      closeAddForm();
      return loadRows();
    }).then(function () {
      toast('Application added.');
    }).catch(function (err) {
      note.textContent = 'Not saved: ' + err.message;
    }).then(function () {
      button.disabled = false;
    });
  }

  /* ---------- auth form ---------- */
  function submitAuth(e) {
    e.preventDefault();
    var note = $('#auth-note');
    var button = $('#send-link');
    var email = $('#email').value.trim();
    note.className = 'auth-note';
    authError = '';
    if (!email) { note.textContent = 'Type the email you applied with.'; note.classList.add('err'); return; }
    button.disabled = true;
    note.textContent = 'Sending…';
    sendMagicLink(email).then(function () {
      note.className = 'auth-note ok';
      note.textContent = 'Link sent to ' + email + '. Open it on this device and you will land back here signed in.';
    }).catch(function (err) {
      note.className = 'auth-note err';
      note.textContent = 'Could not send the link: ' + err.message;
    }).then(function () {
      button.disabled = false;
    });
  }

  function submitPassword(e) {
    e.preventDefault();
    var note = $('#auth-note');
    var email = $('#email').value.trim();
    var pw = $('#pw').value;
    if (!email || !pw) {
      note.className = 'auth-note err';
      note.textContent = 'Type your email and password.';
      return;
    }
    note.className = 'auth-note';
    note.textContent = 'Signing in\u2026';
    signInWithPassword(email, pw).then(function (data) {
      if (!data || !data.access_token) throw new Error('no session returned');
      saveSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token || '',
        expires_at: data.expires_in ? Math.floor(Date.now() / 1000) + data.expires_in : null,
        token_type: data.token_type || 'bearer'
      });
      $('#pw').value = '';
      return loadEmail().then(function () {
        render();
        loadMessages();
        return loadRows();
      });
    }).catch(function (err) {
      note.className = 'auth-note err';
      note.textContent = 'Could not sign in: ' + (err && err.message ? err.message : 'check the password');
    });
  }

  /* ---------- boot ---------- */
  function boot() {
    var form = $('#add-form');
    form.addEventListener('submit', submitAdd);
    $('#add-cancel').addEventListener('click', closeAddForm);
    $('#add-open').addEventListener('click', function () {
      var f = $('#add-form');
      if (f.hidden) openAddForm(); else closeAddForm();
    });
    $('#auth-form').addEventListener('submit', submitAuth);
    $('#pw-form').addEventListener('submit', submitPassword);
    $('#msg-form').addEventListener('submit', submitMessage);
    var cvClose = $('#cv-modal-close');
    if (cvClose) cvClose.addEventListener('click', closeCv);
    var cvModal = $('#cv-modal');
    if (cvModal) {
      cvModal.addEventListener('click', function (e) { if (e.target === cvModal) closeCv(); });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && cvModal && !cvModal.hidden) closeCv();
    });
    $('#sign-out').addEventListener('click', signOut);

    var q = $('#q');
    q.addEventListener('input', function () {
      state.q = q.value;
      renderTable();
    });

    var filter = $('#filter-status');
    STATUSES.forEach(function (s) { filter.appendChild(el('option', { value: s.value, text: s.label })); });
    filter.addEventListener('change', function () {
      state.status = filter.value;
      renderTable();
    });

    $('#sort').addEventListener('change', function (e) {
      state.sort = e.target.value;
      renderTable();
    });

    if (!configured()) { render(); return; }

    if (location.hash && location.hash.length > 1) {
      var hp = new URLSearchParams(location.hash.slice(1));
      if (hp.get('error')) {
        authError = hp.get('error_code') === 'otp_expired'
          ? 'That sign-in link has expired or was already used. Send a new one.'
          : 'Sign-in did not finish: ' + (hp.get('error_description') || hp.get('error')).replace(/\+/g, ' ');
      }
    }

    var fromHash = sessionFromHash();
    if (fromHash) {
      saveSession(fromHash);
      history.replaceState(null, '', location.pathname + location.search);
    } else {
      var stored = storedSession();
      if (stored) saveSession(stored);
    }

    var ready = Promise.resolve();
    if (state.session && needsRefresh(state.session)) {
      ready = refreshSession().then(function (ok) { if (!ok) clearSession(); });
    }

    ready.then(function () {
      if (!state.session) { render(); return; }
      return loadEmail().then(function (user) {
        if (!user) { clearSession(); render(); return; }
        render();
        loadMessages();
        return loadRows();
      });
    }).catch(function (err) {
      render();
      toast('Could not reach Supabase: ' + err.message, true);
    });

    setInterval(function () { if (state.session) loadMessages(); }, 20000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
