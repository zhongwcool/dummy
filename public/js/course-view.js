import {enableCourseLinks} from './course-links.js?v=1';
import {courseProgress, onProgressChange} from './course-progress.js?v=1';

const $ = id => document.getElementById(id);
const player = $('player');
const list = $('lessons');
const links = [...list.querySelectorAll('a')];
const ids = links.map(link => link.dataset.id);
const codes = links.map(link => link.hash.slice(1));
const checks = [...list.querySelectorAll('input')];
const progress = courseProgress(list.dataset.course, ids);
const markLesson = $('markLesson');
const share = document.querySelector('[data-copy-course]');
const full = $('full');
const tools = $('teachingTools');
const toolShelf = $('toolShelf');
const frameElement = () => $('stage').firstElementChild;
let current = -1;

enableCourseLinks(document.querySelector('.topbar'));
share.hidden = false;
player.hidden = false;

function bindToolShelf(edge, bar) {
    const doc = edge.ownerDocument;
    const win = doc.defaultView;
    let timer;
    let hovering = false;
    const close = () => {
        win.clearTimeout(timer);
        bar.hidden = true;
    };
    const open = () => {
        win.clearTimeout(timer);
        bar.hidden = false;
    };
    const leave = () => {
        if (!hovering && !edge.querySelector(':focus-visible') && !edge.matches(':focus-visible')) close();
    };
    edge.addEventListener('pointerenter', event => {
        if (event.pointerType === 'touch') return;
        hovering = true;
        open();
    });
    edge.addEventListener('pointerleave', event => {
        if (event.pointerType === 'touch') return;
        hovering = false;
        timer = win.setTimeout(leave, 140);
    });
    edge.addEventListener('pointerdown', event => {
        if (event.pointerType !== 'touch') return;
        open();
        timer = win.setTimeout(close, 4500);
    });
    edge.addEventListener('focusin', event => {
        if (event.target.matches(':focus-visible')) open();
    });
    edge.addEventListener('focusout', () => win.setTimeout(leave, 0));
    doc.addEventListener('pointerdown', event => {
        if (!edge.contains(event.target)) close();
    }, true);
    win.addEventListener('blur', () => {
        hovering = false;
        close();
    });
    return close;
}

const closeTools = bindToolShelf(toolShelf, tools);

function renderMark() {
    const done = progress.completed.has(ids[current]);
    markLesson.setAttribute('aria-pressed', String(done));
    markLesson.querySelector('span').textContent = done ? '已完成' : '标为完成';
    markLesson.title = done ? '取消本课完成标记' : '将本课标为完成';
}

function renderProgress() {
    checks.forEach((check, i) => {
        check.checked = progress.completed.has(ids[i]);
        check.parentElement.title = check.checked ? '取消完成标记' : '标为完成';
    });
    const count = progress.completed.size;
    $('progress').textContent = count === ids.length ? '全部完成' : `已完成 ${count} / ${ids.length}`;
    $('progressNote').hidden = !progress.persistent;
    $('progressWarning').hidden = progress.persistent;
    renderMark();
}

function mark(index, done) {
    progress.mark(ids[index], done);
    renderProgress();
}

checks.forEach((check, i) => {
    check.onchange = () => mark(i, check.checked);
});
markLesson.onclick = () => mark(current, !progress.completed.has(ids[current]));
onProgressChange(() => {
    progress.refresh();
    renderProgress();
});

function requestedIndex() {
    const hash = location.hash.slice(1);
    if (!hash) return -1;
    const byCode = codes.indexOf(hash);
    if (byCode !== -1) return byCode;
    return ids.indexOf(hash);
}

function showLesson() {
    const matched = requestedIndex();
    const index = matched === -1 ? progress.startIndex() : matched;
    const visibleHash = matched === -1 ? '' : '#' + codes[index];
    const nextUrl = '/courses/' + list.dataset.code + visibleHash;
    if (location.pathname + location.hash !== nextUrl) history.replaceState(null, '', nextUrl);
    if (current === index) return;
    const link = links[index];
    const title = link.querySelector('.name').textContent;
    links[current]?.removeAttribute('aria-current');
    link.setAttribute('aria-current', 'step');
    $('position').textContent = `第 ${index + 1} 课`;
    $('lessonTitle').textContent = title;
    $('lessonTitle').title = title;
    $('previous').disabled = index === 0;
    $('next').disabled = index === links.length - 1;

    // 换课时只创建当前课件的隔离窗口，避免 iframe 导航重复占用浏览器历史。
    const frame = $('lessonFrame').content.firstElementChild.cloneNode();
    frame.addEventListener('load', () => {
        syncPresentation();
        if (current === index && document.body.classList.contains('presenting')) {
            closeTools();
            frame.focus({preventScroll: true});
        }
    });
    frame.title = title;
    frame.src = `/api/courses/${list.dataset.course}/lessons/${ids[index]}`;
    $('stage').replaceChildren(frame);
    current = index;
    renderMark();

    const row = link.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (row.top < box.top || row.bottom > box.bottom) {
        list.scrollTop += row.top - box.top - (box.height - row.height) / 2;
    }
}

function focusPlayer() {
    const rect = player.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight / 2 || rect.bottom > window.innerHeight) {
        player.scrollIntoView({block: 'start'});
    }
}

$('previous').onclick = () => links[current - 1].click();
$('next').onclick = () => links[current + 1].click();
list.addEventListener('click', event => {
    if (event.target.closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey) focusPlayer();
});
window.addEventListener('hashchange', showLesson);
showLesson();
renderProgress();
if (location.hash || current > 0) focusPlayer();

function syncPresentation() {
    // The isolated frame has an opaque origin. Share only the display mode.
    frameElement()?.contentWindow?.postMessage({
        type: 'lesson-player:mode',
        mode: document.body.classList.contains('presenting') ? 'full' : 'inline'
    }, '*');
}

function setPresentation(active) {
    document.body.classList.toggle('presenting', active);
    full.querySelector('span').textContent = active ? '退出全屏' : '全屏授课';
    closeTools();
    syncPresentation();
    frameElement()?.focus({preventScroll: true});
}

async function togglePresentation() {
    if (document.fullscreenElement === player) return document.exitFullscreen();
    if (document.body.classList.contains('presenting')) return setPresentation(false);
    if (document.fullscreenEnabled) {
        try {
            await player.requestFullscreen();
            return;
        } catch {
            // 不支持原生全屏时，授课区仍可铺满浏览器视口。
        }
    }
    setPresentation(true);
}

full.onclick = togglePresentation;
window.addEventListener('message', event => {
    if (!event.source || event.source !== frameElement()?.contentWindow) return;
    if (event.data === 'lesson-player:ready') syncPresentation();
    if (event.data === 'lesson-player:toggle' && navigator.userActivation?.isActive) {
        togglePresentation();
    }
    if (event.data === 'lesson-player:exit' && !document.fullscreenElement &&
        document.body.classList.contains('presenting')) setPresentation(false);
});
document.addEventListener('fullscreenchange', () => {
    setPresentation(document.fullscreenElement === player);
});
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!tools.hidden) {
        closeTools();
        frameElement()?.focus({preventScroll: true});
    } else if (!document.fullscreenElement && document.body.classList.contains('presenting')) {
        setPresentation(false);
    }
});
