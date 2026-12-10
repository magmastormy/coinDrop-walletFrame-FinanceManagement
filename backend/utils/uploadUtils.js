const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const ALLOWED_DIRS = [
    path.resolve(__dirname, '../../uploads'),
    path.resolve(process.cwd(), 'uploads'),
    os.tmpdir()
];

// Deletes an uploaded temp file, but only when it really sits inside an upload or temp folder
const removeUploadedFile = async (filePath) => {
    if (typeof filePath !== 'string' || !filePath) return;

    const resolved = path.resolve(filePath);
    const inside = ALLOWED_DIRS.some((dir) => resolved.startsWith(dir + path.sep));
    if (!inside) return;

    await fs.unlink(resolved).catch(() => {});
};

// A stored file name that keeps only a safe extension of the original upload
const safeUploadExtension = (originalName) => {
    const ext = path.extname(String(originalName || '')).toLowerCase();
    return /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
};

module.exports = { removeUploadedFile, safeUploadExtension };
