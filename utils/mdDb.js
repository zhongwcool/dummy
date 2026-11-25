const {getDb, nowIso} = require('./db');

function mapRow(row) {
    if (!row) return null;
    return {
        filename: row.filename,
        originalName: row.original_name || row.filename,
        title: row.title || '',
        size: Number(row.size) || 0,
        uploadedAt: row.uploaded_at
    };
}

function upsertFile({filename, originalName, title, size, uploadedAt}) {
    const db = getDb();
    db.prepare(`
        INSERT INTO md_files (filename, original_name, title, size, uploaded_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(filename) DO UPDATE SET
            original_name = excluded.original_name,
            title = excluded.title,
            size = excluded.size,
            uploaded_at = excluded.uploaded_at
    `).run(
        filename,
        originalName || filename,
        title || '',
        Number(size) || 0,
        uploadedAt || nowIso()
    );
    return getFile(filename);
}

function getFile(filename) {
    const db = getDb();
    const row = db.prepare(`
        SELECT filename, original_name, title, size, uploaded_at
        FROM md_files
        WHERE filename = ?
    `).get(filename);
    return mapRow(row);
}

function getAllFiles() {
    const db = getDb();
    const rows = db.prepare(`
        SELECT filename, original_name, title, size, uploaded_at
        FROM md_files
        ORDER BY uploaded_at DESC
    `).all();
    return rows.map(mapRow);
}

function deleteFile(filename) {
    const db = getDb();
    db.prepare('DELETE FROM md_files WHERE filename = ?').run(filename);
}

module.exports = {
    upsertFile,
    getFile,
    getAllFiles,
    deleteFile
};
