'use strict';
const test = require('node:test'), assert = require('node:assert');
const { detectSecrets } = require('../src/explain/secrets');

test('detectSecrets flags secret-named assignments with literal values', () => {
  assert.deepEqual(detectSecrets('api_key = "abc"'), ['api_key']);
  assert.deepEqual(detectSecrets('AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENG'), ['AWS_SECRET_ACCESS_KEY']);
  assert.deepEqual(detectSecrets('dbPassword = "hunter2"'), ['dbPassword']);
  assert.deepEqual(detectSecrets("openaiApiKey: 'x'"), ['openaiApiKey']);
  assert.deepEqual(detectSecrets('GITHUB_TOKEN = "abc"'), ['GITHUB_TOKEN']);
  assert.deepEqual(detectSecrets('private-key: `val`'), ['private-key']);
  assert.deepEqual(detectSecrets('user_credentials = "secret"'), ['user_credentials']);
});

test('detectSecrets flags known token and key value formats', () => {
  assert.ok(detectSecrets('AKIAIOSFODNN7EXAMPLE').includes('AWS access key'));
  assert.ok(detectSecrets('ghp_1234567890abcdefghij123456').includes('GitHub token'));
  assert.ok(detectSecrets('sk-1234567890abcdefghij1234').includes('API key (sk-)'));
  assert.ok(detectSecrets('xoxb-12345-abcde').includes('Slack token'));
  assert.ok(detectSecrets('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc').includes('JWT'));
  assert.ok(detectSecrets('-----BEGIN RSA PRIVATE KEY-----\nABC\n-----END RSA PRIVATE KEY-----').includes('private key'));
});

test('detectSecrets does not flag env lookups, non-secret identifiers, or functions', () => {
  assert.deepEqual(detectSecrets('password = os.environ["PW"]'), []);
  assert.deepEqual(detectSecrets('tokenizer = Tokenizer()'), []);
  assert.deepEqual(detectSecrets('def check_password(p):'), []);
  assert.deepEqual(detectSecrets('rejectUnauthorized: false'), []);
  assert.deepEqual(detectSecrets('secret == "compare"'), []);
});
