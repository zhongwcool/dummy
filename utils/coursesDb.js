const crypto = require('crypto');
const db = require('./db');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const CODE = /^[2-9a-hj-km-np-z]{8}$/;
const isValidId = value => typeof value === 'string' && UUID.test(value);
const isPublicCode = value => typeof value === 'string' && CODE.test(value);

function randomCode() {
    return Array.from({length: 8}, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
}

// 已有课程和课件补上短码。公开地址用短码，内部仍用 UUID。
let codesReady;

function ensurePublicCodes() {
    if (!codesReady) {
        codesReady = Promise.all([assignCodes('courses'), assignCodes('courseware')]).catch(error => {
            codesReady = null;
            throw error;
        });
    }
    return codesReady;
}

async function assignCodes(table) {
    const missing = await db.query(`SELECT id FROM ${table} WHERE code IS NULL`);
    for (const row of missing.rows) {
        for (let attempt = 0; attempt < 8; attempt++) {
            try {
                const updated = await db.query(
                    `UPDATE ${table} SET code = $2 WHERE id = $1 AND code IS NULL`,
                    [row.id, randomCode()]
                );
                if (updated.rowCount) break;
                const current = await db.query(`SELECT code FROM ${table} WHERE id = $1`, [row.id]);
                if (current.rows[0]?.code) break;
            } catch (error) {
                if (error.code !== '23505' || attempt === 7) throw error;
            }
        }
    }
}

const coursewareFields = `id, code, title, original_name AS "originalName", revision,
                          metadata->>'cover' AS cover, metadata->>'hero' AS hero,
                          metadata->>'subtitle' AS subtitle, metadata->>'description' AS description,
                          metadata->'pageCount' AS "pageCount",
                          octet_length(html) AS size, uploaded_at AS "uploadedAt"`;

async function listCourseware() {
    const result = await db.query(`SELECT ${coursewareFields} FROM courseware ORDER BY uploaded_at DESC`);
    return result.rows;
}

async function addCourseware({title, originalName, html}) {
    await ensurePublicCodes();
    for (let attempt = 0; attempt < 8; attempt++) {
        try {
            const result = await db.query(`
                INSERT INTO courseware (title, original_name, html, code)
                VALUES ($1, $2, $3, $4)
                    RETURNING ${coursewareFields}
            `, [title, originalName, html, randomCode()]);
            return result.rows[0];
        } catch (error) {
            if (error.code !== '23505' || attempt === 7) throw error;
        }
    }
}

// 原位更新，课程引用、排序及已发布课程列表保持不变。只改标题时无需读写 HTML，只替换文件时保留原名称。
async function updateCourseware(id, title, file, metadata = {}) {
    const result = await db.query(`
        UPDATE courseware
        SET title = COALESCE($2, title),
            original_name = COALESCE($3, original_name),
            html = COALESCE($4, html),
            metadata = metadata || $5::jsonb,
            revision = revision + CASE WHEN $4 IS NULL THEN 0 ELSE 1 END,
            uploaded_at = CASE WHEN $3 IS NULL THEN uploaded_at ELSE NOW() END
        WHERE id = $1 RETURNING ${coursewareFields}
    `, [id, title ?? null, file?.originalName ?? null, file?.html ?? null, metadata]);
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
    await ensurePublicCodes();
    const result = await db.query(`
        SELECT w.html FROM course_lessons l
        JOIN courses c ON c.id = l.course_id
        JOIN courseware w ON w.id = l.courseware_id
        WHERE c.published AND (c.id::text = $1 OR c.code = $1) AND (w.id::text = $2 OR w.code = $2)
    `, [String(courseId).toLowerCase(), String(coursewareId).toLowerCase()]);
    return result.rows[0]?.html;
}

async function listCourses({includeDrafts = false, id = null} = {}, client = db) {
    await ensurePublicCodes();
    const key = id == null ? null : String(id).toLowerCase();
    const result = await client.query(`
        SELECT c.id, c.code, c.title, c.description, c.published, c.updated_at AS "updatedAt",
               c.metadata->>'subject' AS subject, c.metadata->>'stage' AS stage,
               c.metadata->>'cover' AS cover, count(w.id)::int AS "lessonCount",
               COALESCE(json_agg(json_build_object(
                   'id', w.id, 'code', w.code, 'title', w.title, 'revision', w.revision,
                   'sizeBytes', octet_length(w.html), 'format', 'interactive-html',
                   'subtitle', w.metadata->>'subtitle', 'description', w.metadata->>'description',
                   'cover', w.metadata->>'cover', 'hero', w.metadata->>'hero',
                   'pageCount', w.metadata->'pageCount'
               ) ORDER BY l.position)
                        FILTER (WHERE w.id IS NOT NULL), '[]') AS lessons
        FROM courses c
        LEFT JOIN course_lessons l ON l.course_id = c.id
        LEFT JOIN courseware w ON w.id = l.courseware_id
        WHERE (c.published OR $1) AND ($2::text IS NULL OR c.id::text = $2 OR c.code = $2)
        GROUP BY c.id ORDER BY c.updated_at DESC
    `, [includeDrafts, key]);
    return result.rows;
}

async function saveCourse(id, {title, description, published, coursewareIds, updatedAt, metadata = {}}) {
    await ensurePublicCodes();
    return db.withTransaction(async (client) => {
        const fields = [title, description, published];
        if (id) {
            const result = await client.query(`
                UPDATE courses SET title = $1, description = $2, published = $3, updated_at = NOW(),
                    metadata = metadata || $6::jsonb
                WHERE id = $4 AND ($5::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $5)
            `, [...fields, id, updatedAt, metadata]);
            if (!result.rowCount) {
                if (updatedAt && (await client.query('SELECT 1 FROM courses WHERE id = $1', [id])).rowCount) {
                    throw Object.assign(new Error('课程已在其他页面修改，请刷新后重试'), {code: 'COURSE_CHANGED'});
                }
                return null;
            }
            await client.query('DELETE FROM course_lessons WHERE course_id = $1', [id]);
        } else {
            let created = false;
            for (let attempt = 0; attempt < 8 && !created; attempt++) {
                try {
                    await client.query('SAVEPOINT course_code');
                    const result = await client.query(`
                        INSERT INTO courses (title, description, published, code, metadata)
                        VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id
                    `, [...fields, randomCode(), metadata]);
                    await client.query('RELEASE SAVEPOINT course_code');
                    id = result.rows[0].id;
                    created = true;
                } catch (error) {
                    await client.query('ROLLBACK TO SAVEPOINT course_code');
                    if (error.code !== '23505' || attempt === 7) throw error;
                }
            }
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
    listCourses, saveCourse, deleteCourse, isValidId, isPublicCode
};
