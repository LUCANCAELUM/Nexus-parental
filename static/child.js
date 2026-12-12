/* The page a child opens on their own phone: pairing, what-I-can-see, and reporting. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&lt;', '>': '&gt;', '"': '&quot;', '&': '&amp;' }[c] || c));

function token() { try { return localStorage.getItem('nexus_device_token') || ''; } catch (e) { return ''; } }
function setToken(t) { try { localStorage.setItem('nexus_device_token', t); } catch (e) {} }

async function api(path, opts = {}) {
  const headers = { 'X-Nexus': '1' };
  if (opts.body) headers['Content-Type'] = 'application/json';
  if (opts.auth) headers['Authorization'] = 'Bearer ' + token();
  const res = await fetch(path, { method: opts.body ? 'POST' : 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error((data && data.error) || 'Request failed');
  return data;
}

function renderPair() {
  $('#root').innerHTML = `<div class="card panel"><div class="brand">NEXUS<small>my safety page</small></div>
  <h2>Enter your pairing code</h2>
  <p class="small mute">Ask your parent for an 8-character code from their Integrations page. It only lasts 15 minutes.</p>
  <label>Code<input id="code" style="text-transform:uppercase" maxlength="8"></label>
  <button class="primary" data-act="pair">Connect</button><p id="err" class="err"></p></div>`;
}

function renderHome(me) {
  $('#root').innerHTML = `<div class="app" style="grid-template-columns:1fr"><main>
  <div class="top"><h1>Hi ${esc(me.name)}</h1></div>
  ${panelHTML('What your parent can see', whatTheyCanSee(me))}
  ${panelHTML('Report something', `<p class="small mute">Got a message, call or screenshot that felt wrong, scary, or made you uncomfortable? Share it below. Your parent will see it, with what you type — nothing is shared automatically or in the background.</p>
  <label class="small">Which app is this from?</label>
  <select id="platform">${['WhatsApp','SMS','Calls','Instagram','Facebook','TikTok','Snapchat','Telegram','X','Discord','YouTube','Other apps'].map(p => `<option>${p}</option>`).join('')}</select>
  <label class="small">What happened? (optional if you attach a screenshot)</label>
  <textarea id="text" placeholder="Paste or type the message, or describe what happened"></textarea>
  <label class="small">Screenshot (optional, PNG or JPEG)</label>
  <input type="file" id="shot" accept="image/png,image/jpeg">
  <label class="row small"><input type="checkbox" id="flag" style="width:auto"> This made me uncomfortable because of its content, not just the message itself</label>
  ${me.ai_enabled ? '<label class="row small"><input type="checkbox" id="useai" style="width:auto" checked> Also let Nexus’s AI take a closer look</label>' : ''}
  <button class="primary" data-act="send">Send to my parent</button><p id="sendres" class="small" role="status"></p>`)}
  ${panelHTML('If you are in immediate danger', `<p>Call your local emergency number. In Kenya, Childline Kenya is free, 24 hours: <b>116</b>.</p>`)}
  </main></div>`;
}

function whatTheyCanSee(me) {
  const bits = me.os === 'android'
    ? [`How long you use WhatsApp, social apps and other apps each day (not what you say in them).`,
       `Who calls or texts you and when, if your parent has set Nexus as the default phone/SMS app (off by default).`,
       `Whether you are using apps during the quiet hours you both agreed on.`]
    : [`On iPhone, your parent can only set app time limits through Apple’s own Screen Time — Nexus cannot read your usage, messages or calls.`];
  return `<ul>${bits.map(b => `<li>${b}</li>`).join('')}
  <li>They can never read your WhatsApp, Instagram, Snapchat or other private chats — those are encrypted or simply not shared by those apps.</li>
  <li>Anything you report here is shared only when you press Send.</li></ul>`;
}
function panelHTML(title, body) { return `<section class="panel"><h2>${title}</h2>${body}</section>`; }

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  try {
    if (b.dataset.act === 'pair') {
      const r = await api('/api/pair', { body: { code: $('#code').value } });
      setToken(r.token); await boot(); return;
    }
    if (b.dataset.act === 'send') {
      const text = $('#text').value.trim(), file = $('#shot').files[0], res = $('#sendres');
      if (!text && !file) { res.textContent = 'Add some text or a screenshot first.'; return; }
      let image, image_type;
      if (file) {
        if (file.size > 3_000_000) { res.textContent = 'Screenshot is too large (max 3 MB).'; return; }
        image_type = file.type;
        image = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result.split(',')[1]); r.onerror = reject; r.readAsDataURL(file); });
      }
      res.textContent = 'Sending…';
      await api('/api/device/report', { auth: true, body: { platform: $('#platform').value, text, image, image_type,
        kind: $('#flag').checked ? 'age-inappropriate' : 'message', use_ai: $('#useai') ? $('#useai').checked : false } });
      $('#text').value = ''; $('#shot').value = '';
      res.textContent = 'Sent to your parent. Thank you for telling someone.';
      return;
    }
  } catch (err) {
    const where = document.getElementById('err') || document.getElementById('sendres');
    if (where) where.textContent = err.message;
  }
});

async function boot() {
  if (!token()) return renderPair();
  try { renderHome(await api('/api/device/me', { auth: true })); }
  catch (e) { setToken(''); renderPair(); }
}
boot();
