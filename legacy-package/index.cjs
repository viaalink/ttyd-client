const client = require('@viaalink/ttyd-client');

// Preserve legacy `const exexViaTTYD = require('asd-ttyd-client')` callable export
// while exposing all new named exports on the function object.
module.exports = Object.assign(client.exexViaTTYD, client);
