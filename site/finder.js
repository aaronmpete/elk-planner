// Home page: four taps to a ranked list of places to hunt, then unit search, states and the next deadlines.
(() => {
  const B = window.BGP, { el, me } = B;
  const $ = (id) => document.getElementById(id);
  const F = { st: '', maxH: 0, n: {} };
  const HOMES = [...Object.entries(B.STATES), ['xx', 'Somewhere else']];
  let zipMsg = '';

  const q = (n, label, body) => el('div', { class: 'q' }, el('p', { class: 'q-l' }, el('span', { text: n }), label), body);
  const set = (o) => { B.saveMe(o); F.n = {}; draw(); };

  async function setZip(z) {
    const cur = B.drive();
    if (!z) { B.put('bgp-drive', { ...cur, zip: '', ll: null, hrs: 0 }); F.maxH = 0; zipMsg = ''; return draw(); }
    if (!/^\d{5}$/.test(z)) { zipMsg = 'Five digits, please.'; return draw(); }
    const d = await fetch('/data/zip/' + z[0] + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
    if (!d || !d[z]) { zipMsg = 'We couldn’t find that ZIP.'; return draw(); }
    B.put('bgp-drive', { ...cur, zip: z, ll: d[z] }); zipMsg = ''; draw();
  }

  function form() {
    const duck = me.sp === 'ducks', zip = el('input', { id: 'zip', inputmode: 'numeric', maxlength: 5, value: B.drive().zip || '', placeholder: 'ZIP', autocomplete: 'postal-code' });
    zip.addEventListener('change', () => setZip(zip.value.trim()));
    $('ask').replaceChildren(...[
      q(1, 'What are you after?', B.chips('Species', [['elk', 'Elk'], ['deer', 'Deer'], ['ducks', 'Ducks & geese']], me.sp, (sp) => set({ sp }), 'big')),
      duck ? null : q(2, 'Where do you live?', el('div', {}, B.chips('Home state', HOMES, me.home, (home) => set({ home })),
        el('label', { class: 'zip' }, 'Add your ZIP to see drive times ', zip, zipMsg ? el('span', { class: 'err', role: 'alert', text: zipMsg }) : null))),
      duck ? null : q(3, 'How do you hunt?', B.chips('Weapon', B.WEAPONS, me.w, (w) => set({ w }))),
      duck ? null : q(4, 'What matters most?', B.chips('Goal', B.GOALS.map(([k, t]) => [k, k === 'big' ? 'A big ' + B.SP[me.sp].male : t]), me.goal, (goal) => set({ goal })))].filter(Boolean));
  }

  function group(key, title, sub, hs, first) {
    if (!hs.length) return null;
    const n = F.n[key] || first;
    return el('section', { class: 'grp' }, el('h2', { text: title }), el('p', { class: 'grp-s', text: sub }),
      el('ol', { class: 'pks' }, hs.slice(0, n).map((h, i) => B.card(h, i + 1, { home: me.home, w: me.w, goal: me.goal, state: key !== 'mine' }))),
      hs.length > n ? el('button', { type: 'button', class: 'more', text: 'Show more', on: () => { F.n[key] = n + 5; results(); } }) : null);
  }

  function results() {
    const box = $('out');
    if (me.sp === 'ducks') {
      box.replaceChildren(el('div', { class: 'duck' }, el('h2', { text: 'Ducks and geese move with the weather' }),
        el('p', { text: 'So there’s no fixed list. The waterfowl forecast rates 32 spots in Washington, Oregon, Idaho and Montana from 1 to 10 for each morning, from cold fronts, open water and wind.' }),
        el('a', { class: 'cta', href: '/waterfowl/' + (['wa', 'or', 'id', 'mt'].includes(me.home) ? '?st=' + me.home : ''), text: 'See this week’s best mornings' })));
      return;
    }
    if (!me.home) { box.replaceChildren(el('p', { class: 'nudge', text: 'Tap where you live and your list shows up here. It decides which tags you can buy and which ones you have to draw.' })); return; }
    const all = B.list({ ...me, st: F.st, maxH: F.maxH }), S = B.STATES;
    const mine = all.filter((h) => h.st === me.home), buy = all.filter((h) => h.st !== me.home && !B.mustDraw(h, me.home)), draws = all.filter((h) => B.mustDraw(h, me.home));
    const stSel = el('select', { 'aria-label': 'Hunt in' }, [['', 'Any state'], ...Object.entries(S)].map(([k, t]) => el('option', { value: k, text: t, selected: k === F.st })));
    stSel.addEventListener('change', () => { F.st = stSel.value; F.n = {}; results(); });
    const hSel = el('select', { 'aria-label': 'Longest drive' }, [[0, 'Any drive'], [2, 'Within 2 hours'], [4, 'Within 4 hours'], [8, 'Within 8 hours'], [12, 'Within 12 hours']].map(([k, t]) => el('option', { value: k, text: t, selected: k === F.maxH })));
    hSel.addEventListener('change', () => { F.maxH = +hSel.value; F.n = {}; results(); });
    const notes = [];
    if (me.goal === 'big' && (!F.st || F.st === 'wy')) notes.push('Wyoming doesn’t count antler points, so it can’t be rated for big ' + B.SP[me.sp].male + 's.');
    if (me.w !== 'r' && !F.st) notes.push('Montana and Wyoming don’t report success by weapon, so they’re left out of ' + (me.w === 'a' ? 'bow' : 'muzzleloader') + ' lists' + (['mt', 'wy'].includes(me.home) ? ' for other states' : '') + '. Pick the state above to see its hunts.');
    box.replaceChildren(...[
      el('div', { class: 'filt' }, el('span', { text: 'Hunt in' }), stSel, B.drive().ll ? hSel : null),
      group('mine', 'Your best bets in ' + S[me.home], 'You’re a resident, so these are the cheapest and easiest tags to get.', mine, 5),
      group('buy', me.home in S ? 'Out of state, no draw' : 'No draw: buy a tag and go', 'Anyone can buy these tags. You’d pay the nonresident price.', buy, mine.length ? 3 : 5),
      group('draws', 'Worth applying for', 'Nonresidents have to win these tags in a draw. Long shots (under 1 in 4) are listed last. If you don’t draw, you can still hunt the ones above.', draws, mine.length || buy.length ? 3 : 5),
      all.length ? null : el('p', { class: 'nudge', text: 'Nothing fits. Try a longer drive or another state.' }),
      ...notes.map((t) => el('p', { class: 'fine', text: t })),
      el('details', { class: 'fine' }, el('summary', { text: 'How the 1–10 rating works' }), el('p', { text: 'Every general-season unit in the five states is compared on hunter success, big ' + B.SP[me.sp].male + 's, crowding and public land over the last five seasons, weighted by what you said matters most. A 10 is in the top tenth, a 1 in the bottom tenth. Units with under 50 hunters a year aren’t rated, because a couple of lucky hunters can fake a great number. Mostly private units can’t rate above 5. Wilderness you’d have to walk or ride into is marked, not marked down. Montana districts that need a special bull or buck permit are left out. It’s built on harvest reports, not a promise: check current rules before you buy.' }))].filter(Boolean));
  }

  function search() {
    const inp = $('uq'), out = $('ures'), U = B.data.f.units;
    const run = () => {
      const t = inp.value.trim().toLowerCase().replace(/^(gmu|unit|hd|area|district)\s*/, '');
      if (!t) { out.replaceChildren(); return; }
      const hits = [];
      for (const [k, us] of Object.entries(U)) { const [st, sp] = k.split('-'); for (const [u, n] of us) { const a = u.toLowerCase(), b = n.toLowerCase(), r = a === t ? 0 : b.startsWith(t) ? 1 : a.startsWith(t) ? 2 : t.length > 2 && b.includes(t) ? 3 : 9; if (r < 9) hits.push([r + (st === me.home ? 0 : .5), st, sp, u, n]); } }
      hits.sort((a, b) => a[0] - b[0]);
      out.replaceChildren(...(hits.length ? hits.slice(0, 10).map(([, st, sp, u, n]) => el('li', {}, el('a', { href: B.unitUrl(st, sp, u) }, el('b', { text: B.data.f.states[st].unit + ' ' + u + (n ? ' ' + n : '') }), el('span', { text: B.STATES[st] + ' ' + sp })))) : [el('li', { class: 'none', text: 'No unit by that name or number.' })]));
    };
    inp.addEventListener('input', run);
  }

  function dates() {
    const t = B.today(), up = B.data.dl.filter((x) => x.closes >= t && !(x.who === 'Nonresidents' && x.state === me.home) && (me.sp === 'ducks' || x.species.includes(me.sp))).sort((a, b) => a.closes < b.closes ? -1 : 1).slice(0, 3);
    $('dates').replaceChildren(...up.map((x) => { const d = Math.round((new Date(x.closes) - new Date(t)) / 864e5); return el('li', {}, el('b', { text: B.span(x.opens && x.opens.slice(0, 4) === x.closes.slice(0, 4) ? x.opens : null, x.closes) + (x.confirmed ? '' : ' (expected)') }), el('span', { text: x.what }), el('i', { text: d + ' days left' })); }));
  }

  const draw = () => { form(); results(); dates(); };
  B.load().then(() => { draw(); search(); }).catch(() => { $('out').replaceChildren(el('p', { class: 'nudge', text: 'The hunt list didn’t load. Reload the page to try again, or pick a state below.' })); });
})();
