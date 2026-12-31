// The page: text in, address out. It asks the server (POST /make) and shows the answer. Nothing is stored in the browser.
// There are no words in here: they are in the html, at the end of it.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), lang = document.documentElement.lang;
  const form = $('form'), text = $('text'), paste = $('paste'), clear = $('clear'), msg = $('msg');
  const made = $('made'), address = $('address'), copy = $('copy'), state = $('state');
  const words = new Map([...$('words').content.querySelectorAll('[data-word]')].map((x) => [x.dataset.word, x.textContent]));
  const word = (name, value) => words.get(name).replace('{}', () => value);
  const DAY = { month: 'long', day: 'numeric' }, TIME = { hour: 'numeric', minute: '2-digit', hourCycle: 'h23' };
  const clock = (ms, more) => new Intl.DateTimeFormat(lang, { ...more, ...TIME }).format(ms);      // the time where the reader is
  let turn = 0, under = null, asked = '';                     // which conversion counts; what stops it, while it is under way; its text
  let long = 0, until = 0, back = 0;                          // the length of the text before; when the address runs out; a timer

  function say(what, level = '') { if (msg.textContent !== what) msg.textContent = what; msg.dataset.level = level; }     // it is read out: not twice

  // "paste" while the field is empty, "clear" when something is in it
  const canPaste = !!(navigator.clipboard && navigator.clipboard.readText);
  function tools() { paste.hidden = text.value !== '' || !canPaste; clear.hidden = text.value === ''; }

  // what the field says now has not been asked for: nothing of the one before is left, neither its result nor an answer that is still on its way
  function fresh() {
    turn++;
    if (under) under.abort();
    under = null;
    made.hidden = skip.hidden = true;
    say('');
    tools();
  }

  // ---- Cloudflare's check (Turnstile), when the server has a key for it. It gives a token, good once and for five minutes, which goes to the
  // server with the text. It is loaded when somebody does something here, and shows itself only when it wants a click. Whoever cannot do it
  // goes on without: the server keeps some conversions for him
  const box = $('check'), skip = $('skip');
  const check = { token: '', old: false, failed: false, clicking: false, without: false };        // old: the token has been used, or has expired
  let key = null, widget = null, begun = false, wake = () => {}, told;
  const known = new Promise((ok) => { told = ok; });          // whether there is a key: /status.json says so
  const news = (what) => { Object.assign(check, what); box.className = check.clicking && !check.without ? 'on' : ''; wake(); };

  function guard() {
    if (!key) return;
    if (widget !== null && check.old) { news({ token: '', old: false, failed: false }); window.turnstile.reset(widget); }
    if (begun) return;
    begun = true;
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';         // Cloudflare wants it to be loaded from there
    s.onerror = () => news({ failed: true });
    s.onload = () => {
      widget = window.turnstile.render(box, {
        sitekey: key, language: lang, appearance: 'interaction-only', size: form.clientWidth < 300 ? 'compact' : 'flexible',
        'response-field': false, 'refresh-expired': 'manual',
        callback: (t) => news({ token: t, failed: false }),
        'expired-callback': () => news({ token: '', old: true }),
        'error-callback': () => { news({ token: '', failed: true }); return true; },         // it tries again by itself
        'unsupported-callback': () => news({ failed: true }),
        'before-interactive-callback': () => { news({ clicking: true }); box.scrollIntoView({ block: 'nearest' }); },
        'after-interactive-callback': () => news({ clicking: false }),
      });
    };
    document.head.append(s);
  }
  for (const what of ['pointerdown', 'keydown', 'paste']) addEventListener(what, guard, true);
  addEventListener('pointermove', guard, { capture: true, once: true });

  skip.addEventListener('click', () => news({ without: true }));

  /** A token, or '': there is no check, it cannot be done here, or it takes too long. A click may take as long as it likes, and after a while
   *  there is a button for going on without it: in some browsers the check leads nowhere */
  async function pass(mine) {
    await Promise.race([known, new Promise((ok) => setTimeout(ok, 3000))]);
    guard();
    if (check.without) news({ without: false });
    for (let end = Date.now() + 9000, seen = 0; key && mine === turn && !check.token && !check.failed && !check.without && Date.now() < end;) {
      if (check.clicking) { end = Date.now() + 9000; seen = seen || Date.now(); skip.hidden = Date.now() - seen < 9000; }      // the token comes a moment after the click
      say(word(check.clicking ? 'click' : 'asking'), 'busy');
      await new Promise((ok) => { wake = ok; setTimeout(ok, 500); });
    }
    if (mine !== turn) return '';
    skip.hidden = true;
    say(word('asking'), 'busy');                              // also when it goes on without a token: there is nothing to click any more
    const { token } = check;
    if (token) news({ token: '', old: true });                // the next one when something is done here again
    return token;
  }

  // ---- convert
  async function make() {
    const what = text.value.trim().slice(0, 2000);
    if (under && what === asked) return;                      // on its way already (pasted, then Enter)
    fresh();
    const mine = turn;
    asked = what;
    if (!what) { say(word('nothing'), 'bad'); return; }
    say(word('asking'), 'busy');
    under = new AbortController();
    const { signal } = under;
    let r, why = 'offline';
    for (let tries = 0; tries < 2; tries++) {
      const good = await pass(mine);
      if (mine !== turn) return;
      r = null;
      try {
        const body = JSON.stringify({ text: what, token: good || undefined });
        const a = await fetch('/make', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, cache: 'no-store', signal });
        if (a.status === 429) why = 'busy';
        else if (a.status === 400 || a.status === 413) why = 'nothing';
        else if (a.ok) r = await a.json();
      } catch (e) { /* offline */ }
      if (mine !== turn) return;
      if (!r || !r.check || !good) break;                     // the token was too old, perhaps: once more with a new one
    }
    under = null;
    if (r && !r.ok) why = r.check ? 'check' : words.has(r.why) ? r.why : 'none';
    if (!r || !r.ok) { say(word(why, r && r.code), 'bad'); return; }
    say(word('done'), 'good');
    $('title').textContent = r.title;
    const s = r.seconds, h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, two = (n) => String(n).padStart(2, '0');
    $('about').textContent = [(h ? h + ':' + two(m) : m) + ':' + two(s % 60), r.height + 'p', r.sound ? '' : word('silent')].filter(Boolean).join(' / ');
    const url = new URL(r.path, location.origin);             // under the name for the players, or here
    address.value = url.href;
    $('domain').textContent = ` ${url.hostname} `;            // Japanese words have no spaces around them, this has
    until = r.until;
    $('until').textContent = word('until', clock(until, DAY));
    copied(false);
    made.hidden = false;
    const at = document.activeElement;
    if (!at || at === document.body || form.contains(at)) copy.focus({ preventScroll: true });     // Enter copies
    made.scrollIntoView({ block: 'nearest' });
  }

  // ---- what was pasted takes the place of all that was there, and is converted at once. Only a word that is put into what is just being typed
  // goes where the cursor is. Outside of the field it has to look like a video: what was pasted there by mistake is nobody's business
  const like = (s) => /:\/\/|nico|(?:^|[^0-9a-z])[a-z]{2}\d/i.test(s.normalize('NFKC'));
  function put(s) { text.value = s; long = s.length; make(); }
  const take = (e, from) => {
    const s = (from ? from.getData('text/plain') : '').trim().slice(0, 2000);
    if (!s || (!like(s) && (e.target !== text || text.value.trim() !== asked))) return;
    e.preventDefault();
    put(s);
  };
  document.addEventListener('paste', (e) => take(e, e.clipboardData));
  text.addEventListener('drop', (e) => take(e, e.dataTransfer));
  // a keyboard on a phone may put it in without saying "paste"
  text.addEventListener('input', (e) => {
    const much = text.value.length - long > 7 || (!e.isComposing && (e.data || '').length > 7);
    long = text.value.length;
    if (much || /^insertFrom(Paste|Drop)/.test(e.inputType || '')) make(); else fresh();
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); make(); });
  paste.addEventListener('click', async () => {
    let s = '';
    try { s = (await navigator.clipboard.readText()).trim().slice(0, 2000); } catch (e) { /* not allowed: the reader pastes by hand */ }
    if (s) put(s); else text.focus();
  });
  clear.addEventListener('click', () => { text.value = asked = ''; long = 0; fresh(); text.focus(); });

  // ---- copy
  const label = copy.textContent;
  function copied(yes) { clearTimeout(back); copy.textContent = yes ? word('copied') : label; }
  address.addEventListener('focus', () => address.select());
  copy.addEventListener('click', async () => {
    if (Date.now() > until) { await make(); if (made.hidden) return; }     // the page has been open for more than a day
    try {
      await navigator.clipboard.writeText(address.value);
      copied(true);
      say(word('copied'), 'good');
      back = setTimeout(copied, 2500, false);
    } catch (e) {                                             // the browser does not let us
      address.focus();
      address.select();
      say(word('select'));
    }
  });

  // ---- how the server and the site are
  async function look() {
    let d = null;
    try {
      const a = await fetch('/status.json', { cache: 'no-store', signal: AbortSignal.timeout(9000) });
      if (a.ok) d = await a.json();
    } catch (e) { /* down */ }
    let name = 'down', at = 0;
    if (d) {
      key = d.check;
      $('guard').hidden = !key;
      $('relay').hidden = d.relay;
      const { ok, why, since } = d.site;
      if (ok) [name, at] = ['ok', clock(d.site.at * 1000)];
      else if (ok === null) name = 'new';
      else if (why === 'busy') name = 'busy';
      else [name, at] = ['bad', clock(since * 1000, DAY)];
    }
    told();
    state.dataset.state = name;
    state.textContent = word('state-' + name, at);
  }
  let last = 0;
  const again = () => { if (document.visibilityState === 'visible' && Date.now() - last > 55e3) { last = Date.now(); look(); } };
  again();
  setInterval(again, 60e3);
  document.addEventListener('visibilitychange', again);

  // ---- https://…/#sm9 opens the page and converts this one at once; the names of its parts are no videos
  function hash() {
    let h = location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch (e) { /* as it is */ }
    if (!h || $(h)) return false;
    put(h);
    return true;
  }
  addEventListener('hashchange', hash);

  $('host').textContent = location.hostname;
  tools();
  if (!hash() && matchMedia('(hover: hover)').matches) text.focus({ preventScroll: true });     // not on a phone: its keyboard would cover the page
})();
