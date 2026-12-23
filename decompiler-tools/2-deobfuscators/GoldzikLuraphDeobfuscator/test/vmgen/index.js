'use strict';
/*
 * Makes protected scripts with known contents: a source is compiled to bytecode and shipped together with an interpreter for it, both
 * randomised the way Luraph does it. The result behaves like the source; it is a test tool, not a protection.
 *
 *   generate(source, { seed, style, host, features, base, readable }) -> Lua source text
 *     style     'classic' (v1 - v12), 'v14' (v13/v14), 'v15'
 *     host      'luau', 'lua51', 'luajit', 'lua54', 'fivem'
 *     features  { name: value } fixes features of the style that are otherwise drawn from the seed
 *     base      'random' (default) or 'plain': features not mentioned take their simplest value
 *     readable  identifiers show what they are for
 *   plan(options) -> { style, host, features }    what generate would choose
 *   STYLES[style].FEATURES                        name -> { values, doc }, the first value is the simplest one
 */
const { parse } = require('../../lib/lang/parser');
const { HOSTS } = require('./hosts');
const { compile } = require('./compiler');
const { streams, Names, finish } = require('./text');
const { stage } = require('./loader');

const STYLES = { classic: require('./classic'), v14: require('./v14'), v15: require('./v15') };

// Features that concern only the text of the script, common to all styles
const TEXT_FEATURES = {
  numerals: { values: [false, true], doc: 'integers are written in hexadecimal and, for Luau, in binary and with underscores' },
  minify: { values: [false, true], doc: 'everything on one line' },
};

function featuresOf(style) { return { ...STYLES[style].FEATURES, ...TEXT_FEATURES }; }

function plan({ seed = 1, style = 'v14', host = 'luau', features = {}, base = 'random' }) {
  if (!STYLES[style]) throw new Error(`vmgen: unknown style '${style}', there are ${Object.keys(STYLES).join(', ')}`);
  if (!HOSTS[host]) throw new Error(`vmgen: unknown host '${host}', there are ${Object.keys(HOSTS).join(', ')}`);
  const table = featuresOf(style), stream = streams(seed), chosen = {};
  for (const name of Object.keys(features)) if (!table[name]) throw new Error(`vmgen: style '${style}' has no feature '${name}'`);
  for (const [name, { values, hosts = {}, rare, onlyIfAsked }] of Object.entries(table)) {
    const possible = values.filter(v => !hosts[v] || hosts[v](HOSTS[host]));
    if (name in features) {
      if (!values.includes(features[name])) throw new Error(`vmgen: ${name} can be ${values.join(', ')}`);
      if (!possible.includes(features[name])) throw new Error(`vmgen: ${name}=${features[name]} does not exist on ${host}`);
      chosen[name] = features[name];
    } else {
      const rng = stream(`feature ${name}`);
      chosen[name] = base === 'plain' || onlyIfAsked ? possible[0] : rng.pick(possible);
      if (chosen[name] === rare && rng.chance(0.7)) [chosen[name]] = possible;
    }
  }
  STYLES[style].normalise(chosen, features);
  return { style, host, features: chosen };
}

function generate(source, options = {}) {
  const { style, host: hostName, features } = plan(options);
  const host = HOSTS[hostName], stream = streams(options.seed === undefined ? 1 : options.seed);
  const { compilerOptions, build, prologue = () => null } = STYLES[style];
  const compileText = (...texts) => compile(texts.map(text => parse(text, { dialect: host.dialect })), compilerOptions(features));
  const sources = [prologue(features, host, stream('prologue')), source].filter(text => text !== null);
  const write = (purpose, template) => {
    const names = new Names(stream(`${purpose} names`), options.readable);
    const text = names.expand(template(names)).replace(/\n\s*\n/g, '\n').trimStart();
    return finish(text, { ...features, host, rng: stream(`${purpose} numerals`) });
  };
  const script = write('script', names => build({ program: compileText(...sources), host, features, stream, names, compileText }));
  return features.stage ? write('stage', names => stage(names, host, script)) : script;
}

module.exports = { generate, plan, STYLES, HOSTS };
