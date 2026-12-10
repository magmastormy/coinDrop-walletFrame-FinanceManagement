// Request values can arrive as objects (for example ?walletId[$ne]=x or {"walletId":{"$ne":null}}),
// and an object used in a query filter becomes a query operator. These helpers only let a plain
// 24-character hex string through, so a request value can never turn into an operator.
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

// Returns the id as a string when it is a valid ObjectId (string or ObjectId instance), otherwise null
const toIdString = (value) => {
    if (value === undefined || value === null) return null;
    const asString = typeof value === 'string' ? value : (typeof value === 'object' && typeof value.toHexString === 'function' ? value.toHexString() : null);
    return typeof asString === 'string' && OBJECT_ID_PATTERN.test(asString) ? asString : null;
};

// Returns the list as id strings, or null when it is not an array or holds anything that is not an id
const toIdStrings = (values) => {
    if (!Array.isArray(values)) return null;
    const ids = values.map(toIdString);
    return ids.every(Boolean) ? ids : null;
};

module.exports = { toIdString, toIdStrings };
