const assert = require('node:assert');
const { toContacts, sample, evaluate, cell, parseCSV, DEFAULTS } = require('./app.js');

const run = (contacts, rules = {}, extra = {}) => evaluate({ contacts, rules: { ...DEFAULTS, ...rules }, decisions: {}, mx: {}, ...extra });

assert.deepStrictEqual(parseCSV('a,b\r\n"x, ""y""",2\n'), [['a', 'b'], ['x, "y"', '2']]);
assert.throws(() => toContacts('name,phone\na,1'), /header row/);
assert.strictEqual(cell('=1+1'), '"\'=1+1"');

const two = toContacts('First Name,Last Name,Company,Title,Employees,Country,Email\nAna,Diaz,Acme,VP Sales,500,US,adiaz@acme.com\nBo,Lin,Acme,Director of IT,500,US,\n');
const [known, built] = run(two);
assert.strictEqual(known.status, 'Qualified');
assert.strictEqual(built.email, 'blin@acme.com');       // learned flast pattern
assert.strictEqual(built.status, 'Review');             // score 65 is below 78
assert.strictEqual(run(two, {}, { mx: { 'acme.com': true } })[1].status, 'Qualified');
assert.strictEqual(run(two, {}, { mx: { 'acme.com': false } })[0].status, 'Rejected');
assert.strictEqual(run(two, { suppress: 'acme.com' })[0].status, 'Rejected');
assert.strictEqual(run(two, {}, { decisions: { 1: { verdict: 'Qualified' } } })[1].status, 'Qualified');

const counts = {};
run(sample()).forEach(p => counts[p.status] = (counts[p.status] || 0) + 1);
console.log('ok', counts);
