const API = '/api/voice';
const CONSENT_TERMS = 'voice-consent-1';
const state = { sessionId: localStorage.getItem('frameforge-voice-session'), voices: [], selectedVoice: null, segments: [], currentJob: null, segmentAudio: new Map(), providerStatus: [], audioStart: 0, audioEnd: 0, installButtonsShown: new Set(), kokoroOpen: false };
const $ = (id) => document.getElementById(id);

if (!state.sessionId || !/^[0-9a-f-]{36}$/i.test(state.sessionId)) {
  state.sessionId = crypto.randomUUID();
  localStorage.setItem('frameforge-voice-session', state.sessionId);
}

function toast(message, type = '') {
  const node = $('toast');
  node.textContent = message;
  node.className = `toast show ${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.className = 'toast'; }, 3800);
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('X-Voice-Session', state.sessionId);
  if (options.body && !(options.body instanceof FormData) && typeof options.body !== 'string') {
    headers.set('Content-Type', 'application/json');
    options.body = JSON.stringify(options.body);
  }
  const response = await fetch(`${API}${path}`, { ...options, headers });
  if (!response.ok) {
    let message = `Voice service returned ${response.status}.`;
    try { message = (await response.json()).error || message; } catch { /* use status message */ }
    throw new Error(message);
  }
  return response;
}

function formatDuration(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function escapeText(value) {
  const span = document.createElement('span');
  span.textContent = value ?? '';
  return span.innerHTML;
}

function setService(ready, message) {
  $('serviceDot').dataset.state = ready ? 'ready' : 'error';
  $('serviceState').textContent = message;
  $('setupNotice').hidden = ready;
}

function updateScriptStats() {
  const text = $('scriptInput').value;
  const words = (text.trim().match(/[\p{L}\p{N}’'-]+/gu) || []).length;
  $('charCount').textContent = `${text.length.toLocaleString()} / 30,000 characters`;
  $('scriptStats').textContent = `${words.toLocaleString()} words · ${formatDuration(words * 60 / 145)} estimated`;
  $('generateBtn').disabled = !state.selectedVoice || state.segments.length === 0 || !$('scriptInput').value.trim();
}

function syncSegmentText() {
  $('scriptInput').value = state.segments.map((segment) => segment.text).filter(Boolean).join(' ');
  updateScriptStats();
}

function renderSegments() {
  const list = $('segmentList');
  list.replaceChildren();
  $('segmentCount').textContent = String(state.segments.length);
  if (!state.segments.length) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = 'Your script segments will appear here.';
    list.append(empty);
    updateScriptStats();
    return;
  }
  state.segments.forEach((segment, index) => {
    const card = document.createElement('li');
    card.className = 'segment-card';
    card.innerHTML = `<div class="segment-card-head"><span class="segment-index">SEGMENT ${String(index + 1).padStart(2, '0')}</span><span class="segment-meta">${segment.words || 0} words · ${Number(segment.durationSeconds ?? segment.estimatedSeconds ?? 0).toFixed(1)} sec</span></div><textarea aria-label="Edit segment ${index + 1}" data-segment-text="${index}">${escapeText(segment.text)}</textarea><div class="segment-actions"><button type="button" data-action="up" ${index === 0 ? 'disabled' : ''} aria-label="Move segment up">↑</button><button type="button" data-action="down" ${index === state.segments.length - 1 ? 'disabled' : ''} aria-label="Move segment down">↓</button><button type="button" data-action="play" ${state.segmentAudio.has(index) ? '' : 'disabled'}>▶ Play</button><button type="button" data-action="download" ${state.segmentAudio.has(index) ? '' : 'disabled'}>↓ Save</button><button type="button" data-action="regenerate" class="regen" ${state.selectedVoice ? '' : 'disabled'}>↻ Regenerate</button><button type="button" data-action="delete" aria-label="Delete segment">×</button></div>`;
    card.querySelector('textarea').addEventListener('input', (event) => {
      segment.text = event.target.value;
      segment.words = (segment.text.trim().match(/[\p{L}\p{N}’'-]+/gu) || []).length;
      state.segmentAudio.delete(index);
      updateScriptStats();
    });
    card.querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => segmentAction(button.dataset.action, index)));
    list.append(card);
  });
  updateScriptStats();
}

function segmentAction(action, index) {
  if (action === 'up' && index > 0) [state.segments[index - 1], state.segments[index]] = [state.segments[index], state.segments[index - 1]];
  if (action === 'down' && index < state.segments.length - 1) [state.segments[index + 1], state.segments[index]] = [state.segments[index], state.segments[index + 1]];
  if (action === 'delete') state.segments.splice(index, 1);
  if (action === 'play') {
    const clip = state.segmentAudio.get(index);
    const player = $('outputAudio');
    if (!clip) return;
    player.src = clip.url;
    state.audioStart = clip.start;
    state.audioEnd = clip.end;
    player.currentTime = clip.start || 0;
    player.play().catch(() => toast('Click Play in the audio player to start playback.'));
  }
  if (action === 'download') {
    const clip = state.segmentAudio.get(index);
    if (clip) { const link = document.createElement('a'); link.href = clip.url; link.download = `voiceover-segment-${index + 1}.${clip.format}`; link.click(); }
  }
  if (action === 'regenerate') void regenerateSegment(index);
  if (['up', 'down', 'delete'].includes(action)) {
    syncSegmentText();
    renderSegments();
  }
}

async function cleanAndSplit() {
  const text = $('scriptInput').value;
  if (!text.trim()) return toast('Write or paste a script first.');
  try {
    const response = await request('/script/clean', { method: 'POST', body: { text } });
    const result = await response.json();
    $('scriptInput').value = result.text;
    state.segments = result.segments || [];
    state.segmentAudio.clear();
    renderSegments();
    updateScriptStats();
  } catch (error) { toast(error.message, 'error'); }
}

function badgeClass(license) {
  return /NC|non-commercial/i.test(license || '') ? 'nc' : 'permissive';
}

function renderVoiceCard(voice, isSelected = false, userVoice = false) {
  const card = document.createElement('article');
  card.dataset.voiceId = voice.id;
  const available = Boolean(voice.available);
  const language = (voice.languages || []).map((item) => item.toUpperCase()).join(', ');
  const gender = voice.genderPresentation && voice.genderPresentation !== 'unspecified'
    ? `${voice.genderPresentation[0].toUpperCase()}${voice.genderPresentation.slice(1)} voice`
    : 'Voice type unspecified';
  const style = voice.voiceStyle || voice.useCases?.[0] || 'General narration';
  const details = voice.provider === 'kokoro'
    ? `${gender} · Suggested style: ${style} · ${voice.accent || ''} (${language})`
    : `${voice.description || voice.accent || voice.provider || ''} · ${language}`;
  card.className = `voice-card ${available ? '' : 'unavailable'} ${isSelected ? 'selected' : ''}`;
  const hasInstallAction = !available && !voice.modelInstalled && voice.modelInstallable && !state.installButtonsShown.has(voice.provider);
  if (hasInstallAction) state.installButtonsShown.add(voice.provider);
  const unavailableLabel = voice.modelInstalled ? 'runtime not installed' : 'model not installed';
  card.innerHTML = `<div class="voice-main"><div class="voice-avatar">${userVoice ? '◉' : '♫'}</div><div style="min-width:0"><div class="voice-name">${escapeText(voice.displayName || voice.name)}</div><span class="voice-sub">${escapeText(details)}</span><div class="badge-row"><span class="mini-badge ${badgeClass(voice.license)}">${escapeText(voice.license || 'User voice')}</span><span class="mini-badge">${escapeText(voice.qualityTier || 'standard')}</span>${available ? '' : `<span class="mini-badge" title="${escapeText(voice.installMessage || '')}">${unavailableLabel}</span>`}</div></div></div><div class="voice-actions">${hasInstallAction ? `<button type="button" class="button secondary small" data-install-model="${escapeText(voice.provider)}">Download model</button>` : ''}<button type="button" data-voice-action="sample" ${voice.sampleAvailable ? '' : 'disabled'} title="${voice.sampleAvailable ? 'Play sample' : 'No sample audio installed'}">▶</button><button type="button" class="select-voice" data-voice-action="select" aria-pressed="${isSelected}" ${available ? '' : 'disabled'}>${isSelected ? 'Selected' : available ? 'Use voice' : 'Unavailable'}</button>${userVoice ? '<button type="button" data-voice-action="edit">Edit</button><button type="button" class="delete-voice" data-voice-action="delete">Delete</button>' : ''}</div>`;
  card.querySelector('[data-install-model]')?.addEventListener('click', (event) => installModel(voice.provider, event.currentTarget));
  card.querySelector('[data-voice-action="select"]')?.addEventListener('click', () => {
    state.selectedVoice = voice;
    $('selectedVoiceLabel').textContent = voice.displayName || voice.name;
    $('providerNote').textContent = `${voice.provider} · ${voice.modelId} · ${voice.license}. Reference-based cloning only uses the authorized voice profile you selected.`;
    document.querySelectorAll('.voice-card[data-voice-id]').forEach((item) => {
      const selected = item.dataset.voiceId === voice.id;
      item.classList.toggle('selected', selected);
      const selectButton = item.querySelector('[data-voice-action="select"]');
      if (selectButton) {
        selectButton.setAttribute('aria-pressed', String(selected));
        selectButton.textContent = selected ? 'Selected' : selectButton.disabled ? 'Unavailable' : 'Use voice';
      }
    });
    updateScriptStats();
  });
  card.querySelector('[data-voice-action="sample"]')?.addEventListener('click', async () => {
    try {
      const response = await request(`/voices/${encodeURIComponent(voice.id)}/sample`);
      const blob = await response.blob();
      $('outputAudio').src = URL.createObjectURL(blob);
      $('outputAudio').play();
    } catch (error) { toast(error.message, 'error'); }
  });
  card.querySelector('[data-voice-action="delete"]')?.addEventListener('click', async () => {
    if (!confirm(`Delete the local voice profile “${voice.name}” and its reference recording?`)) return;
    try {
      await request(`/voices/${encodeURIComponent(voice.id)}`, { method: 'DELETE' });
      if (state.selectedVoice?.id === voice.id) state.selectedVoice = null;
      await loadVoices();
      toast('Voice profile and its recording were deleted.', 'success');
    } catch (error) { toast(error.message, 'error'); }
  });
  card.querySelector('[data-voice-action="edit"]')?.addEventListener('click', async () => {
    const name = prompt('Voice profile name', voice.name);
    if (name === null) return;
    const description = prompt('Description', voice.description || '');
    if (description === null) return;
    const tags = prompt('Comma-separated tags', (voice.tags || []).join(', '));
    if (tags === null) return;
    try {
      await request(`/voices/${encodeURIComponent(voice.id)}`, { method: 'PATCH', body: { name, description, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean) } });
      await loadVoices();
      toast('Voice profile updated.', 'success');
    } catch (error) { toast(error.message, 'error'); }
  });
  return card;
}

function renderVoices() {
  const language = $('languageSelect').value;
  const query = $('voiceSearch').value.trim().toLowerCase();
  const useCase = $('useCaseFilter').value;
  const matches = (voice) => (!language || voice.languages?.includes(language)) && (!useCase || voice.useCases?.includes(useCase)) && (!query || `${voice.displayName || voice.name} ${voice.description || ''} ${voice.accent || ''} ${(voice.useCases || []).join(' ')} ${(voice.tags || []).join(' ')}`.toLowerCase().includes(query));
  const presets = state.voices.filter((voice) => voice.kind === 'preset' && matches(voice));
  const kokoroVoices = presets.filter((voice) => voice.provider === 'kokoro');
  const otherPresets = presets.filter((voice) => voice.provider !== 'kokoro');
  const community = state.voices.filter((voice) => voice.kind === 'community' && matches(voice));
  const mine = state.voices.filter((voice) => voice.kind === 'user' && matches(voice));
  state.installButtonsShown.clear();
  const presetHost = $('presetVoices');
  presetHost.replaceChildren();
  const relevant = presets;
  $('presetCount').textContent = `${relevant.filter((voice) => voice.available).length} ready`;
  if (!relevant.length) {
    presetHost.innerHTML = '<div class="empty-state compact">No built-in preset is catalogued for this language yet.</div>';
  } else {
    for (const voice of otherPresets) presetHost.append(renderVoiceCard(voice, state.selectedVoice?.id === voice.id));
    if (kokoroVoices.length) {
      const details = document.createElement('details');
      details.className = 'kokoro-disclosure';
      details.open = state.kokoroOpen || Boolean(query);
      details.addEventListener('toggle', () => { state.kokoroOpen = details.open; });
      const summary = document.createElement('summary');
      const title = document.createElement('span');
      title.className = 'kokoro-summary-title';
      title.textContent = 'Kokoro';
      const meta = document.createElement('span');
      meta.className = 'kokoro-summary-meta';
      const readyCount = kokoroVoices.filter((voice) => voice.available).length;
      const modelInstalled = kokoroVoices.some((voice) => voice.modelInstalled);
      meta.textContent = `${kokoroVoices.length} voices · ${readyCount ? `${readyCount} ready` : modelInstalled ? 'runtime not installed' : 'model not installed'}`;
      summary.append(title, meta);
      details.append(summary);
      const kokoroList = document.createElement('div');
      kokoroList.className = 'voice-list kokoro-voice-list';
      for (const voice of kokoroVoices) kokoroList.append(renderVoiceCard(voice, state.selectedVoice?.id === voice.id));
      details.append(kokoroList);
      presetHost.append(details);
    }
  }
  const mineHost = $('myVoices');
  mineHost.replaceChildren();
  const availableMine = mine;
  if (!availableMine.length) mineHost.innerHTML = '<div class="empty-state compact">Create a profile from a voice recording you own or are authorized to use.</div>';
  else for (const voice of availableMine) mineHost.append(renderVoiceCard(voice, state.selectedVoice?.id === voice.id, true));
  const communityHost = $('communityVoices');
  communityHost.replaceChildren();
  const availableCommunity = community;
  $('communitySection').hidden = !availableCommunity.length;
  for (const voice of availableCommunity) communityHost.append(renderVoiceCard(voice, state.selectedVoice?.id === voice.id));
}

function renderExperimental() {
  const host = $('experimentalVoices');
  host.replaceChildren();
  const status = state.providerStatus.find((provider) => provider.provider === 'f5-tts');
  const personal = $('usageMode').textContent === 'Personal / non-commercial';
  const enabled = Boolean(status?.available && personal);
  const card = document.createElement('article');
  card.className = `voice-card ${enabled ? '' : 'unavailable'}`;
  card.innerHTML = `<div class="voice-main"><div class="voice-avatar">◇</div><div style="min-width:0"><div class="voice-name">F5-TTS reference clone · Experimental</div><span class="voice-sub">Reference-audio cloning for English and Chinese.</span><div class="badge-row"><span class="mini-badge nc">CC-BY-NC-4.0 weights</span><span class="mini-badge">${enabled ? 'available' : !personal ? 'personal use only' : 'model not installed'}</span></div></div></div><div class="voice-actions"><button type="button" class="select-voice" ${enabled ? '' : 'disabled'}>Create profile</button></div>`;
  card.querySelector('button').addEventListener('click', () => { $('profileProvider').value = 'f5-tts'; $('referenceTextField').hidden = false; $('voiceDialog').showModal(); });
  host.append(card);
}

async function loadVoices() {
  const response = await request('/voices/presets');
  const presetData = await response.json();
  const presets = presetData.voices || [];
  const available = await request('/voices');
  const availableVoices = (await available.json()).voices || [];
  const mine = availableVoices.filter((voice) => voice.kind === 'user');
  const community = presetData.community || availableVoices.filter((voice) => voice.kind === 'community');
  state.voices = [...presets, ...mine, ...community];
  if (state.selectedVoice && !state.voices.some((voice) => voice.id === state.selectedVoice.id && voice.available)) state.selectedVoice = null;
  renderVoices();
  updateScriptStats();
}

async function refreshStatus(retriesLeft = 0) {
  try {
    const response = await request('/health');
    const status = await response.json();
    state.providerStatus = status.providers || [];
    const ready = state.providerStatus.filter((provider) => provider.available);
    setService(true, ready.length ? `Local voice service · ${ready.length} model${ready.length === 1 ? '' : 's'} ready` : 'Local voice service · models not installed');
    $('deviceChip').textContent = `${status.device?.name || 'CPU'} · ${status.usageMode} compatible mode`;
    $('setupNotice').hidden = ready.length > 0;
    if (!ready.length) $('setupMessage').textContent = 'The Voice Studio service is running, but no voice model is installed. Use the setup guide to install Chatterbox, CosyVoice, or Kokoro locally.';
    $('usageMode').textContent = status.usageMode === 'commercial' ? 'Commercial compatible' : status.usageMode === 'personal' ? 'Personal / non-commercial' : 'Redistribution';
    $('profileProvider').querySelector('option[value="f5-tts"]').disabled = status.usageMode !== 'personal';
    renderExperimental();
  } catch (error) {
    setService(false, 'Local voice service unavailable');
    $('deviceChip').textContent = 'Models not running';
    $('setupMessage').textContent = error.message;
    state.providerStatus = [];
    $('usageMode').textContent = 'Local service unavailable';
    renderExperimental();
    if (retriesLeft > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return refreshStatus(retriesLeft - 1);
    }
  }
  try {
    await loadVoices();
    const response = await request('/registry/status');
    const registry = await response.json();
    $('registryStatus').textContent = `${registry.models.filter((item) => item.installed).length} models installed · ${Math.round(registry.disk.freeBytes / 1024 ** 3)} GB disk free`;
    $('registryStatus').title = registry.lastUpdateCheck?.checkedAt ? `Last checked ${registry.lastUpdateCheck.checkedAt}` : 'Automatic checks run weekly if a trusted update source is configured.';
  } catch (error) {
    $('registryStatus').textContent = error.message;
    $('presetVoices').innerHTML = '<div class="empty-state compact">Voice catalog is unavailable until the local service is installed.</div>';
  }
}

function updateProgress(job) {
  $('generationProgress').hidden = false;
  $('progressText').textContent = job.stage || 'Generating voiceover…';
  $('progressPercent').textContent = `${job.progress || 0}%`;
  $('progressFill').style.width = `${job.progress || 0}%`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function pollJob(jobId, segmentIndex = null) {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const response = await request(`/jobs/${encodeURIComponent(jobId)}`);
    const job = await response.json();
    updateProgress(job);
    if (job.status === 'failed') throw new Error(job.error || 'Voice generation failed.');
    if (job.status === 'completed') {
      if (segmentIndex === null) {
        state.currentJob = job;
        state.segmentAudio.clear();
        let cursor = 0;
        for (const [index, segment] of (job.segments || []).entries()) {
          const start = Number(segment.start ?? cursor);
          const end = Number(segment.end ?? start + segment.durationSeconds);
          state.segmentAudio.set(index, { url: segment.audioUrl, start: 0, end: Number(segment.durationSeconds) || end - start, format: 'wav', blob: null });
          cursor = end + 0.35;
        }
        $('outputAudio').src = job.result.audioUrl;
        $('outputAudio').load();
        state.audioStart = 0; state.audioEnd = 0;
        $('audioMeta').textContent = `${job.result.durationSeconds.toFixed(1)} sec · ${job.result.sampleRate} Hz · ${job.result.format.toUpperCase()}`;
        $('downloadAudio').href = job.result.audioUrl;
        $('downloadAudio').download = `frameforge-voiceover.${job.result.format}`;
        $('audioResult').hidden = false;
        renderSegments();
      } else {
        const segmentUrl = job.segments?.[0]?.audioUrl || job.result.audioUrl;
        const response = await fetch(segmentUrl);
        if (!response.ok) throw new Error('Could not load the regenerated segment audio.');
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        state.segmentAudio.set(segmentIndex, { url, start: 0, end: job.result.durationSeconds, format: job.result.format, blob });
        renderSegments();
        $('outputAudio').src = url;
        $('outputAudio').load();
        $('audioMeta').textContent = `Segment ${segmentIndex + 1} · ${job.result.durationSeconds.toFixed(1)} sec · ${job.result.format.toUpperCase()}`;
        $('downloadAudio').href = url;
        $('downloadAudio').download = `voiceover-segment-${segmentIndex + 1}.${job.result.format}`;
        $('audioResult').hidden = false;
      }
      $('generateBtn').disabled = false;
      return job;
    }
  }
}

async function startGeneration(payload, segmentIndex = null) {
  if (!state.selectedVoice) return toast('Choose an installed voice first.', 'error');
  if (segmentIndex === null) {
    if (!state.segments.length) await cleanAndSplit();
    if (!state.segments.length) return;
  }
  $('generateBtn').disabled = true;
  $('generationProgress').hidden = false;
  $('progressFill').style.width = '0%';
  $('progressText').textContent = 'Queueing local voice generation…';
  $('progressPercent').textContent = '0%';
  $('audioResult').hidden = true;
  try {
    const response = await request(segmentIndex === null ? '/generate' : '/generate/segment', {
      method: 'POST', body: { voiceId: state.selectedVoice.id, language: $('languageSelect').value, speed: Number($('speedSelect').value), format: $('formatSelect').value, ...payload }
    });
    const job = await response.json();
    await pollJob(job.id, segmentIndex);
    toast(segmentIndex === null ? 'Voiceover is ready to play and download.' : `Segment ${segmentIndex + 1} has been regenerated.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
    $('progressText').textContent = 'Generation needs attention';
    $('progressFill').style.width = '0%';
  } finally { updateScriptStats(); }
}

async function regenerateSegment(index) {
  const segment = state.segments[index];
  if (!segment?.text.trim()) return toast('Add text to this segment before generating.', 'error');
  await startGeneration({ text: segment.text }, index);
}

function drawWaveform(buffer) {
  const canvas = $('waveform');
  const ctx = canvas.getContext('2d');
  const data = buffer.getChannelData(0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#9b8bff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const stride = Math.max(1, Math.floor(data.length / canvas.width));
  for (let x = 0; x < canvas.width; x++) {
    let peak = 0;
    for (let i = 0; i < stride && x * stride + i < data.length; i++) peak = Math.max(peak, Math.abs(data[x * stride + i]));
    const height = Math.max(1, peak * canvas.height * .85);
    ctx.moveTo(x + .5, (canvas.height - height) / 2);
    ctx.lineTo(x + .5, (canvas.height + height) / 2);
  }
  ctx.stroke();
}

async function previewReference(file) {
  if (!file) { $('referenceInfo').hidden = true; return; }
  if (file.size > 25 * 1024 * 1024) {
    $('profileError').textContent = 'Reference recordings must be smaller than 25 MB.';
    $('referenceInfo').hidden = true;
    return;
  }
  $('profileError').textContent = '';
  $('referencePreview').src = URL.createObjectURL(file);
  $('referenceInfo').hidden = false;
  try {
    const context = new AudioContext();
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    drawWaveform(buffer);
    $('referenceMetadata').textContent = `${formatDuration(buffer.duration)} · ${buffer.sampleRate.toLocaleString()} Hz · ${buffer.numberOfChannels === 1 ? 'mono' : 'stereo'} · ${file.name}`;
    await context.close();
  } catch {
    $('referenceMetadata').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB · ${file.name} · service will validate format and duration`;
  }
}

async function createVoice(event) {
  event.preventDefault();
  const file = $('referenceFile').files?.[0];
  if (!file || !$('ownsVoice').checked || !$('understandsRights').checked) return;
  const form = new FormData();
  form.append('file', file, file.name);
  form.append('name', $('profileName').value.trim());
  form.append('description', $('profileDescription').value.trim());
  form.append('tags', $('profileTags').value.trim());
  form.append('provider', $('profileProvider').value);
  form.append('referenceText', $('referenceText').value.trim());
  form.append('ownsVoice', 'true');
  form.append('understandsRights', 'true');
  $('saveVoiceProfile').disabled = true;
  $('saveVoiceProfile').textContent = 'Validating recording…';
  $('profileError').textContent = '';
  try {
    const response = await request('/voices', { method: 'POST', body: form });
    const result = await response.json();
    $('voiceDialog').close();
    $('voiceForm').reset();
    $('referenceInfo').hidden = true;
    await loadVoices();
    const voice = state.voices.find((item) => item.id === result.voice.id);
    if (voice?.available) {
      state.selectedVoice = voice;
      $('selectedVoiceLabel').textContent = voice.name;
      renderVoices();
      updateScriptStats();
    }
    toast(`Voice profile created · ${result.audio.duration.toFixed(1)} seconds · SHA-256 recorded.`, 'success');
  } catch (error) { $('profileError').textContent = error.message; }
  finally { $('saveVoiceProfile').disabled = false; $('saveVoiceProfile').textContent = 'Create voice profile'; }
}

async function exportScript(format) {
  const text = $('scriptInput').value;
  if (!text.trim()) return toast('Write a script before exporting.', 'error');
  try {
    const response = await request('/script/export', { method: 'POST', body: { text, segments: state.segments, format } });
    downloadBlob(await response.blob(), `voiceover-script.${format}`);
  } catch (error) { toast(error.message, 'error'); }
}

async function checkUpdates() {
  $('checkUpdatesBtn').disabled = true;
  $('registryStatus').textContent = 'Checking configured registry…';
  $('updateList').hidden = true;
  try {
    const response = await request('/registry/updates');
    const result = await response.json();
    $('registryStatus').textContent = result.configured ? (result.available ? `Registry ${result.registryVersion} · updates available` : `Registry ${result.registryVersion} · up to date`) : 'No update source configured';
    if (!result.configured) return toast(result.message, 'error');
    const list = $('updateList');
    list.replaceChildren();
    for (const update of result.models || []) {
      const card = document.createElement('div');
      card.className = 'update-card';
      const title = document.createElement('strong');
      title.textContent = `${update.provider} · ${update.installedVersion || 'not installed'} → ${update.version}`;
      const detail = document.createElement('p');
      detail.textContent = `${update.license}${update.licenseChanged ? ' · LICENSE CHANGED' : ''} · download about ${update.estimatedDownloadGb || '?'} GB · requires ${update.hardware?.recommendedRamGb || '?'} GB RAM`;
      const install = document.createElement('button');
      install.type = 'button'; install.className = 'button secondary small'; install.textContent = 'Install update';
      install.addEventListener('click', () => installUpdate(update));
      card.append(title, detail, install);
      list.append(card);
    }
    for (const voice of result.voices || []) {
      const card = document.createElement('div'); card.className = 'update-card';
      const title = document.createElement('strong'); title.textContent = `Voice pack · ${voice.name || voice.id} · ${voice.version}`;
      const detail = document.createElement('p'); detail.textContent = `${voice.license || 'Review license'} · ${voice.changelog || ''}`;
      const install = document.createElement('button'); install.type = 'button'; install.className = 'button secondary small'; install.textContent = 'Install voice pack';
      install.addEventListener('click', () => installVoicePack(voice));
      card.append(title, detail, install); list.append(card);
    }
    if (list.children.length) list.hidden = false;
  } catch (error) {
    $('registryStatus').textContent = error.message;
    toast(error.message, 'error');
  } finally { $('checkUpdatesBtn').disabled = false; }
}

const BUILTIN_MODEL_DOWNLOADS = {
  kokoro: { label: 'Kokoro', size: 'about 400 MB', license: 'Apache-2.0', runtime: 'The Kokoro runtime is installed automatically.' },
  cosyvoice: { label: 'CosyVoice 3', size: 'about 6.8 GB', license: 'Apache-2.0', runtime: 'This downloads the official weights. CosyVoice has separate upstream runtime requirements, so generation may still require additional setup.' },
};

async function installModel(provider, button) {
  const model = BUILTIN_MODEL_DOWNLOADS[provider];
  if (!model) return;
  if (!confirm(`Download ${model.label}?\n\nSize: ${model.size}\nLicense: ${model.license}\n${model.runtime}\n\nFiles are downloaded from the official Hugging Face model repository.`)) return;
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'Starting…';
  try {
    let response = await request('/models/install', { method: 'POST', body: { provider } });
    let job = await response.json();
    while (job.status === 'running') {
      button.textContent = job.progress > 5 ? `Downloading ${job.progress}%` : 'Downloading…';
      $('registryStatus').textContent = `${model.label} · ${job.stage || 'Downloading model files'}`;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      response = await request(`/models/install/${encodeURIComponent(job.id)}`);
      job = await response.json();
    }
    if (job.status !== 'completed') throw new Error(job.error || 'Model download did not complete.');
    await refreshStatus();
    if (provider === 'cosyvoice' && !job.result?.dependenciesInstalled) {
      toast('CosyVoice model files downloaded. Its separate runtime still needs setup before generation.', 'success');
    } else {
      toast(`${model.label} model and runtime are ready.`, 'success');
    }
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

async function installUpdate(update) {
  if (!confirm(`Install ${update.provider} ${update.version}?\n\nLicense: ${update.license}${update.licenseChanged ? '\n\nThe license changed. Review the model card before continuing.' : ''}\nRecommended RAM: ${update.hardware?.recommendedRamGb || 'unknown'} GB\nEstimated download: ${update.estimatedDownloadGb || 'unknown'} GB`)) return;
  try {
    const response = await request('/registry/update', { method: 'POST', body: { provider: update.provider, version: update.version } });
    toast(`${(await response.json()).provider} model installed. Restarting provider status…`, 'success');
    await refreshStatus();
  } catch (error) { toast(error.message, 'error'); }
}

async function installVoicePack(voice) {
  if (!confirm(`Install ${voice.name || voice.id} ${voice.version}?\n\nLicense: ${voice.license}\nReview this license before installing.`)) return;
  try {
    const response = await request('/registry/update', { method: 'POST', body: { voicePackId: voice.id, version: voice.version } });
    toast(`${(await response.json()).voiceId} voice pack installed.`, 'success');
    await refreshStatus();
  } catch (error) { toast(error.message, 'error'); }
}

$('scriptInput').addEventListener('input', updateScriptStats);
$('cleanBtn').addEventListener('click', cleanAndSplit);
$('splitBtn').addEventListener('click', cleanAndSplit);
$('generateBtn').addEventListener('click', () => startGeneration({ segments: state.segments.map(({ text }) => ({ text })) }));
$('refreshBtn').addEventListener('click', () => refreshStatus(10));
$('checkUpdatesBtn').addEventListener('click', checkUpdates);
$('languageSelect').addEventListener('change', renderVoices);
$('voiceSearch').addEventListener('input', renderVoices);
$('useCaseFilter').addEventListener('change', renderVoices);
$('createVoiceBtn').addEventListener('click', () => $('voiceDialog').showModal());
$('closeVoiceDialog').addEventListener('click', () => $('voiceDialog').close());
$('cancelVoiceDialog').addEventListener('click', () => $('voiceDialog').close());
$('voiceForm').addEventListener('submit', createVoice);
$('referenceFile').addEventListener('change', () => previewReference($('referenceFile').files?.[0]));
$('profileProvider').addEventListener('change', () => { $('referenceTextField').hidden = $('profileProvider').value !== 'f5-tts'; });
$('usageMode').title = 'Change with FRAMEFORGE_VOICE_USAGE, then restart the local voice service.';
document.querySelectorAll('[data-script-export]').forEach((button) => button.addEventListener('click', () => exportScript(button.dataset.scriptExport)));
$('outputAudio').addEventListener('timeupdate', () => {
  const player = $('outputAudio');
  if (player.src && state.audioEnd > state.audioStart && player.currentTime >= state.audioEnd) player.pause();
});

updateScriptStats();
void refreshStatus(10);
