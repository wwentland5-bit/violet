// ============================================================
// Violet: share a local AI between your computers (Settings → Brain)
// - "Share this computer's local AI": other computers on your Tailscale
//   account can use this computer's Ollama / LM Studio model.
// - When another computer shares one, Violet asks if you want to use it here.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('set-local-share')) return;
  const S = () => (typeof settings !== 'undefined' && settings) || {};

  async function refresh() {
    const s = S();
    $('set-local-share').checked = !!s.localShare;
    $('set-local-share').disabled = !!s.localRemote;   // can't re-share a borrowed model
    $('ls-remote').hidden = !s.localRemote;
    if (s.localRemote) $('ls-remote-text').textContent = `Using ${s.localRemote.name}'s local AI (${s.localModel || 'model'}).`;
    const box = $('ls-offers');
    box.innerHTML = '';
    let offers = [];
    try { offers = await window.violet.local.offers(); } catch { }
    for (const o of Array.isArray(offers) ? offers : []) {
      const row = document.createElement('div');
      row.className = 'ls-row';
      const t = document.createElement('span');
      t.textContent = `${o.name} is sharing ${o.model || 'its local AI'}`;
      const b = document.createElement('button');
      b.className = 'btn small'; b.textContent = 'Use it here';
      b.addEventListener('click', () => use(o));
      row.append(t, b);
      box.append(row);
    }
  }

  async function use(o) {
    const r = await window.violet.local.useRemote(o.host);
    if (!r.ok) return toast(r.error, 5000);
    toast(`Violet now thinks with ${r.model} on ${r.name}.`, 4000);
    refresh();
  }

  $('set-local-share').addEventListener('change', async (e) => {
    await saveSettings({ localShare: e.target.checked });
    if (e.target.checked && !S().localModel) toast('Pick a local model below first, or there is nothing to share.', 5000);
    else toast(e.target.checked ? 'Your other computers can now use this computer\'s local AI.' : 'Stopped sharing the local AI.', 4000);
  });
  $('ls-stop').addEventListener('click', async () => {
    await window.violet.local.stopRemote();
    toast('Back to this computer\'s own setup.');
    refresh();
  });

  // The question
  let offer = null;
  window.violet.local.onOffer((o) => {
    if (S().localRemote) return;
    offer = o;
    $('ls-o-title').textContent = `${o.name} is sharing its local AI`;
    $('ls-o-text').textContent = `Use ${o.model || 'its model'} from ${o.name} on this computer? It's private (only your computers) and free. You can switch back in Settings → Brain.`;
    $('ls-offer').hidden = false;
  });
  const close = () => { $('ls-offer').hidden = true; offer = null; };
  $('ls-o-use').addEventListener('click', () => { if (offer) use(offer); close(); });
  $('ls-o-later').addEventListener('click', close);
  $('ls-o-never').addEventListener('click', () => { if (offer) window.violet.local.offerNever(offer.host); close(); });

  try { window.violet.settings.onChanged(() => setTimeout(refresh, 50)); } catch { }
  document.querySelector('[data-tab="brain"]') && document.querySelector('[data-tab="brain"]').addEventListener('click', refresh);
  setTimeout(refresh, 1500);
})();
