const {test, beforeEach, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const {courseProgress} = require('../public/js/course-progress.js');

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

beforeEach(() => {
    const values = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => values.set(key, value),
            removeItem: key => values.delete(key)
        }
    });
});

afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
});

test('按当前目录顺序继续第一节未完成课，指定课时优先', () => {
    const ids = ['a', 'b', 'c'];
    const course = courseProgress('english', ids);
    assert.equal(course.startIndex(), 0);
    course.mark('c', true);
    course.mark('a', true);
    const resumed = courseProgress('english', ids);
    assert.equal(resumed.startIndex(), 1);
    assert.equal(resumed.startIndex('c'), 2);
    assert.equal(resumed.startIndex('missing'), 1);
    resumed.mark('b', true);
    assert.equal(resumed.startIndex(), 0);
    resumed.mark('a', false);
    assert.deepEqual([...courseProgress('english', ids).completed], ['b', 'c']);
});

test('目录增删和排序后保留对应进度，同一课件在不同课程独立记录', () => {
    const first = courseProgress('english', ['a', 'b', 'c']);
    first.mark('c', true);
    first.mark('a', true);
    const changed = courseProgress('english', ['c', 'd', 'b']);
    assert.equal(changed.startIndex(), 1);
    assert.deepEqual([...changed.completed], ['c']);
    assert.equal(courseProgress('math', ['c']).completed.size, 0);
    changed.mark('b', true);
    first.refresh();
    assert.equal(first.completed.size, 3);
});

test('存储不可用或写入失败时，标记及撤销在当前页面仍有效', () => {
    for (const method of ['setItem', 'getItem']) {
        localStorage[method] = () => {
            throw new Error('Storage unavailable');
        };
        const course = courseProgress('english', ['a', 'b']);
        course.mark('a', true);
        course.refresh();
        assert.equal(course.persistent, false);
        assert.equal(course.startIndex(), 1);
        course.mark('a', false);
        assert.equal(course.completed.size, 0);
    }
});
