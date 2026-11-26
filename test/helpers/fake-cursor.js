'use strict';
// A stand-in for @cursor/sdk: records what was asked, streams scripted text, and never calls the network.
const sleep = ms => new Promise(r => setTimeout(r, ms));

const catalog = [
  { id: 'gpt-5', displayName: 'GPT-5' },
  { id: 'grok-4.7', displayName: 'Grok 4.7', aliases: ['grok'], parameters: [
    { id: 'reasoning_effort', values: [{ value: 'low' }, { value: 'high' }] }, { id: 'fast', values: [{ value: 'true' }, { value: 'false' }] }],
    variants: [{ displayName: 'Grok 4.7 High Fast', params: [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }] }] },
];

function fakeSdk(script = {}) {
  const sdk = { created: [], sent: [], closed: 0, cancelled: 0, script, auth: { status: 'logged-in' }, logins: 0, disposed: 0 };
  sdk.JsonlLocalAgentStore = class { constructor(dir) { this.dir = dir; } };
  sdk.Cursor = {
    auth: { status: async () => sdk.auth, login: async () => { sdk.logins++; sdk.auth = { status: 'logged-in' }; return { apiKey: 'test' }; } },
    models: {
      list: async () => {
        if (sdk.script.hangModels === true) return new Promise(() => {});
        if (sdk.script.hangModels) await sdk.script.hangModels;
        return catalog;
      },
    },
  };
  sdk.Agent = {
    disposeLocalStores: async () => { sdk.disposed++; },
    create: async opts => {
      if (sdk.script.createError) throw new Error(sdk.script.createError);
      if (sdk.script.hangCreate === true) return new Promise(() => {});
      if (sdk.script.hangCreate) await sdk.script.hangCreate;
      sdk.created.push(opts);
      return {
        async send(prompt, o = {}) {
          if (sdk.script.hangSend === true) return new Promise(() => {});
          if (sdk.script.hangSend) await sdk.script.hangSend;
          sdk.sent.push(prompt);
          const { deltas = [], result = { status: 'finished', result: 'ok' }, hang = false, delay = 0 } = sdk.script;
          let done;
          const finished = new Promise(r => { done = r; });
          const run = {
            wait: () => finished,
            cancel: async () => {
              sdk.cancelled++;
              if (sdk.script.cancelDelay) await sleep(sdk.script.cancelDelay);
              done({ status: 'cancelled' });
            },
          };
          (async () => {
            for (const text of deltas) if (o.onDelta) await o.onDelta({ update: { type: 'text-delta', text } });
            if (delay) await sleep(delay);
            if (!hang) done(result);
          })();
          return run;
        },
        close() { sdk.closed++; },
      };
    },
  };
  return sdk;
}

module.exports = { fakeSdk, catalog, sleep };
