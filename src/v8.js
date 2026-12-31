// ============================================================
// Violet v8 — Brain settings: Claude or a local model (Ollama / LM Studio)
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const PRESETS = ['http://127.0.0.1:11434', 'http://127.0.0.1:1234/v1'];

  /** Show the active brain on the title bar (a small "Local" badge). */
  function updateBadge() {
    let badge = $('brain-badge');
    if (!badge) {
      const title = document.querySelector('.titlebar .brand, .titlebar .title, .brand');
      if (!title) return;
      badge = document.createElement('button');
      badge.id = 'brain-badge';
      badge.className = 'brain-badge';
      badge.type = 'button';
      badge.title = 'Violet is using a local model. Click to change.';
      badge.addEventListener('click', () => {
        if (typeof openSettings === 'function') openSettings();
        const tab = document.querySelector('.tab[data-tab="brain"]');
        if (tab) tab.click();
      });
      title.after(badge);
    }
    const local = settings && settings.brain === 'local', auto = settings && settings.brain === 'auto';
    badge.hidden = !local && !auto;
    badge.textContent = local ? `Local · ${settings.localModel || 'no model'}` : auto ? 'Auto brain' : '';
  }

  function showStatus(text, bad) {
    const el = $('local-status');
    el.textContent = text || '';
    el.classList.toggle('bad', !!bad);
  }

  function fill() {
    if (!settings) return;
    $('brain-claude').checked = settings.brain !== 'local' && settings.brain !== 'auto';
    $('brain-local').checked = settings.brain === 'local';
    $('brain-auto').checked = settings.brain === 'auto';
    $('auto-opts').hidden = settings.brain !== 'auto';
    $('set-auto-lean').value = settings.autoLean || 'claude';
    $('set-auto-bg').value = settings.autoBackground || 'local';
    const st = settings.routeStats;
    $('auto-stats').textContent = st && (st.local + st.claude) ? `This week: ${st.local} answers from the local model, ${st.claude} from Claude (${Math.round(100 * st.local / (st.local + st.claude))}% saved from your Pro plan).` : '';
    if (document.activeElement !== $('set-custom-instr')) $('set-custom-instr').value = settings.customInstructions || '';
    const url = settings.localUrl || PRESETS[0];
    const preset = PRESETS.includes(url) ? url : 'custom';
    $('set-local-preset').value = preset;
    $('local-url-row').hidden = preset !== 'custom';
    $('local-key-row').hidden = preset === PRESETS[0];
    $('set-local-url').value = url;
    $('set-local-model').value = settings.localModel || '';
    $('set-local-deep').value = settings.localDeepModel || '';
    $('set-local-context').value = String(settings.localContext || 16384);
    $('set-local-key').value = settings.localKey || '';
    $('set-local-fallback').checked = settings.localFallback !== false;
    $('set-local-tools').checked = settings.localTools !== false;
    $('set-search-provider').value = settings.searchProvider || 'duckduckgo';
    $('set-searx-url').value = settings.searxUrl || '';
    $('set-local-rounds').value = String(settings.localToolRounds || 12);
    $('set-brave-key').placeholder = settings.hasBraveKey ? 'Saved (type to replace)' : 'Paste your key (saved encrypted)';
    $('brave-key-row').hidden = $('set-search-provider').value !== 'brave';
    $('searx-url-row').hidden = $('set-search-provider').value !== 'searxng';
    updateBadge();
  }

  async function findModels(quiet) {
    if (!quiet) showStatus('Looking for models…');
    const r = await window.violet.local.models();
    const list = $('local-models');
    list.innerHTML = '';
    if (!r.ok) { if (!quiet) showStatus(r.error, true); return []; }
    for (const m of r.models) {
      const o = document.createElement('option');
      o.value = m.name;
      if (m.size) o.label = `${(m.size / 1e9).toFixed(1)} GB`;
      list.appendChild(o);
    }
    if (!quiet) {
      if (!r.models.length) showStatus('Connected, but no models are downloaded yet. Run: ollama pull gemma3:12b', true);
      else showStatus(`Found ${r.models.length} model${r.models.length === 1 ? '' : 's'}: ${r.models.map(m => m.name).join(', ')}. Click the Model box to pick one.`);
    }
    // Nothing picked yet: choose the first one for you
    if (r.models.length && !settings.localModel) {
      await saveSettings({ localModel: r.models[0].name });
      $('set-local-model').value = r.models[0].name;
      updateBadge();
    }
    return r.models;
  }

  window.setupV8 = function () {
    // Brain choice
    for (const id of ['brain-claude', 'brain-local', 'brain-auto']) {
      $(id).addEventListener('change', async (e) => {
        if (!e.target.checked) return;
        const brain = e.target.value;
        if ((brain === 'local' || brain === 'auto') && !settings.localModel) {
          const models = await findModels(false);
          if (!models.length) { $('brain-claude').checked = true; return; }
        }
        await saveSettings({ brain });
        $('auto-opts').hidden = brain !== 'auto';
        updateBadge();
        toast(brain === 'local' ? `Violet now thinks with ${settings.localModel} on this PC.` : brain === 'auto' ? `Auto: quick stuff on ${settings.localModel}, hard stuff on Claude.` : 'Violet now thinks with Claude.');
      });
    }

    $('set-auto-lean').addEventListener('change', (e) => saveSettings({ autoLean: e.target.value }));
    $('set-auto-bg').addEventListener('change', (e) => saveSettings({ autoBackground: e.target.value }));
    $('set-custom-instr').addEventListener('change', (e) => { saveSettings({ customInstructions: e.target.value.slice(0, 4000) }); toast('Saved. Every brain follows these from your next message.'); });
    // Mode pill under the chat box: Normal → Coding → Quick → Teach me
    const MODES = [['normal', 'Normal'], ['coding', 'Coding'], ['quick', 'Quick'], ['teach', 'Teach me']];
    const modeBtn = $('btn-mode');
    const showMode = () => { const m = MODES.find(x => x[0] === (settings.chatMode || 'normal')) || MODES[0]; $('btn-mode-label').textContent = m[1]; modeBtn.classList.toggle('on', m[0] !== 'normal'); };
    if (modeBtn) {
      showMode();
      modeBtn.addEventListener('click', async () => {
        const i = MODES.findIndex(x => x[0] === (settings.chatMode || 'normal'));
        const next = MODES[(i + 1) % MODES.length];
        settings.chatMode = next[0]; showMode();   // update the label right away
        await saveSettings({ chatMode: next[0] });
        toast({ normal: 'Normal mode.', coding: 'Coding mode: complete code, files and run steps.', quick: 'Quick mode: short, direct answers.', teach: 'Teach me mode: explains the why while building.' }[next[0]]);
      });
    }
    $('set-local-preset').addEventListener('change', async (e) => {
      const v = e.target.value;
      $('local-url-row').hidden = v !== 'custom';
      $('local-key-row').hidden = v === PRESETS[0];
      if (v !== 'custom') { await saveSettings({ localUrl: v }); $('set-local-url').value = v; findModels(true); }
      else $('set-local-url').focus();
    });

    const bind = (id, key, map = (x) => x) => {
      $(id).addEventListener('change', async (e) => { await saveSettings({ [key]: map(e.target.value.trim()) }); updateBadge(); });
    };
    bind('set-local-url', 'localUrl');
    bind('set-local-model', 'localModel');
    bind('set-local-deep', 'localDeepModel');
    bind('set-local-key', 'localKey');
    bind('set-local-context', 'localContext', Number);
    $('set-local-fallback').addEventListener('change', (e) => saveSettings({ localFallback: e.target.checked }));
    $('set-local-tools').addEventListener('change', (e) => saveSettings({ localTools: e.target.checked }));
    $('set-search-provider').addEventListener('change', (e) => { saveSettings({ searchProvider: e.target.value }); $('brave-key-row').hidden = e.target.value !== 'brave'; $('searx-url-row').hidden = e.target.value !== 'searxng'; });
    $('set-searx-url').addEventListener('change', (e) => saveSettings({ searxUrl: e.target.value.trim() }));
    $('set-local-rounds').addEventListener('change', (e) => saveSettings({ localToolRounds: Number(e.target.value) }));
    $('set-brave-key').addEventListener('change', async (e) => {
      // The key is encrypted on this computer (never kept in plain settings)
      await window.violet.labs.call('brain', 'brave-key', { key: e.target.value.trim() });
      e.target.value = ''; e.target.placeholder = 'Saved (type to replace)';
    });

    $('btn-local-find').addEventListener('click', () => findModels(false));
    $('btn-local-test').addEventListener('click', async () => {
      if (!settings.localModel) { showStatus('Pick a model first (Find models).', true); return; }
      showStatus(`Asking ${settings.localModel}… (the first answer can take a minute while it loads)`);
      const r = await window.violet.local.test();
      if (r.ok) showStatus(`Works! ${r.seconds}s: "${r.text}"`);
      else showStatus(r.error, true);
    });

    // ---- Make my prompt ----
    const pp = (id) => $(id);
    const ppStatus = (t, bad) => { pp('pp-status').textContent = t || ''; pp('pp-status').classList.toggle('bad', !!bad); };
    async function ppFill() {
      const info = await window.violet.personalPrompt.get();
      if (!pp('pp-likes').value) pp('pp-likes').value = info.likes || '';
      if (info.prompt) { pp('pp-prompt').value = info.prompt; pp('pp-result').hidden = false; }
      ppStatus(info.active ? 'Violet is using your prompt.' : (info.prompt ? 'Saved, but another style is picked right now. Click "Use it" to switch.' : ''));
    }
    async function ppMake() {
      const btns = [pp('pp-make'), pp('pp-redo')];
      btns.forEach(b => { b.disabled = true; });
      ppStatus('Writing your prompt…');
      const r = await window.violet.personalPrompt.make(pp('pp-likes').value);
      btns.forEach(b => { b.disabled = false; });
      if (!r.ok) { ppStatus(r.error, true); return; }
      pp('pp-prompt').value = r.prompt;
      pp('pp-result').hidden = false;
      ppStatus('Check it over, edit anything, then click "Use it".');
    }
    pp('pp-make').addEventListener('click', ppMake);
    pp('pp-redo').addEventListener('click', ppMake);
    pp('pp-use').addEventListener('click', async () => {
      const r = await window.violet.personalPrompt.save({ likes: pp('pp-likes').value, prompt: pp('pp-prompt').value, activate: true });
      if (!r.ok) { ppStatus(r.error, true); return; }
      ppStatus('Violet is using your prompt, here and on your phone.');
      toast('Violet will now talk the way you like.');
    });
    const promptsTab = document.querySelector('.tab[data-tab="prompts"]');
    if (promptsTab) promptsTab.addEventListener('click', ppFill);

    // Fill when the Brain tab opens, and once now
    const tab = document.querySelector('.tab[data-tab="brain"]');
    if (tab) tab.addEventListener('click', () => { fill(); findModels(true); });
    fill();
  };
})();
