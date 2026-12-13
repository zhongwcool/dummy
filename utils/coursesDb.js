const db = require('./db');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isValidId = value => typeof value === 'string' && UUID.test(value);

const coursewareFields = `id, title, original_name AS "originalName",
                          octet_length(html) AS size, uploaded_at AS "uploadedAt"`;

async function listCourseware() {
    const result = await db.query(`SELECT ${coursewareFields} FROM courseware ORDER BY uploaded_at DESC`);
    return result.rows;
}

async function addCourseware({title, originalName, html}) {
    const result = await db.query(`
        INSERT INTO courseware (title, original_name, html) VALUES ($1, $2, $3)
        RETURNING ${coursewareFields}
    `, [title, originalName, html]);
    return result.rows[0];
}

// 原位更新，课程引用及排序保持不变。只改标题时无需读写 HTML。
async function updateCourseware(id, title, file) {
    const result = await db.query(`
        UPDATE courseware SET title = $2, original_name = COALESCE($3, original_name),
            html = COALESCE($4, html), uploaded_at = CASE WHEN $3 IS NULL THEN uploaded_at ELSE NOW() END
        WHERE id = $1 RETURNING ${coursewareFields}
    `, [id, title, file?.originalName, file?.html]);
    return result.rows[0];
}

async function deleteCourseware(id) {
    const result = await db.query('DELETE FROM courseware WHERE id = $1', [id]);
    return result.rowCount > 0;
}

async function getPreviewHtml(id) {
    const result = await db.query('SELECT html FROM courseware WHERE id = $1', [id]);
    return result.rows[0]?.html;
}

// 公开播放必须同时匹配已发布的课程和该课程的目录项。
async function getLessonHtml(courseId, coursewareId) {
    const result = await db.query(`
        SELECT w.html FROM course_lessons l
        JOIN courses c ON c.id = l.course_id
        JOIN courseware w ON w.id = l.courseware_id
        WHERE c.published AND c.id = $1 AND w.id = $2
    `, [courseId, coursewareId]);
    return result.rows[0]?.html;
}

async function listCourses({includeDrafts = false, id = null} = {}, client = db) {
    const result = await client.query(`
        SELECT c.id, c.title, c.description, c.published, c.updated_at AS "updatedAt",
               COALESCE(json_agg(json_build_object('id', w.id, 'title', w.title) ORDER BY l.position)
                        FILTER (WHERE w.id IS NOT NULL), '[]') AS lessons
        FROM courses c
        LEFT JOIN course_lessons l ON l.course_id = c.id
        LEFT JOIN courseware w ON w.id = l.courseware_id
        WHERE (c.published OR $1) AND ($2::uuid IS NULL OR c.id = $2)
        GROUP BY c.id ORDER BY c.updated_at DESC
    `, [includeDrafts, id]);
    return result.rows;
}

async function saveCourse(id, {title, description, published, coursewareIds, updatedAt}) {
    return db.withTransaction(async (client) => {
        const fields = [title, description, published];
        if (id) {
            const result = await client.query(`
                UPDATE courses SET title = $1, description = $2, published = $3, updated_at = NOW()
                WHERE id = $4 AND ($5::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $5)
            `, [...fields, id, updatedAt]);
            if (!result.rowCount) {
                if (updatedAt && (await client.query('SELECT 1 FROM courses WHERE id = $1', [id])).rowCount) {
                    throw Object.assign(new Error('课程已在其他页面修改，请刷新后重试'), {code: 'COURSE_CHANGED'});
                }
                return null;
            }
            await client.query('DELETE FROM course_lessons WHERE course_id = $1', [id]);
        } else {
            const result = await client.query(`
                INSERT INTO courses (title, description, published) VALUES ($1, $2, $3) RETURNING id
            `, fields);
            id = result.rows[0].id;
        }

        // 顺序和课程信息一起提交。课件被并发删除时，外键会使整次修改回滚。
        await client.query(`
            INSERT INTO course_lessons (course_id, courseware_id, position)
            SELECT $1, item, ord FROM unnest($2::uuid[]) WITH ORDINALITY AS items(item, ord)
        `, [id, coursewareIds]);
        const [course] = await listCourses({includeDrafts: true, id}, client);
        return course;
    });
}

async function deleteCourse(id) {
    const result = await db.query('DELETE FROM courses WHERE id = $1', [id]);
    return result.rowCount > 0;
}

module.exports = {
    listCourseware, addCourseware, updateCourseware, deleteCourseware, getPreviewHtml, getLessonHtml,
    listCourses, saveCourse, deleteCourse, isValidId
};
