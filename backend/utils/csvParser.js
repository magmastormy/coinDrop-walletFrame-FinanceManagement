/**
 * Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, commas/newlines inside quotes)
 * @param {string} text - Raw CSV content
 * @returns {Array<Array<string>>} Rows of cell values (empty lines are dropped)
 */
const MAX_CSV_LENGTH = 5 * 1024 * 1024;

const parseCsv = (text) => {
    if (String(text || '').length > MAX_CSV_LENGTH) {
        const error = new Error('CSV file is too large');
        error.statusCode = 413;
        throw error;
    }

    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    const content = String(text || '').replace(/^﻿/, '');

    for (let i = 0; i < content.length; i++) {
        const char = content[i];

        if (inQuotes) {
            if (char === '"' && content[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (char === '"') {
                inQuotes = false;
            } else {
                cell += char;
            }
        } else if (char === '"') {
            inQuotes = true;
        } else if (char === ',') {
            row.push(cell.trim());
            cell = '';
        } else if (char === '\n' || char === '\r') {
            if (char === '\r' && content[i + 1] === '\n') {
                i++;
            }
            row.push(cell.trim());
            cell = '';
            if (row.some(value => value !== '')) {
                rows.push(row);
            }
            row = [];
        } else {
            cell += char;
        }
    }

    row.push(cell.trim());
    if (row.some(value => value !== '')) {
        rows.push(row);
    }

    return rows;
};

module.exports = { parseCsv };
