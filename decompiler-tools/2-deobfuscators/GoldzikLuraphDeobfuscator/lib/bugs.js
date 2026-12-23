'use strict';

/** An exception that nobody expected is a bug of this tool. One line for the user: what it says, and the place in our code. */
function internalError(error) {
  const place = /[\\/]((?:lib|test)[\\/][^()\n]*?\.js:\d+)/.exec(error.stack || '');
  return `internal error: ${String(error.message || error).split('\n')[0]}${place ? ` (${place[1].replace(/\\/g, '/')})` : ''}`;
}

module.exports = { internalError };
