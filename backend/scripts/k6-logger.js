// k6 runs scripts in its own JS runtime, so the Node/winston logger can't be loaded here.
// Debug lines stay quiet unless the run is started with -e K6_DEBUG=1.
const debugEnabled = typeof __ENV !== 'undefined' && __ENV.K6_DEBUG === '1';

const logger = {
  debug: (...args) => {
    if (debugEnabled) console.log(...args);
  },
  info: (...args) => console.log(...args),
  error: (...args) => console.error(...args),
};

export default logger;
