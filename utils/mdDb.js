const {query, nowIso, toIsoString} = require('./db');

function mapRow(row) {
    if (!row) {
        return null;
    }
    return {
        filename: row.filename,
        originalName: row.original_name || row.filename,
        title: row.title || '',
        size: Number(row.size) || 0,
        uploadedAt: toIsoString(row.uploaded_at)
    };
}

async function upsertFile({filename, originalName, title, size, uploadedAt}) {
    await query(`
        INSERT INTO md_files (filename, original_name, title, size, uploaded_at)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (filename) DO UPDATE SET
            original_name = EXCLUDED.original_name,
            title = EXCLUDED.title,
            size = EXCLUDED.size,
            uploaded_at = EXCLUDED.uploaded_at
    `, [
        filename,
        originalName || filename,
        title || '',
        Number(size) || 0,
        uploadedAt || nowIso()
    ]);
    return getFile(filename);
}

async function getFile(filename) {
    const {rows} = await query(`
        SELECT filename, original_name, title, size, uploaded_at
        FROM md_files
        WHERE filename = $1
    `, [filename]);
    return mapRow(rows[0]);
}

async function getAllFiles() {
    const {rows} = await query(`
        SELECT filename, original_name, title, size, uploaded_at
        FROM md_files
        ORDER BY uploaded_at DESC
    `);
    return rows.map(mapRow);
}

async function deleteFile(filename) {
    await query('DELETE FROM md_files WHERE filename = $1', [filename]);
}

module.exports = {
    upsertFile,
    getFile,
    getAllFiles,
    deleteFile
};
