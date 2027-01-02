// Year in review (Tools → Year in review, /year, or the Ctrl+K menu)
(function () {
  const V = window.violet;
  if (!V || !V.labs || !document.getElementById('yr-modal')) return;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
  let current = null;

  function big(n, label) { const d = el('div', 'yr-num'); d.append(el('b', '', typeof n === 'number' ? n.toLocaleString() : n), el('span', '', label)); return d; }

  function render(r) {
    current = r;
    $('yr-title').textContent = `Your ${r.year} with Violet`;
    const body = $('yr-body'); body.textContent = '';
    if (r.empty) { body.append(el('p', 'yr-empty', `Nothing from ${r.year} yet. Use Violet for a while and come back.`)); return; }

    const hl = el('ul', 'yr-highlights');
    for (const h of r.highlights) hl.append(el('li', '', h));
    body.append(hl);

    const nums = el('div', 'yr-nums');
    nums.append(big(r.chats.asked, 'things asked'), big(r.chats.activeDays, 'days together'), big(r.chats.streak, 'day streak'));
    if (r.chats.liveTasks) nums.append(big(r.chats.liveTasks, 'times at the wheel'));
    if (r.prints.total) nums.append(big(r.prints.done, 'prints finished'));
    if (r.games.hours) nums.append(big(r.games.hours, 'hours of games'));
    if (r.photos) nums.append(big(r.photos, 'photos backed up'));
    if (r.missions) nums.append(big(r.missions, 'missions run'));
    body.append(nums);

    // Month bars
    const max = Math.max(1, ...r.chats.months);
    const chart = el('div', 'yr-months');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `Questions per month. Busiest: ${r.chats.busiestMonth || 'none'}`);
    r.chats.months.forEach((n, i) => {
      const col = el('div', 'yr-col');
      const bar = el('div', 'yr-bar'); bar.style.height = `${Math.round((n / max) * 100)}%`; bar.title = `${n} in ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][i]}`;
      if (n === max && n > 0) bar.classList.add('top');
      col.append(bar, el('span', '', MONTHS[i]));
      chart.append(col);
    });
    const monthsCard = el('section', 'yr-card wide');
    monthsCard.append(el('h4', '', 'When you asked'), chart, el('p', 'hint', r.chats.asked ? `Busiest month: ${r.chats.busiestMonth}. Favorite day: ${r.chats.favoriteDay}. Favorite time: around ${r.chats.favoriteHour}.` : ''));
    body.append(monthsCard);

    const grid = el('div', 'yr-grid');
    if (r.chats.topWords.length) {
      const c = el('section', 'yr-card'); c.append(el('h4', '', 'What you talked about most'));
      const w = el('div', 'yr-words'); r.chats.topWords.forEach((x, i) => { const t = el('span', `yr-word w${i}`, x.word); t.title = `${x.count} times`; w.append(t); });
      c.append(w); grid.append(c);
    }
    if (r.games.top.length) {
      const c = el('section', 'yr-card'); c.append(el('h4', '', 'Most played'));
      const ol = el('ol', 'yr-list'); r.games.top.forEach(g => { const li = el('li'); li.append(el('span', '', g.game), el('b', '', `${g.hours}\u00a0h`)); ol.append(li); });
      c.append(ol); grid.append(c);
    }
    if (r.prints.total) {
      const c = el('section', 'yr-card'); c.append(el('h4', '', '3D printing'));
      const ul = el('ul', 'yr-list');
      const add = (a, b) => { const li = el('li'); li.append(el('span', '', a), el('b', '', b)); ul.append(li); };
      add('Finished', String(r.prints.done)); add('Failed', String(r.prints.failed)); add('Hours printing', String(r.prints.hours));
      if (r.prints.longest) add('Longest print', `${r.prints.longest.job} (${r.prints.longest.hours}\u00a0h)`);
      if (r.prints.topFilament) add('Favorite filament', r.prints.topFilament);
      c.append(ul); grid.append(c);
    }
    if (grid.children.length) body.append(grid);

    const story = el('section', 'yr-card wide yr-story');
    const p = el('p', 'yr-story-text', 'Want it written up? Violet can turn these numbers into a short recap. Only the totals above are sent, never your chats.');
    const btn = el('button', 'btn small', 'Write my recap');
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Writing…';
      const res = await V.labs.call('year', 'story', { year: r.year });
      btn.disabled = false; btn.textContent = 'Write it again';
      if (res.ok) { p.textContent = res.story; p.classList.add('done'); } else p.textContent = res.error || 'Could not write it right now.';
    });
    story.append(p, btn);
    body.append(story);
  }

  async function load(year) {
    $('yr-body').textContent = 'Counting…';
    const res = await V.labs.call('year', 'view', { year });
    if (!res.ok) { $('yr-body').textContent = res.error || 'Could not count your year.'; return; }
    render(res);
  }

  function open() {
    const now = new Date().getFullYear();
    const sel = $('yr-year');
    if (!sel.options.length) for (let y = now; y >= now - 4; y--) sel.append(new Option(String(y), String(y)));
    // Early in the year (or before anything happened this year) you want LAST year's recap
    const pick = new Date().getMonth() === 0 ? now - 1 : now;
    sel.value = String(pick);
    $('yr-modal').hidden = false;
    $('yr-close').focus();
    load(pick).then(() => { if (current && current.empty && pick === now) { sel.value = String(now - 1); load(now - 1); } });
  }
  function close() { $('yr-modal').hidden = true; }

  $('yr-open') && $('yr-open').addEventListener('click', open);
  $('yr-close').addEventListener('click', close);
  $('yr-year').addEventListener('change', (e) => load(Number(e.target.value)));
  $('yr-modal').addEventListener('click', (e) => { if (e.target.id === 'yr-modal') close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('yr-modal').hidden) { e.stopPropagation(); close(); } }, true);
  window.VioletYear = { open, close, render, load, get current() { return current; } };
})();
