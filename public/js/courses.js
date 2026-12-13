import {courseProgress, onProgressChange} from './course-progress.js?v=1';

const byId = id => document.getElementById(id);

function renderCatalog(courses) {
    if (!courses.length) {
        byId('status').textContent = '暂时没有已发布的课程。';
        return;
    }
    const cards = courses.map(course => {
        const link = document.createElement('a');
        link.href = '/courses/' + course.code;
        link.innerHTML = `
            <span class="book">
                <svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor"
                     stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 6Q7.5 3 2 5v14q5.5-2 10 1 4.5-3 10-1V5q-5.5-2-10 1v14Z"/>
                    <path d="m6 9 3 2-3 2z"/>
                </svg>
            </span>
            <h2></h2><p></p>
            <div><small></small><strong></strong></div>`;
        link.querySelector('h2').textContent = course.title;
        link.querySelector('p').textContent = course.description;
        byId('catalog').append(link);
        const ids = course.lessons.map(lesson => lesson.id);
        return () => {
            const count = courseProgress(course.id, ids).completed.size;
            const finished = count === ids.length;
            link.querySelector('small').textContent = count ? `已完成 ${count} / ${ids.length} 课` : `共 ${ids.length} 课`;
            link.querySelector('strong').textContent = finished ? '复习课程 →' : count ? '继续上课 →' : '进入课程 →';
        };
    });
    const update = () => cards.forEach(render => render());
    update();
    onProgressChange(update);
}

async function load() {
    try {
        const response = await fetch('/api/courses');
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || '课程加载失败');
        byId('status').textContent = '';
        renderCatalog(data.courses);
    } catch (error) {
        byId('status').textContent = error.message;
        byId('status').classList.add('error');
    }
}

load();
