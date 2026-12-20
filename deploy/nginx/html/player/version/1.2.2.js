// The collection mounts this player in each lesson's own document.
window.LessonPlayer = (() => {
    const version = '1.2.2';
    const template = "<div class=\"bar-tools\">\n  <button id=\"menu\" aria-label=\"打开课程目录\" title=\"课程目录 (M)\">\n    <i data-icon=\"menu\"></i><span>目录</span>\n  </button>\n  <div class=\"bar-audio\">\n    <button id=\"sound\" aria-label=\"调节音量\" aria-expanded=\"false\" aria-controls=\"volume-panel\"></button>\n    <div id=\"volume-panel\" role=\"group\" aria-label=\"音量设置\" hidden>\n      <input type=\"range\" aria-label=\"课件音量\" min=\"0\" max=\"100\" step=\"1\">\n      <span class=\"bar-percent\" aria-hidden=\"true\"></span>\n      <button id=\"mute\"><i></i><span></span></button>\n    </div>\n  </div>\n  <div class=\"bar-voices\" hidden>\n    <button id=\"voice\" aria-label=\"选择发音角色\" aria-keyshortcuts=\"V\" aria-expanded=\"false\" aria-controls=\"voice-panel\">\n      <span></span><i data-icon=\"down\"></i>\n    </button>\n    <div id=\"voice-panel\" role=\"group\" aria-label=\"选择发音角色\" hidden>\n      <div class=\"voice-head\">发音角色<small>按 V 切换男女声</small></div>\n      <div class=\"voice-options\">\n        <span></span><span>首选</span><span>备选</span>\n        <strong>女声</strong><button data-slot=\"female\"></button><button data-slot=\"female-alt\"></button>\n        <strong>男声</strong><button data-slot=\"male\"></button><button data-slot=\"male-alt\"></button>\n      </div>\n    </div>\n  </div>\n  <button id=\"full\" aria-label=\"全屏\" title=\"全屏 (F)\"><i data-icon=\"full\"></i></button>\n</div>\n<div class=\"bar-position\">\n  <span id=\"chapter\"></span>\n  <button id=\"skip\" aria-keyshortcuts=\"Shift+ArrowRight\" hidden>跳过本环节<i data-icon=\"skip\"></i></button>\n  <div class=\"bar-track\" aria-hidden=\"true\"><div id=\"meter-fill\"></div></div>\n  <span id=\"count\"></span>\n</div>\n<div class=\"bar-steps\">\n  <button id=\"replay\" aria-label=\"再听一次\" title=\"再听一次 (R)\"><i data-icon=\"replay\"></i></button>\n  <button id=\"prev\" aria-label=\"上一步\" title=\"上一步 (←)\"><i data-icon=\"left\"></i><span>上一步</span></button>\n  <button id=\"next\"><span>下一步</span><i data-icon=\"right\"></i></button>\n</div>\n";
    const css = ":root { --bar: clamp(52px, 8.6dvh, 84px); }\n/* Changing the viewport height must never enlarge the playback controls. */\n#lesson.player-fit {\n  --bar: max(42px, 3.8vw);\n  position: relative;\n  isolation: isolate;\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  width: 100vw;\n  height: 100dvh;\n  overflow: hidden;\n  background: var(--cream, #fff9ed);\n}\n#lesson.player-fit > #stage {\n  flex: none;\n  width: min(100%, (100dvh - var(--bar)) * var(--stage-ratio));\n  margin-block: auto;\n}\n#lesson.player-fit > #toolbar {\n  flex: none;\n  width: 100%;\n  font-size: clamp(13px, min(1.22vw, var(--bar) * .27), 42px);\n}\n.player-tools {\n  position:absolute;\n  z-index:4;\n  inset:12px auto auto 0;\n  font:600 clamp(13px,1vw,22px) \"Microsoft YaHei UI\",system-ui,sans-serif;\n  color:#17483c;\n}\n.player-tools[hidden] { display:none; }\n.player-tools summary, .player-tools > div {\n  display:flex;\n  align-items:center;\n  gap:.55em;\n  background:#fffdf4f5;\n  box-shadow:0 3px 16px #12243b26;\n  border-radius:0 1em 1em 0;\n  padding:0 .9em;\n  min-height:2.5em;\n}\n.player-tools summary { cursor:pointer; width:fit-content; list-style:none; }\n.player-tools summary::-webkit-details-marker { display:none; }\n.player-tools summary svg { width:1.25em; height:1.25em; }\n.player-tools[open] summary svg { transform:rotate(180deg); }\n.player-tools > div { position:absolute; top:calc(100% + .45em); width:max-content; max-width:96vw; padding:.42em .75em; }\n.player-tools strong { white-space:nowrap; max-width:37vw; text-overflow:ellipsis; overflow:hidden; }\n.player-tools button { padding:.62em .82em; border-radius:2em; background:#e1efe6; white-space:nowrap; }\n.player-tools button:last-child, .player-tools button:hover { color:white; background:#00695e; }\n.player-tools summary:focus-visible { outline:3px solid #7143e2; outline-offset:-3px; }\n/* Keep the resting tab in the margin above small chapter headings. */\n@media (min-width:1101px) {\n  .player-tools { top:0; font-size:clamp(12px,.91vw,22px); }\n  .player-tools summary { min-height:clamp(22px,1.8vw,52px); border-top-right-radius:0; }\n}\n@media (max-width:1100px) {\n  .player-tools:not([open]) summary:not(:hover,:focus-visible) { padding:0; width:3vw; min-width:19px; justify-content:center; }\n  .player-tools:not([open]) summary:not(:hover,:focus-visible) span { display:none; }\n}\n@media (max-width:620px) { .player-tools strong { display:none; } }\n.player-edges {\n  position: absolute;\n  inset: 0 0 var(--bar);\n  pointer-events: none;\n  z-index: -1;\n  overflow: hidden;\n}\n.player-edges img {\n  display: block;\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n  transform: scale(1.12);\n  filter: blur(2vmin);\n}\n#toolbar {\n  --accent: var(--teal, var(--pine, #245140));\n  --paper: var(--shell, #fff9ed);\n  --pale: color-mix(in srgb, var(--accent) 9%, var(--paper));\n  position: relative;\n  z-index: 5;\n  display: flex;\n  align-items: center;\n  gap: clamp(10px, 2.45vw, 58px);\n  padding: 0 2%;\n  height: var(--bar);\n  background: var(--paper);\n  border-top: 1px solid #23392115;\n  color: var(--ink);\n  font-size: clamp(14px, 1.12vw, 21px);\n  font-weight: 600;\n  white-space: nowrap;\n}\n#toolbar :is(.bar-tools,.bar-position,.bar-steps,.bar-audio) {\n  display: flex;\n  align-items: center;\n  gap: clamp(3px, .5vw, 12px);\n}\n#toolbar button {\n  font: inherit;\n  border-radius: .85em;\n  min-width: 2.7em;\n  min-height: 2.65em;\n  padding: 0 .68em;\n  gap: .4em;\n  line-height: 1.1;\n  touch-action: manipulation;\n  transition: background .14s, scale .14s;\n}\n#toolbar [hidden] { display: none !important; }\n#toolbar svg { width: 1.35em; height: 1.35em; }\n#toolbar #menu { padding-left: .35em; }\n#toolbar .bar-position { flex: 1; gap: .9em; color: #405e54; }\n#toolbar .bar-track { flex: 1; min-width: 0; border-radius: 1em; height: .4em; background: #2339211a; overflow: hidden; }\n#toolbar #meter-fill { background: #df9636; height: 100%; border-radius: inherit; transition: width .32s ease; }\n#toolbar #count { font-variant-numeric: tabular-nums; text-align: right; min-width: 3.5em; }\n#toolbar #skip { min-height: 2.3em; padding: 0 .9em; border-radius: 2em; background: var(--pale); color: var(--accent); }\n#toolbar #skip svg, #toolbar #prev svg { width: 1.1em; height: 1.1em; }\n#toolbar #prev { gap: .18em; }\n#toolbar #replay { color: var(--accent); }\n#toolbar #next {\n  background: var(--accent);\n  color: white;\n  border-radius: 2em;\n  padding: 0 1.25em;\n  margin-bottom: .15em;\n  box-shadow: 0 .18em color-mix(in srgb, var(--accent) 72%, black);\n  font-weight: 700;\n}\n#toolbar #next svg { width: 1em; }\n#toolbar .bar-audio { position: relative; }\n#toolbar #sound[aria-expanded=\"true\"] { background: var(--pale); color: var(--accent); }\n#toolbar #volume-panel {\n  position: absolute;\n  bottom: calc(100% + .85em);\n  left: -.75em;\n  display: flex;\n  align-items: center;\n  gap: .6em;\n  padding: .62em .65em .62em 1.05em;\n  border-radius: 1.1em;\n  background: var(--paper);\n  border: 1px solid #17352d1a;\n  color: var(--accent);\n  box-shadow: 0 .32em 1.6em #152b2938, 0 2px 4px #14232119;\n}\n#toolbar #volume-panel::after {\n  content: '';\n  position: absolute;\n  bottom: -.38em;\n  left: 1.65em;\n  width: .8em;\n  height: .8em;\n  rotate: 45deg;\n  background: inherit;\n}\n#toolbar #volume-panel input {\n  width: clamp(128px, 12vw, 210px);\n  height: 2.5em;\n  margin: 0;\n  font: inherit;\n  cursor: pointer;\n  accent-color: var(--accent);\n  touch-action: none;\n}\n#toolbar #volume-panel input:focus-visible { outline: 3px solid #7143e2; border-radius: .4em; }\n#toolbar .bar-percent { width: 3.15em; text-align: center; font-variant-numeric: tabular-nums; }\n#toolbar #mute { background: var(--pale); font-size: .95em; min-width: 5.35em; min-height: 2.65em; border-radius: 2em; }\n#toolbar #mute svg { width: 1.25em; }\n#toolbar .bar-voices { position:relative; }\n#toolbar #voice { gap:.18em; min-height:2.25em; background:var(--pale); color:var(--accent); border-radius:2em; }\n#toolbar #voice svg { width:1em; height:1em; }\n#toolbar #voice[aria-expanded=true] svg { rotate:180deg; }\n#toolbar #voice-panel {\n  position:absolute; bottom:calc(100% + 1em); left:-4.5em;\n  width:20em; padding:1em; border-radius:1.2em;\n  box-shadow:0 .35em 1.7em #152b2938,0 2px 4px #14232119;\n  background:var(--paper); border:1px solid #17352d1a;\n}\n#toolbar .voice-head { display:flex; align-items:center; justify-content:space-between; font-weight:700; font-size:1.07em; }\n#toolbar .voice-head small { font-weight:500; opacity:.75; }\n#toolbar .voice-options {\n  display:grid; grid-template-columns:auto 1fr 1fr; gap:.45em; margin-top:.65em; align-items:center; text-align:center;\n}\n#toolbar .voice-options > span { opacity:.76; font-size:.9em; }\n#toolbar .voice-options > strong { padding-right:.35em; }\n#toolbar .voice-options button { padding-inline:.4em; background:var(--pale); color:var(--accent); gap:.22em; }\n#toolbar .voice-options button[aria-pressed=true] { background:var(--accent); color:#fff; }\n#toolbar .voice-options button[aria-pressed=false] svg { display:none; }\n#toolbar .voice-options svg { width:1em; height:1em; }\n#toolbar .voice-options button:hover { box-shadow:inset 0 0 0 2px var(--accent); }\n#toolbar .voice-options button:focus-visible { outline:solid 3px #d59527; outline-offset:2px; }\n@media (hover:hover) {\n  #toolbar button:not(:disabled):hover { background: var(--pale); }\n  #toolbar :is(#next,#skip,#mute):hover { filter: brightness(.94); }\n}\n@media (max-width: 1080px), (max-height: 610px) {\n  /* Keep the slider out of the bottom-center caption area on picture-book slides. */\n  #toolbar[data-captions=\"bottom\"] #volume-panel {\n    left: 50%;\n    transform: translateX(-50%);\n    flex-direction: column;\n    gap: .35em;\n    padding: .75em .45em .45em;\n  }\n  #toolbar[data-captions=\"bottom\"] #volume-panel::after { left: calc(50% - .4em); }\n  #toolbar[data-captions=\"bottom\"] .bar-percent { order: -1; }\n  #toolbar[data-captions=\"bottom\"] #volume-panel input {\n    writing-mode: vertical-lr;\n    direction: rtl;\n    width: 2.65em;\n    height: clamp(80px, 23dvh, 150px);\n  }\n}\n@media (max-width: 900px), (max-height: 490px) {\n  #toolbar { gap: 1.35vw; padding: 0 1.65%; }\n  #toolbar #prev span { display: none; }\n  #toolbar #next { padding-inline: 1em; }\n  #toolbar .bar-position { gap: .5em; }\n}\n@media (max-width: 700px) {\n  #toolbar #menu span, #toolbar #chapter { display: none; }\n  #toolbar button { padding-inline: .46em; min-width: 2.4em; }\n}\n@media (max-width: 775px) {\n  #toolbar #chapter { display:none; }\n}\n@media (max-width: 605px) {\n  #toolbar #skip svg { display:none; }\n  #toolbar #skip { padding-inline:.5em; }\n  #toolbar { gap:4px; font-size:13px; }\n}\n@media (max-width: 540px), (max-height: 340px) {\n  #toolbar .bar-track, #toolbar #skip svg, #toolbar #next svg { display: none; }\n  #toolbar .bar-position { justify-content: center; }\n  #toolbar #skip { padding-inline: .5em; }\n  #toolbar { font-size: 13px; gap: 3px; }\n}\n:root:is([data-motion=\"short\"],[data-transition=\"short\"]) #toolbar #meter-fill { transition-duration: .14s; }\n:root:is([data-motion=\"off\"],[data-transition=\"off\"]) #toolbar #meter-fill { transition: none; }\n@media (prefers-reduced-motion: reduce) {\n  #toolbar #meter-fill, #toolbar button { transition: none; }\n}\n";
    const icons = {
        menu: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
        volume: '<path d="M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14"/>',
        mute: '<path d="M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6"/>',
        replay: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/><path fill="currentColor" stroke="none" d="M10 8v8l6-4z"/>',
        left: '<path d="m15 5-7 7 7 7"/>',
        right: '<path d="m9 5 7 7-7 7"/>',
        down: '<path d="m6 9 6 6 6-6"/>',
        skip: '<path d="m5 5 10 7-10 7z" fill="currentColor"/><path d="M19 5v14"/>',
        play: '<path d="M7 4 20 12 7 20z" fill="currentColor"/>',
        full: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
        exit: '<path d="M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6"/>',
        close: '<path d="m5 5 14 14m0-14L5 19"/>',
        check: '<path d="m4 13 5 5L21 6"/>',
        book: '<path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zm0 0v14"/>',
        star: '<path d="m12 2 3 6 7 1-5 5 1.2 7L12 18 5.8 21 7 14 2 9l7-1z" fill="currentColor"/>'
    };

    function icon(name) {
        return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>';
    }

    const storageKey = 'english-lesson-volume-v1';
    let preference = {percent: 85, previous: 85};

    function readVolume() {
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey));
            if (!saved) return;
            const {percent, previous} = saved;
            if (Number.isInteger(percent) && percent >= 0 && percent <= 100 &&
                Number.isInteger(previous) && previous > 0 && previous <= 100) {
                preference = {percent, previous};
            }
        } catch { /* Keep sharing the value in memory if storage is disabled. */
        }
    }

    readVolume();

    // Stored in the same realm as the volume so a collection can also work without storage.
    const voiceKey = 'english-lesson-voice-v1';
    let voicePrefs = {gender: 'female', female: 'sarah', male: 'm3'};

    function readVoice() {
        try {
            const saved = JSON.parse(localStorage.getItem(voiceKey));
            if (['female', 'male'].includes(saved?.gender) &&
                typeof saved.female === 'string' && typeof saved.male === 'string') voicePrefs = saved;
        } catch { /* Use the collection's in-memory preference. */
        }
    }

    readVoice();

    function fitLesson(root, doc, win) {
        const lesson = root.parentElement;
        if (lesson?.id !== 'lesson') return;
        const stage = lesson.querySelector(':scope > #stage');
        if (!stage) return;
        const [w, h = 1] = win.getComputedStyle(stage).aspectRatio.split('/').map(Number);
        const ratio = w / h;
        if (!Number.isFinite(ratio) || ratio <= 0) return;
        lesson.style.setProperty('--stage-ratio', ratio);
        lesson.classList.add('player-fit');

        // Only nonstandard screen shapes need an extension behind the original art.
        const edges = doc.createElement('div');
        edges.className = 'player-edges';
        edges.setAttribute('aria-hidden', 'true');
        lesson.prepend(edges);
        let previous;

        function paintEdges() {
            const surface = stage.querySelector('#scenery > :last-child, #page > :first-child');
            if (stage.offsetWidth >= edges.offsetWidth - 1 && stage.offsetHeight >= edges.offsetHeight - 1) {
                if (previous) edges.replaceChildren();
                previous = null;
                return;
            }
            if (!surface || previous === surface) return;
            previous = surface;
            const image = surface.matches('.backdrop, .book') && surface.querySelector(':scope > img');
            edges.style.background = win.getComputedStyle(surface).background;
            edges.replaceChildren(...(image ? [image.cloneNode()] : []));
        }

        new win.ResizeObserver(paintEdges).observe(edges);
        return paintEdges;
    }

    function mount({
                       root,
                       menu,
                       media,
                       stop,
                       replay,
                       next,
                       back,
                       skip,
                       toggleMenu,
                       onVolume,
                       notify,
                       home,
                       end,
                       voices = [],
                       onVoice = replay
                   }) {
        const doc = root.ownerDocument;
        root.dataset.playerVersion = version;
        const win = doc.defaultView;
        const style = doc.createElement('style');
        style.textContent = css;
        doc.head.append(style);
        root.innerHTML = template;
        const paintEdges = fitLesson(root, doc, win);
        for (const node of root.querySelectorAll('[data-icon]')) node.innerHTML = icon(node.dataset.icon);
        const find = selector => root.querySelector(selector);
        const audioGroup = find('.bar-audio');
        const speaker = find('#sound');
        const panel = find('#volume-panel');
        const slider = find('input[type="range"]');
        const mute = find('#mute');
        const full = find('#full');
        const skipButton = find('#skip');
        const previousButton = find('#prev');
        const nextButton = find('#next');
        const replayButton = find('#replay');
        const voiceGroup = find('.bar-voices');
        const selector = find('#voice');
        const options = find('#voice-panel');
        const slots = [...options.querySelectorAll('[data-slot]')];
        const names = {female: '女声', male: '男声'};
        const pack = gender => voices.filter(v => v.gender === gender);
        const preferred = gender => pack(gender).find(v => v.id === voicePrefs[gender]) || pack(gender)[0];
        const active = () => preferred(voicePrefs.gender) || voices[0];

        function paintVoice() {
            const current = active();
            if (!current) return;
            root.dataset.voice = current.id;
            selector.querySelector('span').textContent = names[current.gender];
            selector.title = names[current.gender] + ' · ' + current.name + '（V 切换男女声）';
            selector.setAttribute('aria-label', '切换发音，当前' + names[current.gender] + ' ' + current.name);
            for (const button of slots) button.setAttribute('aria-pressed', String(button.dataset.role === current.id));
        }

        function selectVoice(v) {
            if (!v) return;
            closePanel();
            voicePrefs = {...voicePrefs, gender: v.gender, [v.gender]: v.id};
            try {
                localStorage.setItem(voiceKey, JSON.stringify(voicePrefs));
            } catch { /* Session only. */
            }
            paintVoice();
            stop();
            if (preference.percent) onVoice();
        }

        function switchGender() {
            selectVoice(preferred(active()?.gender === 'male' ? 'female' : 'male'));
        }

        if (voices.length > 1) {
            voiceGroup.hidden = false;
            for (const button of slots) {
                const [gender, alt] = button.dataset.slot.split('-');
                const v = pack(gender).find(item => !!item.backup === !!alt);
                if (!v) {
                    button.disabled = true;
                    button.textContent = '—';
                    continue;
                }
                button.dataset.role = v.id;
                button.innerHTML = icon('check');
                button.append(doc.createTextNode(v.name));
                button.setAttribute('aria-label', names[gender] + (alt ? '备选 ' : '首选 ') + v.name);
                button.addEventListener('click', event => {
                    selectVoice(v);
                    if (!event.detail) selector.focus();
                });
            }
            paintVoice();
            selector.addEventListener('click', event => {
                if (!options.hidden) return closePanel();
                closePanel();
                options.hidden = false;
                selector.setAttribute('aria-expanded', 'true');
                if (!event.detail) options.querySelector('[aria-pressed=true]')?.focus();
            });
            win.addEventListener('storage', event => {
                if (event.key !== voiceKey) return;
                const before = root.dataset.voice;
                readVoice();
                paintVoice();
                if (before !== root.dataset.voice) stop();
            });
        }

        // Both error events and rejected play promises can fire for one broken clip.
        // Cancel old requests on navigation, and never substitute a different gender.
        let generation = 0;

        function cancelClip() {
            ++generation;
            media.onended = media.onerror = null;
            media.pause();
        }

        function playClip(key, {
            rate = 1, ended = () => {
            }, failed = ended
        } = {}) {
            cancelClip();
            if (!preference.percent) return;
            const chosen = active();
            const candidates = chosen ? [chosen, ...pack(chosen.gender).filter(v => v !== chosen)] : [];

            function attempt() {
                const candidate = candidates.shift();
                if (!candidate) {
                    notify?.('这段录音暂时无法播放，请老师领读。');
                    return failed();
                }
                const src = candidate.clips?.[key];
                if (!src) return attempt();
                const token = ++generation;

                function finish(callback) {
                    if (token !== generation) return;
                    ++generation;
                    media.onended = media.onerror = null;
                    callback();
                }

                function retry(error) {
                    if (error?.name === 'NotAllowedError') {
                        return finish(() => {
                            notify?.('请点击重听播放声音。');
                            failed();
                        });
                    }
                    finish(attempt);
                }

                try {
                    media.src = src;
                    media.playbackRate = rate;
                    media.onended = () => finish(ended);
                    media.onerror = retry;
                    media.play().then(() => {
                        if (token === generation && candidate !== chosen) notify?.('本次使用 ' + candidate.name + ' 朗读');
                    }, retry);
                } catch (error) {
                    retry(error);
                }
            }

            attempt();
        }

        function closePanel() {
            options.hidden = true;
            selector.setAttribute('aria-expanded', 'false');
            panel.hidden = true;
            speaker.setAttribute('aria-expanded', 'false');
        }

        speaker.addEventListener('click', event => {
            if (!panel.hidden) return closePanel();
            closePanel();
            panel.hidden = false;
            speaker.setAttribute('aria-expanded', 'true');
            if (event.detail === 0) slider.focus();
        });

        function dismissOutside(event) {
            if (!audioGroup.contains(event.target) && !voiceGroup.contains(event.target)) closePanel();
        }

        doc.addEventListener('pointerdown', dismissOutside, true);
        doc.addEventListener('focusin', dismissOutside);
        win.addEventListener('blur', closePanel);
        win.addEventListener('pagehide', () => {
            if (voices.length) {
                stop();
                cancelClip();
            }
        });

        let tools, toolsReplay, showWindowTools;

        function applyVolume() {
            const {percent} = preference;
            const level = percent / 100;
            const muted = !percent;
            slider.value = percent;
            slider.setAttribute('aria-valuetext', percent + '%');
            find('.bar-percent').textContent = percent + '%';
            speaker.title = muted ? '音量（已静音）' : '音量 ' + percent + '%';
            speaker.innerHTML = icon(muted ? 'mute' : 'volume');
            mute.querySelector('i').innerHTML = icon(muted ? 'volume' : 'mute');
            mute.querySelector('span').textContent = muted ? '恢复' : '静音';
            mute.setAttribute('aria-label', muted ? '恢复声音' : '静音');
            replayButton.disabled = muted;
            if (toolsReplay) toolsReplay.disabled = muted;
            media.volume = level;
            onVolume?.(level);
            if (muted) stop();
        }

        function setVolume(percent) {
            preference = {percent, previous: percent || preference.previous};
            try {
                localStorage.setItem(storageKey, JSON.stringify(preference));
            } catch { /* Session only. */
            }
            applyVolume();
        }

        slider.addEventListener('input', () => setVolume(Number(slider.value)));
        mute.addEventListener('click', () => {
            if (preference.percent) return setVolume(0);
            setVolume(preference.previous);
            replay();
        });
        win.addEventListener('storage', event => {
            if (event.key !== storageKey) return;
            readVolume();
            if (media.volume !== preference.percent / 100) applyVolume();
        });
        applyVolume();

        // A cooperating course page owns fullscreen so its lesson switcher stays
        // available. Standalone lessons and other hosts still use native fullscreen.
        let hostMode = null;

        function paintFullscreen() {
            const active = !!doc.fullscreenElement || hostMode === 'full';
            const title = active ? '退出全屏' : '全屏';
            full.innerHTML = icon(active ? 'exit' : 'full');
            full.title = title + ' (F)';
            full.setAttribute('aria-label', title);
        }

        doc.addEventListener('fullscreenchange', paintFullscreen);
        // The site and the anthology each provide their own cross-lesson toolbar.
        if (win.parent === win) {
            tools = doc.createElement('details');
            tools.className = 'player-tools';
            tools.innerHTML = '<summary><span>授课工具</span>' + icon('down') + '</summary>' +
                '<div><strong></strong><button type="button">课程目录</button>' +
                '<button type="button">重新播放</button><button type="button">退出全屏</button></div>';
            tools.querySelector('summary').setAttribute('aria-label', '授课工具');
            tools.querySelector('strong').textContent = doc.title;
            root.before(tools);
            const collapse = () => {
                tools.open = false;
            };
            const actions = [toggleMenu, replay, () => {
                if (doc.fullscreenElement) return toggleFullscreen();
                tools.hidden = true;
            }];
            const buttons = tools.querySelectorAll('button');
            toolsReplay = buttons[1];
            toolsReplay.disabled = replayButton.disabled;
            buttons.forEach((button, i) => button.addEventListener('click', () => {
                collapse();
                actions[i]();
            }));
            doc.addEventListener('pointerdown', event => {
                if (!tools.contains(event.target)) collapse();
            });
            const browserFull = win.matchMedia('(display-mode: fullscreen)');

            function syncTools() {
                tools.hidden = !doc.fullscreenElement && !browserFull.matches;
                buttons[2].textContent = doc.fullscreenElement ? '退出全屏' : '收起工具';
                collapse();
            }

            showWindowTools = () => {
                syncTools();
                tools.hidden = false;
                tools.open = true;
            };
            browserFull.addEventListener('change', syncTools);
            doc.addEventListener('fullscreenchange', syncTools);
            syncTools();
        }
        if (win.parent && win.parent !== win) {
            win.addEventListener('message', event => {
                if (event.source !== win.parent || event.data?.type !== 'lesson-player:mode' ||
                    !['inline', 'full'].includes(event.data.mode)) return;
                hostMode = event.data.mode;
                paintFullscreen();
            });
            win.parent.postMessage('lesson-player:ready', '*');
        }

        async function toggleFullscreen() {
            try {
                if (doc.fullscreenElement) await doc.exitFullscreen();
                else if (hostMode) win.parent.postMessage('lesson-player:toggle', '*');
                else await doc.documentElement.requestFullscreen();
            } catch {
                if (!doc.fullscreenElement) showWindowTools?.();
                notify('可从浏览器菜单进入全屏，或按 F11。');
            }
        }

        find('#menu').addEventListener('click', toggleMenu);
        full.addEventListener('click', toggleFullscreen);
        skipButton.addEventListener('click', skip);
        replayButton.addEventListener('click', replay);
        previousButton.addEventListener('click', back);
        nextButton.addEventListener('click', next);

        const commands = {
            ' ': next, arrowright: next, arrowdown: next, pagedown: next,
            arrowleft: back, arrowup: back, pageup: back, home, end,
            m: toggleMenu, r: replay, f: toggleFullscreen
        };
        doc.addEventListener('keydown', event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
            const key = event.key.toLowerCase();
            if (menu.open && key !== 'm') return;
            if (tools?.open && key === 'escape') {
                tools.open = false;
                tools.querySelector('summary').focus();
                return;
            }
            if (key === ' ' && tools?.contains(event.target)) return;
            if (key === 'escape' && (!panel.hidden || !options.hidden)) {
                event.preventDefault();
                const button = options.hidden ? speaker : selector;
                closePanel();
                button.focus();
                return;
            }
            if (key === 'escape' && hostMode === 'full') {
                win.parent.postMessage('lesson-player:exit', '*');
                return;
            }
            if (key === 'v' && !voiceGroup.hidden) {
                event.preventDefault();
                if (!event.repeat) switchGender();
                return;
            }
            if (!options.hidden && key === ' ' && options.contains(event.target)) return;
            if (event.target === slider && /^(arrow|page|home|end)/.test(key)) return;
            // The presenter uses Space to advance, including after Escape restores speaker focus.
            if (key === ' ' && event.target === mute) return;
            const action = event.shiftKey && key === 'arrowright' ? skip : commands[key];
            if (typeof action !== 'function') return;
            event.preventDefault();
            closePanel();
            if (!event.repeat) action();
        });

        function update({index, total, chapter, skipTo, finish, question}) {
            if (tools) tools.open = false;
            paintEdges?.();
            closePanel();
            find('#chapter').textContent = chapter;
            skipButton.hidden = !skipTo;
            if (skipTo) skipButton.title = '跳到“' + skipTo + '” (Shift + →)';
            find('#count').textContent = (index + 1) + ' / ' + total;
            find('#meter-fill').style.width = (index + 1) / total * 100 + '%';
            previousButton.disabled = index === 0;
            const label = finish ? '回到封面' : '下一步';
            nextButton.querySelector('span').textContent = label;
            nextButton.title = question ? '下一步揭晓答案' : label + ' (空格 / →)';
        }

        return {
            update, playClip, cancelClip, get voice() {
                return active()?.id;
            }, get level() {
                return preference.percent / 100;
            }
        };
    }

    // Increase revision when publishing changes within the same lesson API.
    return {api: 1, revision: 6, version, mount, icon};
})();
