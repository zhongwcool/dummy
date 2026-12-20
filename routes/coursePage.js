const {isPublicCode, isValidId, listCourses} = require('../utils/coursesDb');

function escapeHtml(value) {
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

// 标题、简介和目录直接包含在分享页中。课件 HTML 只由受沙箱保护的播放地址提供。
function renderPage(course) {
    const title = course ? escapeHtml(course.title) : '课程暂不可用';
    const description = course ? escapeHtml(course.description) : '';
    return `<!doctype html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · 课程中心</title>
    <meta name="description" content="${description || title}">
    <meta property="og:type" content="article">
    <meta property="og:title" content="${title}">
    <meta property="og:description" content="${description || title}">
    <link href="/css/course-view.css?v=6" rel="stylesheet">
</head>
<body>
<main>
    <nav class="topbar" aria-label="课程导航">
        <a href="/courses">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg>
            课程中心
        </a>
        ${course ? `<button data-copy-course="${course.code}" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 15 6-6m-4-1 3-3a4.25 4.25 0 0 1 6 6l-3 3M7 10l-3 3a4.25 4.25 0 0 0 6 6l3-3"/></svg>
            <span aria-live="polite">复制课程链接</span>
        </button>` : ''}
    </nav>
    <article>
        <header>
            <h1>${title}</h1>
            ${course ? `<div class="meta">共 ${course.lessons.length} 课
                <time datetime="${course.updatedAt.toISOString()}">${course.updatedAt.toLocaleDateString('zh-CN', {
        timeZone: 'Asia/Shanghai', dateStyle: 'long'
    })}更新</time>
            </div>` : ''}
            ${description ? `<p>${description}</p>` : ''}
        </header>
        ${course ? renderLessons(course) : '<p>该课程不存在或尚未发布。<a href="/courses">浏览其他课程</a></p>'}
    </article>
</main>
</body>
</html>`;
}

function renderLessons(course) {
    const items = course.lessons.map((lesson, i) => `
        <li>
            <a href="#${lesson.code}" data-id="${lesson.id}" title="${escapeHtml(lesson.title)}">
                <span class="number">${String(i + 1).padStart(2, '0')}</span>
                <span class="name">${escapeHtml(lesson.title)}</span>
            </a>
            <label class="lesson-check">
                <input type="checkbox" aria-label="第 ${i + 1} 课已完成" autocomplete="off">
            </label>
        </li>`).join('');
    return `<div class="classroom">
        <section id="player" aria-label="授课区" hidden>
            <button id="toolToggle" aria-controls="teachingTools" aria-expanded="false" aria-label="授课工具">
                <span>授课工具</span>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </button>
            <div class="controls" id="teachingTools" hidden>
                <h2 aria-live="polite"><span id="position"></span><span id="lessonTitle"></span></h2>
                <button id="markLesson" aria-pressed="false">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>
                    <span>标为完成</span>
                </button>
                <button id="previous">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>上一课
                </button>
                <button id="next">下一课<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
                <button id="full">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/></svg>
                    <span>全屏授课</span>
                </button>
            </div>
            <p id="progressWarning" role="status" hidden>浏览器无法保存进度，标记仅在当前页面有效。</p>
            <div id="stage"></div>
        </section>
        <nav class="directory" aria-label="课程目录">
            <h2>课程目录 <span id="progress" role="status"></span></h2>
            <ol id="lessons" data-course="${course.id}" data-code="${course.code}">${items}</ol>
            <p id="progressNote">进度仅保存在此浏览器</p>
        </nav>
    </div>
    <template id="lessonFrame">
        <iframe sandbox="allow-scripts" allow="fullscreen *" referrerpolicy="no-referrer"></iframe>
    </template>
    <script type="module" src="/js/course-view.js?v=5"></script>`;
}

module.exports = async function coursePage(req, res, next) {
    try {
        const {id} = req.params;
        const [course] = isValidId(id) || isPublicCode(id) ? await listCourses({id}) : [];
        res.set('Cache-Control', 'no-store');
        if (course && id !== course.code) return res.redirect(302, '/courses/' + course.code);
        res.status(course ? 200 : 404).send(renderPage(course));
    } catch (error) {
        next(error);
    }
};
