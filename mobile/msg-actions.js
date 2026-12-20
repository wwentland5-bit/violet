// ============================================================
// Violet phone app — press and hold a message for actions
//   Violet's answers: Copy · Read aloud · Share · Try again
//   Your messages:    Copy · Edit · Send again
// ============================================================
(function () {
  const app = window.VioletApp;
  const list = document.getElementById('messages');
  if (!app || !list) return;
  let menu = null, timer = null, startXY = null;

  const textOf = (el) => (el.querySelector('.msg-text') || el).innerText.replace(/\s+\n/g, '\n').trim();
  /** The user's message just before this answer (for "Try again") */
  function questionBefore(el) {
    for (let p = el.previousElementSibling; p; p = p.previousElementSibling) if (p.classList.contains('msg') && p.classList.contains('user')) return textOf(p);
    return '';
  }
  function closeMenu() { if (menu) { menu.remove(); menu = null; } document.querySelectorAll('.msg.held').forEach((m) => m.classList.remove('held')); }

  function openMenu(el) {
    closeMenu();
    const mine = el.classList.contains('user');
    const text = textOf(el);
    if (!text || el.classList.contains('thinking')) return;
    el.classList.add('held');
    app.native({ haptic: 'light' });
    const items = [['Copy', () => copy(text)]];
    if (mine) {
      items.push(['Edit', () => { const i = document.getElementById('input'); i.value = text; i.dispatchEvent(new Event('input')); i.focus(); }]);
      items.push(['Send again', () => app.sendText(text)]);
    } else {
      items.push(['Read aloud', () => app.speak(text)]);
      if (navigator.share) items.push(['Share', () => navigator.share({ text }).catch(() => {})]);
      const q = questionBefore(el);
      if (q) items.push(['Try again', () => app.sendText(q)]);
    }
    menu = document.createElement('div');
    menu.className = 'msg-menu';
    menu.setAttribute('role', 'menu');
    for (const [label, fn] of items) {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = label;
      b.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); if (!app.isBusy() || label === 'Copy' || label === 'Read aloud' || label === 'Share' || label === 'Edit') fn(); });
      menu.append(b);
    }
    document.body.append(menu);
    const r = el.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, mine ? r.right - mw : r.left)) + 'px';
    menu.style.top = (r.top > mh + 70 ? r.top - mh - 6 : Math.min(window.innerHeight - mh - 8, r.bottom + 6)) + 'px';
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
    app.native({ haptic: 'success' });
  }

  // Press and hold (0.45 s) without moving
  list.addEventListener('touchstart', (e) => {
    const el = e.target.closest('.msg'); if (!el) return;
    startXY = [e.touches[0].clientX, e.touches[0].clientY];
    timer = setTimeout(() => { timer = null; openMenu(el); }, 450);
  }, { passive: true });
  list.addEventListener('touchmove', (e) => {
    if (!timer || !startXY) return;
    if (Math.hypot(e.touches[0].clientX - startXY[0], e.touches[0].clientY - startXY[1]) > 10) { clearTimeout(timer); timer = null; }
  }, { passive: true });
  list.addEventListener('touchend', () => { if (timer) { clearTimeout(timer); timer = null; } });
  // Mouse / trackpad: right-click
  list.addEventListener('contextmenu', (e) => { const el = e.target.closest('.msg'); if (!el) return; e.preventDefault(); openMenu(el); });
  document.addEventListener('click', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); });
  list.addEventListener('scroll', closeMenu, { passive: true });

  // "Jump to latest" when you've scrolled up in a long chat
  const jump = document.getElementById('jump-latest');
  if (jump) {
    const check = () => { jump.hidden = list.scrollHeight - list.scrollTop - list.clientHeight < 240; };
    list.addEventListener('scroll', check, { passive: true });
    new MutationObserver(check).observe(list, { childList: true });
    jump.addEventListener('click', () => list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' }));
  }
})();
