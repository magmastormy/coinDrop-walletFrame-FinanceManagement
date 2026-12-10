// Only used by Jest: the app itself runs as plain CommonJS on Node.
// Some dependencies (htmlparser2 and friends) ship ESM only, so Jest needs to convert them.
module.exports = (api) => {
    api.cache.using(() => process.env.NODE_ENV);
    return {
        plugins: [
            '@babel/plugin-transform-export-namespace-from',
            '@babel/plugin-transform-modules-commonjs'
        ]
    };
};
