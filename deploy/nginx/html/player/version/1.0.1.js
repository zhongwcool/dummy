// The collection mounts this player in each lesson's own document.
window.LessonPlayer = (() => {
    const version = '1.0.1';
    const template = "<div class=\"bar-tools\">\n  <button id=\"menu\" aria-label=\"打开课程目录\" title=\"课程目录 (M)\">\n    <i data-icon=\"menu\"></i><span>目录</span>\n  </button>\n  <div class=\"bar-audio\">\n    <button id=\"sound\" aria-label=\"调节音量\" aria-expanded=\"false\" aria-controls=\"volume-panel\"></button>\n    <div id=\"volume-panel\" role=\"group\" aria-label=\"音量设置\" hidden>\n      <input type=\"range\" aria-label=\"课件音量\" min=\"0\" max=\"100\" step=\"1\">\n      <span class=\"bar-percent\" aria-hidden=\"true\"></span>\n      <button id=\"mute\"><i></i><span></span></button>\n    </div>\n  </div>\n  <button id=\"full\" aria-label=\"全屏\" title=\"全屏 (F)\"><i data-icon=\"full\"></i></button>\n</div>\n<div class=\"bar-position\">\n  <span id=\"chapter\"></span>\n  <button id=\"skip\" aria-keyshortcuts=\"Shift+ArrowRight\" hidden>跳过本环节<i data-icon=\"skip\"></i></button>\n  <div class=\"bar-track\" aria-hidden=\"true\"><div id=\"meter-fill\"></div></div>\n  <span id=\"count\"></span>\n</div>\n<div class=\"bar-steps\">\n  <button id=\"replay\" aria-label=\"再听一次\" title=\"再听一次 (R)\"><i data-icon=\"replay\"></i></button>\n  <button id=\"prev\" aria-label=\"上一步\" title=\"上一步 (←)\"><i data-icon=\"left\"></i><span>上一步</span></button>\n  <button id=\"next\"><span>下一步</span><i data-icon=\"right\"></i></button>\n</div>\n";
    const css = ":root { --bar: clamp(52px, 8.6dvh, 84px); }\n#toolbar {\n  --accent: var(--teal, var(--pine, #245140));\n  --paper: var(--shell, #fff9ed);\n  --pale: color-mix(in srgb, var(--accent) 9%, var(--paper));\n  position: relative;\n  z-index: 5;\n  display: flex;\n  align-items: center;\n  gap: clamp(10px, 2.45vw, 58px);\n  padding: 0 2%;\n  height: var(--bar);\n  background: var(--paper);\n  border-top: 1px solid #23392115;\n  color: var(--ink);\n  font-size: clamp(14px, 1.12vw, 21px);\n  font-weight: 600;\n  white-space: nowrap;\n}\n#toolbar :is(.bar-tools,.bar-position,.bar-steps,.bar-audio) {\n  display: flex;\n  align-items: center;\n  gap: clamp(3px, .5vw, 12px);\n}\n#toolbar button {\n  font: inherit;\n  border-radius: .85em;\n  min-width: 2.7em;\n  min-height: 2.65em;\n  padding: 0 .68em;\n  gap: .4em;\n  line-height: 1.1;\n  touch-action: manipulation;\n  transition: background .14s, scale .14s;\n}\n#toolbar [hidden] { display: none !important; }\n#toolbar svg { width: 1.35em; height: 1.35em; }\n#toolbar #menu { padding-left: .35em; }\n#toolbar .bar-position { flex: 1; gap: .9em; color: #405e54; }\n#toolbar .bar-track { flex: 1; min-width: 0; border-radius: 1em; height: .4em; background: #2339211a; overflow: hidden; }\n#toolbar #meter-fill { background: #df9636; height: 100%; border-radius: inherit; transition: width .32s ease; }\n#toolbar #count { font-variant-numeric: tabular-nums; text-align: right; min-width: 3.5em; }\n#toolbar #skip { min-height: 2.3em; padding: 0 .9em; border-radius: 2em; background: var(--pale); color: var(--accent); }\n#toolbar #skip svg, #toolbar #prev svg { width: 1.1em; height: 1.1em; }\n#toolbar #prev { gap: .18em; }\n#toolbar #replay { color: var(--accent); }\n#toolbar #next {\n  background: var(--accent);\n  color: white;\n  border-radius: 2em;\n  padding: 0 1.25em;\n  margin-bottom: .15em;\n  box-shadow: 0 .18em color-mix(in srgb, var(--accent) 72%, black);\n  font-weight: 700;\n}\n#toolbar #next svg { width: 1em; }\n#toolbar .bar-audio { position: relative; }\n#toolbar #sound[aria-expanded=\"true\"] { background: var(--pale); color: var(--accent); }\n#toolbar #volume-panel {\n  position: absolute;\n  bottom: calc(100% + .85em);\n  left: -.75em;\n  display: flex;\n  align-items: center;\n  gap: .6em;\n  padding: .62em .65em .62em 1.05em;\n  border-radius: 1.1em;\n  background: var(--paper);\n  border: 1px solid #17352d1a;\n  color: var(--accent);\n  box-shadow: 0 .32em 1.6em #152b2938, 0 2px 4px #14232119;\n}\n#toolbar #volume-panel::after {\n  content: '';\n  position: absolute;\n  bottom: -.38em;\n  left: 1.65em;\n  width: .8em;\n  height: .8em;\n  rotate: 45deg;\n  background: inherit;\n}\n#toolbar #volume-panel input {\n  width: clamp(128px, 12vw, 210px);\n  height: 2.5em;\n  margin: 0;\n  font: inherit;\n  cursor: pointer;\n  accent-color: var(--accent);\n  touch-action: none;\n}\n#toolbar #volume-panel input:focus-visible { outline: 3px solid #7143e2; border-radius: .4em; }\n#toolbar .bar-percent { width: 3.15em; text-align: center; font-variant-numeric: tabular-nums; }\n#toolbar #mute { background: var(--pale); font-size: .95em; min-width: 5.35em; min-height: 2.65em; border-radius: 2em; }\n#toolbar #mute svg { width: 1.25em; }\n@media (hover:hover) {\n  #toolbar button:not(:disabled):hover { background: var(--pale); }\n  #toolbar :is(#next,#skip,#mute):hover { filter: brightness(.94); }\n}\n@media (max-width: 1080px), (max-height: 610px) {\n  /* Keep the slider out of the bottom-center caption area on picture-book slides. */\n  #toolbar[data-captions=\"bottom\"] #volume-panel {\n    left: 50%;\n    transform: translateX(-50%);\n    flex-direction: column;\n    gap: .35em;\n    padding: .75em .45em .45em;\n  }\n  #toolbar[data-captions=\"bottom\"] #volume-panel::after { left: calc(50% - .4em); }\n  #toolbar[data-captions=\"bottom\"] .bar-percent { order: -1; }\n  #toolbar[data-captions=\"bottom\"] #volume-panel input {\n    writing-mode: vertical-lr;\n    direction: rtl;\n    width: 2.65em;\n    height: clamp(80px, 23dvh, 150px);\n  }\n}\n@media (max-width: 900px), (max-height: 490px) {\n  #toolbar { gap: 1.35vw; padding: 0 1.65%; }\n  #toolbar #prev span { display: none; }\n  #toolbar #next { padding-inline: 1em; }\n  #toolbar .bar-position { gap: .5em; }\n}\n@media (max-width: 700px) {\n  #toolbar #menu span, #toolbar #chapter { display: none; }\n  #toolbar button { padding-inline: .46em; min-width: 2.4em; }\n}\n@media (max-width: 540px), (max-height: 340px) {\n  #toolbar .bar-track, #toolbar #skip svg, #toolbar #next svg { display: none; }\n  #toolbar .bar-position { justify-content: center; }\n  #toolbar #skip { padding-inline: .5em; }\n  #toolbar { font-size: 13px; gap: 3px; }\n}\n:root:is([data-motion=\"short\"],[data-transition=\"short\"]) #toolbar #meter-fill { transition-duration: .14s; }\n:root:is([data-motion=\"off\"],[data-transition=\"off\"]) #toolbar #meter-fill { transition: none; }\n@media (prefers-reduced-motion: reduce) {\n  #toolbar #meter-fill, #toolbar button { transition: none; }\n}\n";
    const icons = {
        menu: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
        volume: '<path d="M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14"/>',
        mute: '<path d="M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6"/>',
        replay: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/><path fill="currentColor" stroke="none" d="M10 8v8l6-4z"/>',
        left: '<path d="m15 5-7 7 7 7"/>',
        right: '<path d="m9 5 7 7-7 7"/>',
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

    function mount({root, menu, media, stop, replay, next, back, skip, toggleMenu, onVolume, notify, home, end}) {
        const doc = root.ownerDocument;
        root.dataset.playerVersion = version;
        const win = doc.defaultView;
        const style = doc.createElement('style');
        style.textContent = css;
        doc.head.append(style);
        root.innerHTML = template;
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

        function closePanel() {
            if (panel.hidden) return;
            panel.hidden = true;
            speaker.setAttribute('aria-expanded', 'false');
        }

        speaker.addEventListener('click', event => {
            if (!panel.hidden) return closePanel();
            panel.hidden = false;
            speaker.setAttribute('aria-expanded', 'true');
            if (event.detail === 0) slider.focus();
        });

        function dismissOutside(event) {
            if (!audioGroup.contains(event.target)) closePanel();
        }

        doc.addEventListener('pointerdown', dismissOutside, true);
        doc.addEventListener('focusin', dismissOutside);
        win.addEventListener('blur', closePanel);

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

        async function toggleFullscreen() {
            try {
                if (doc.fullscreenElement) await doc.exitFullscreen();
                else await doc.documentElement.requestFullscreen();
            } catch {
                notify('可从浏览器菜单进入全屏，或按 F11。');
            }
        }

        doc.addEventListener('fullscreenchange', () => {
            const active = !!doc.fullscreenElement;
            const title = active ? '退出全屏' : '全屏';
            full.innerHTML = icon(active ? 'exit' : 'full');
            full.title = title + ' (F)';
            full.setAttribute('aria-label', title);
        });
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
            if (key === 'escape' && !panel.hidden) {
                event.preventDefault();
                closePanel();
                speaker.focus();
                return;
            }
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
            update, get level() {
                return preference.percent / 100;
            }
        };
    }

    // Increase revision when publishing changes within the same lesson API.
    return {api: 1, revision: 2, version, mount, icon};
})();
