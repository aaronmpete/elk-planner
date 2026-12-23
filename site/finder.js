// Home page: one question at a time, then three picks. Everything else waits behind "More hunts".
(() => {
  const B = window.BGP, { el, me } = B, $ = (id) => document.getElementById(id);
  const HOMES = [...Object.entries(B.STATES), ['xx', 'Somewhere else']];
  const GOALS = () => B.GOALS.map(([k, t]) => [k, k === 'big' ? 'A big ' + (B.SP[me.sp] || B.SP.elk).male : t]);
  const Q = [['sp', 'What are you hunting?', [['elk', 'Elk'], ['deer', 'Deer'], ['ducks', 'Ducks & geese']]],
    ['home', 'Where do you live?', HOMES], ['w', 'What do you hunt with?', B.WEAPONS]];
  let step = me.ok ? 3 : 0, more = false, maxH = 0, st = '', n = {}, zipMsg = '';

  function ask() {
    const [key, title, opts] = Q[step];
    $('app').replaceChildren(...[el('h1', { tabindex: '-1', text: title }),
      el('div', { class: 'big' }, opts.map(([k, t]) => el('button', { type: 'button', text: t, on: () => {
        if (k === 'ducks') { location.href = '/waterfowl/' + (['wa', 'or', 'id', 'mt'].includes(me.home) ? '?st=' + me.home : ''); return; }
        B.saveMe({ [key]: k }); step++; if (step === 3) B.saveMe({ ok: 1 }); draw(true);
      } }))),
      step ? el('button', { type: 'button', class: 'back', text: 'Back', on: () => { step--; draw(true); } }) : null].filter(Boolean));
  }

  const pickSel = (label, opts, cur, fn) => { const s = el('select', { 'aria-label': label }, opts.map(([k, t]) => el('option', { value: k, text: t, selected: String(k) === String(cur) }))); s.addEventListener('change', () => { fn(s.value); n = {}; draw(); }); return s; };
  const simple = (h) => { const t = B.how(h, me.home), c = B.cost(h, me.home);
    return el('li', {}, el('a', { class: 'pick', href: B.url(h, me.w) }, B.badge(B.rating(h)), el('span', {}, el('b', { text: B.name(h) + (h.st === me.home ? '' : ', ' + B.STATES[h.st]) }),
      el('span', { text: B.oneIn(h.succ) + ' got ' + (h.sp === 'elk' ? 'an elk' : 'a deer') }), el('span', { text: (t.draw ? 'You have to draw this tag' : 'No draw') + (c ? ', ' + B.usd(c) : '') })))); };
  const group = (key, title, hs) => { if (!hs.length) return null; const k = n[key] || 5;
    return el('section', { class: 'grp' }, el('h2', { text: title }), el('ol', { class: 'picks' }, hs.slice(0, k).map(simple)),
      hs.length > k ? el('button', { type: 'button', class: 'back', text: 'Show more', on: () => { n[key] = k + 5; draw(); } }) : null); };

  function results() {
    if (!B.SP[me.sp]) B.saveMe({ sp: 'elk' });
    const all = B.list({ ...me, st, maxH }), can = all.filter((h) => !B.mustDraw(h, me.home)), mine = can.filter((h) => h.st === me.home), away = can.filter((h) => h.st !== me.home), draws = all.filter((h) => B.mustDraw(h, me.home));
    const top = (mine.length ? mine : can.length ? can : draws).slice(0, 3);
    const line = [B.SP[me.sp].one, { r: 'rifle', a: 'bow', m: 'muzzleloader' }[me.w], me.home === 'xx' ? 'out of state' : B.STATES[me.home] + ' resident'].join(', ');
    const out = [el('h1', { tabindex: '-1', text: 'Your best 3' }),
      el('p', { class: 'sub' }, line[0].toUpperCase() + line.slice(1) + '. ', el('button', { type: 'button', class: 'lnk', text: 'Change', on: () => { B.saveMe({ ok: 0 }); step = 0; more = false; draw(true); } })),
      top.length ? el('ol', { class: 'picks' }, top.map(simple)) : el('p', { text: 'Nothing fits those choices. Tap Change to try again.' })];
    if (!more) out.push(el('button', { type: 'button', class: 'moreb', text: 'More hunts', on: () => { more = true; draw(); } }));
    else {
      const zip = el('input', { inputmode: 'numeric', maxlength: 5, value: B.drive().zip || '', placeholder: 'ZIP', 'aria-label': 'Your ZIP, for drive times' });
      zip.addEventListener('change', async () => { const z = zip.value.trim(), d = /^\d{5}$/.test(z) ? await fetch('/data/zip/' + z[0] + '.json').then((r) => r.ok ? r.json() : null).catch(() => null) : null;
        zipMsg = z && !(d && d[z]) ? 'ZIP not found.' : ''; if (!zipMsg) B.put('bgp-drive', { ...B.drive(), zip: z, ll: z ? d[z] : null, hrs: 0 }); if (!z) maxH = 0; draw(); });
      out.push(el('div', { class: 'filt' }, pickSel('What matters most', GOALS(), me.goal, (v) => B.saveMe({ goal: v })), pickSel('State', [['', 'Any state'], ...Object.entries(B.STATES)], st, (v) => { st = v; }), zip,
        B.drive().ll ? pickSel('Longest drive', [[0, 'Any drive'], [2, 'Within 2 hours'], [4, 'Within 4 hours'], [8, 'Within 8 hours']], maxH, (v) => { maxH = +v; }) : null, zipMsg ? el('span', { role: 'alert', text: zipMsg }) : null),
      group('mine', 'In ' + B.STATES[me.home], mine), group('away', 'Out of state, no draw', away), group('draws', 'You have to draw these', draws),
      el('p', { class: 'fine', text: 'Rated 1 to 10 against every general-season hunt in the five states, on the last five seasons of state harvest reports. Montana and Wyoming don’t report by weapon, so they only show in rifle lists, or when it’s your home state or the state you picked. Check current rules before you buy.' }));
    }
    $('app').replaceChildren(...out.filter(Boolean));
  }

  function draw(move) { step < 3 || !me.home ? (step = Math.min(step, 2), ask()) : results(); if (move) { window.scrollTo(0, 0); const h = $('app').querySelector('h1'); if (h) h.focus({ preventScroll: true }); } }
  B.load().then(() => draw()).catch(() => $('app').replaceChildren(el('p', { text: 'That didn’t load. Reload the page to try again.' })));
})();
