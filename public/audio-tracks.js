const MAX_TRACKS = 16;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

function formatSize(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export async function createAudioTrackEditor(root, { getCurrentTime = () => 0 } = {}) {
  root.innerHTML = `
    <section class="audio-editor" aria-label="Voiceover and sound effects">
      <div class="audio-title-row"><span class="audio-title">🎙️ Voiceover & sound effects</span><span class="audio-count" id="audioTrackCount">0 tracks</span></div>
      <div class="audio-actions">
        <button class="audio-action primary" type="button" data-add="voiceover">＋ Voiceover file</button>
        <button class="audio-action" type="button" id="recordVoiceover">● Record voiceover</button>
        <button class="audio-action" type="button" data-add="sfx">＋ Upload SFX</button>
        <label class="audio-monitor"><input type="checkbox" id="monitorAudio" checked> Preview audio</label>
      </div>
      <input type="file" id="audioFilePicker" accept=".wav,.mp3,.ogg,.m4a,.aac,.flac,.aif,.aiff,.opus,.webm,audio/*" multiple hidden>
      <details class="audio-library">
        <summary id="sfxLibrarySummary">Browse your SFX folders</summary>
        <div class="audio-library-toolbar"><input id="sfxSearch" type="search" placeholder="Search sounds…" aria-label="Search SFX library"><select id="sfxCategory" aria-label="SFX folder"><option value="">All folders</option></select></div>
        <div class="audio-library-list" id="sfxLibraryList" aria-live="polite"><div class="audio-library-empty">Loading your sound folders…</div></div>
      </details>
      <div class="audio-tracks-list" id="audioTrackList"></div>
      <div class="audio-status" id="audioTrackStatus" role="status" aria-live="polite">Choose audio or add a sound from your library.</div>
    </section>`;

  const tracks = [];
  const picker = root.querySelector('#audioFilePicker');
  const list = root.querySelector('#audioTrackList');
  const status = root.querySelector('#audioTrackStatus');
  const libraryList = root.querySelector('#sfxLibraryList');
  const search = root.querySelector('#sfxSearch');
  const categoryFilter = root.querySelector('#sfxCategory');
  const monitor = root.querySelector('#monitorAudio');
  let addingKind = 'voiceover';
  let library = [];
  let recorder;
  let recordingStream;
  let recordingChunks = [];
  let libraryPreview = null;

  function setStatus(message, state = '') {
    status.textContent = message;
    status.dataset.state = state;
  }

  function trackSource(track) {
    return track.file ? track.objectUrl : `/api/audio/sfx/${encodeURIComponent(track.libraryId)}`;
  }

  function configureMedia(track) {
    track.media = new Audio(trackSource(track));
    track.media.preload = 'metadata';
    track.media.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(track.media.duration) || track.media.duration <= 0) {
        setStatus(`Could not read the duration of ${track.name}.`, 'error');
        return;
      }
      track.duration = track.media.duration;
      if (track.trimEnd === null) track.trimEnd = track.duration;
      const endInput = list.querySelector(`[data-track-id="${track.id}"] [data-field="trimEnd"]`);
      if (endInput && endInput.value === '') endInput.value = track.trimEnd.toFixed(2);
      setStatus(`${track.name} is ready · ${track.duration.toFixed(2)} seconds.`, 'success');
    });
    track.media.addEventListener('error', () => setStatus(`Could not load ${track.name}. Check that the file is available.`, 'error'));
    track.media.load();
  }

  function addTrack({ kind, name, file = null, libraryId = null, size = file?.size || 0 }) {
    if (tracks.length >= MAX_TRACKS) {
      setStatus(`Add up to ${MAX_TRACKS} audio tracks per render.`, 'error');
      return;
    }
    const track = {
      id: crypto.randomUUID(), kind, name, file, libraryId, size,
      objectUrl: file ? URL.createObjectURL(file) : null,
      start: Math.max(0, Number(getCurrentTime()) || 0), trimStart: 0, trimEnd: null,
      gain: 1, fadeIn: 0, fadeOut: 0, duration: null, media: null
    };
    libraryPreview?.pause();
    tracks.push(track);
    configureMedia(track);
    renderTracks();
    setStatus(`Added ${kind === 'voiceover' ? 'voiceover' : 'sound effect'}: ${name}.`, 'success');
  }

  function makeNumberControl(label, field, value, min, max, step) {
    const wrap = document.createElement('label');
    wrap.textContent = label;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = value === null ? '' : String(value);
    input.dataset.field = field;
    wrap.append(input);
    return wrap;
  }

  function renderTracks() {
    list.replaceChildren();
    root.querySelector('#audioTrackCount').textContent = `${tracks.length} track${tracks.length === 1 ? '' : 's'}`;
    for (const track of tracks) {
      const card = document.createElement('div');
      card.className = 'audio-track';
      card.dataset.trackId = track.id;
      const head = document.createElement('div');
      head.className = 'audio-track-head';
      const kind = document.createElement('span');
      kind.className = 'audio-track-kind';
      kind.textContent = track.kind;
      const name = document.createElement('span');
      name.className = 'audio-track-name';
      name.title = track.name;
      name.textContent = `${track.name} · ${formatSize(track.size)}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'audio-remove';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        track.media.pause();
        if (track.objectUrl) URL.revokeObjectURL(track.objectUrl);
        tracks.splice(tracks.indexOf(track), 1);
        renderTracks();
      });
      head.append(kind, name, remove);
      const controls = document.createElement('div');
      controls.className = 'audio-track-controls';
      controls.append(
        makeNumberControl('Start on timeline (sec)', 'start', track.start, 0, 3600, 0.1),
        makeNumberControl('Trim from (sec)', 'trimStart', track.trimStart, 0, 3600, 0.1),
        makeNumberControl('Trim to (sec)', 'trimEnd', track.trimEnd, 0, 3600, 0.1),
        makeNumberControl('Fade in (sec)', 'fadeIn', track.fadeIn, 0, 60, 0.1),
        makeNumberControl('Fade out (sec)', 'fadeOut', track.fadeOut, 0, 60, 0.1)
      );
      const volumeLabel = document.createElement('label');
      volumeLabel.textContent = 'Volume';
      const volumeRow = document.createElement('span');
      volumeRow.className = 'audio-volume-row';
      const volume = document.createElement('input');
      volume.type = 'range';
      volume.min = '0';
      volume.max = '100';
      volume.step = '1';
      volume.value = String(Math.round(track.gain * 100));
      const volumeValue = document.createElement('span');
      volumeValue.className = 'audio-volume-value';
      volumeValue.textContent = `${volume.value}%`;
      volume.addEventListener('input', () => {
        track.gain = Number(volume.value) / 100;
        track.media.volume = Math.min(1, track.gain);
        volumeValue.textContent = `${volume.value}%`;
      });
      volumeRow.append(volume, volumeValue);
      volumeLabel.append(volumeRow);
      controls.append(volumeLabel);
      for (const input of controls.querySelectorAll('input[type="number"]')) {
        input.addEventListener('change', () => {
          const value = input.value === '' ? null : Number(input.value);
          if (value !== null && (!Number.isFinite(value) || value < Number(input.min) || value > Number(input.max))) {
            input.setCustomValidity(`Enter a value from ${input.min} to ${input.max}.`);
            input.reportValidity();
            return;
          }
          input.setCustomValidity('');
          track[input.dataset.field] = value;
        });
      }
      card.append(head, controls);
      list.append(card);
    }
  }

  function renderLibrary() {
    const query = search.value.trim().toLocaleLowerCase();
    const category = categoryFilter.value;
    const matches = library.filter((track) => (!category || track.category === category)
      && (!query || `${track.name} ${track.category}`.toLocaleLowerCase().includes(query)));
    libraryList.replaceChildren();
    if (!matches.length) {
      const empty = document.createElement('div');
      empty.className = 'audio-library-empty';
      empty.textContent = library.length
        ? 'No sounds match that search.'
        : 'No SFX folders are configured. Add your folder paths to .sfx-library.local.json, then restart Frameforge.';
      libraryList.append(empty);
      return;
    }
    for (const item of matches.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'audio-library-item';
      const name = document.createElement('span');
      name.className = 'audio-library-name';
      name.title = item.name;
      name.textContent = item.name;
      const categoryText = document.createElement('span');
      categoryText.className = 'audio-library-category';
      categoryText.textContent = item.category;
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.textContent = '▶';
      preview.title = 'Preview this sound';
      preview.setAttribute('aria-label', `Preview ${item.name}`);
      preview.addEventListener('click', () => {
        if (libraryPreview?.dataset.trackId === item.id && !libraryPreview.paused) {
          libraryPreview.pause();
          return;
        }
        libraryPreview?.pause();
        libraryPreview = new Audio(`/api/audio/sfx/${encodeURIComponent(item.id)}`);
        libraryPreview.dataset.trackId = item.id;
        libraryPreview.play().catch(() => setStatus(`Could not preview ${item.name}.`, 'error'));
      });
      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = '＋ Add';
      add.addEventListener('click', () => addTrack({ kind: 'sfx', name: item.name, libraryId: item.id, size: item.size }));
      row.append(name, categoryText, preview, add);
      libraryList.append(row);
    }
    if (matches.length > 60) {
      const more = document.createElement('div');
      more.className = 'audio-library-empty';
      more.textContent = `Showing 60 of ${matches.length} sounds. Search to narrow the list.`;
      libraryList.append(more);
    }
  }

  for (const button of root.querySelectorAll('[data-add]')) {
    button.addEventListener('click', () => {
      addingKind = button.dataset.add;
      picker.value = '';
      picker.click();
    });
  }
  picker.addEventListener('change', () => {
    for (const file of picker.files || []) {
      if (file.size > MAX_UPLOAD_BYTES) {
        setStatus(`${file.name} is larger than the 100 MB per-file upload limit. Use the SFX library for large pack sounds.`, 'error');
        continue;
      }
      addTrack({ kind: addingKind, name: file.name, file });
    }
  });

  root.querySelector('#recordVoiceover').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (recorder?.state === 'recording') {
      recorder.stop();
      button.textContent = '● Record voiceover';
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setStatus('Audio recording is not available in this browser. Upload a voiceover file instead.', 'error');
      return;
    }
    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((type) => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(recordingStream, mimeType ? { mimeType } : undefined);
      recordingChunks = [];
      recorder.addEventListener('dataavailable', (event) => { if (event.data.size) recordingChunks.push(event.data); });
      recorder.addEventListener('stop', () => {
        const blob = new Blob(recordingChunks, { type: recorder.mimeType || 'audio/webm' });
        const extension = blob.type.includes('ogg') ? 'ogg' : 'webm';
        addTrack({ kind: 'voiceover', name: `voiceover-recording.${extension}`, file: new File([blob], `voiceover-recording.${extension}`, { type: blob.type }) });
        recordingStream?.getTracks().forEach((track) => track.stop());
        recordingStream = null;
      }, { once: true });
      recorder.start();
      button.textContent = '■ Stop recording';
      setStatus('Recording from your microphone. Select Stop recording when you are done.');
    } catch (error) {
      setStatus(`Could not start microphone recording: ${error.message}`, 'error');
      recordingStream?.getTracks().forEach((track) => track.stop());
      recordingStream = null;
    }
  });

  search.addEventListener('input', renderLibrary);
  categoryFilter.addEventListener('change', renderLibrary);
  monitor.addEventListener('change', () => {
    if (!monitor.checked) for (const track of tracks) track.media.pause();
  });

  try {
    const response = await fetch('/api/audio/sfx');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load SFX folders.');
    library = result.tracks || [];
    const categories = [...new Set(library.map((track) => track.category))].sort((a, b) => a.localeCompare(b));
    for (const name of categories) categoryFilter.add(new Option(name, name));
    root.querySelector('#sfxLibrarySummary').textContent = `Browse SFX library · ${library.length} sounds in ${categories.length} folders`;
    renderLibrary();
  } catch (error) {
    libraryList.textContent = error.message;
  }

  return {
    sync(time, playing) {
      const currentTime = Math.max(0, Number(time) || 0);
      const shouldPlay = Boolean(playing && monitor.checked);
      if (shouldPlay) libraryPreview?.pause();
      for (const track of tracks) {
        const clipDuration = track.trimEnd === null ? track.duration : track.trimEnd - track.trimStart;
        const active = track.duration !== null && clipDuration > 0 && currentTime >= track.start && currentTime < track.start + clipDuration;
        if (!active || !shouldPlay) {
          if (!track.media.paused) track.media.pause();
          continue;
        }
        const targetTime = Math.min(track.duration - 0.01, track.trimStart + currentTime - track.start);
        const localTime = currentTime - track.start;
        const fadeInGain = track.fadeIn > 0 ? Math.min(1, localTime / track.fadeIn) : 1;
        const fadeOutGain = track.fadeOut > 0 ? Math.min(1, (clipDuration - localTime) / track.fadeOut) : 1;
        track.media.volume = Math.max(0, Math.min(1, track.gain * fadeInGain * fadeOutGain));
        if (Math.abs(track.media.currentTime - targetTime) > 0.25) track.media.currentTime = Math.max(0, targetTime);
        if (track.media.paused) track.media.play().catch(() => setStatus('The browser blocked audio preview. Click Play again to enable audio.', 'error'));
      }
    },
    getRenderPayload() {
      const files = [];
      const serialized = tracks.map((track) => {
        if (!Number.isFinite(track.duration) || !Number.isFinite(track.trimEnd)) throw new Error(`Wait for “${track.name}” to finish loading before rendering.`);
        const descriptor = {
          kind: track.kind, name: track.name, start: track.start, trimStart: track.trimStart,
          trimEnd: track.trimEnd, gain: track.gain, fadeIn: track.fadeIn, fadeOut: track.fadeOut
        };
        if (track.file) {
          descriptor.fileIndex = files.length;
          files.push(track.file);
        } else descriptor.libraryId = track.libraryId;
        return descriptor;
      });
      return { tracks: serialized, files };
    }
  };
}
