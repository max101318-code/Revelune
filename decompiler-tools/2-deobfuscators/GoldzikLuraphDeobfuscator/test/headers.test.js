'use strict';
// Headers of generic loops (lib/dec/idioms/headers.js).
const { parse } = require('../lib/lang/parser');
const { print } = require('../lib/lang/printer');
const { improve } = require('../lib/dec/idioms');
const { Suite } = require('./harness');

const suite = new Suite('headers');
const plain = text => text.replace(/\s+/g, ' ').trim();
const becomes = (label, source, wanted) => suite.test(label, () => {
  const ast = parse(source);
  improve(ast, { dialect: 'luau' });
  const got = plain(print(ast, { dialect: 'luau' }));
  if (got !== plain(wanted)) throw new Error(`expected ${plain(wanted)}\n    got      ${got}`);
});

becomes('a call at the end of the list', `
  local children, value = workspace:GetChildren()
  for _, child in next, children, value do child:Destroy() end`,
'for _, child in next, workspace:GetChildren() do child:Destroy() end');

becomes('declarations between the call and the loop', `
  local children, value = workspace:GetChildren()
  local model
  local best = 0
  for _, child in next, children, value do if child.Size > best then best = child.Size model = child end end
  print(model, best)`, `
  local best = 0
  local model
  for _, child in next, workspace:GetChildren() do if child.Size > best then best = child.Size model = child end end
  print(model, best)`);

becomes('one result is not all results', `
  local children = workspace:GetChildren()
  for _, child in next, children do child:Destroy() end
  print(children)`, `
  local children = workspace:GetChildren()
  for _, child in next, children do child:Destroy() end
  print(children)`);

becomes('a result that is used again', `
  local children, value = workspace:GetChildren()
  for _, child in next, children, value do child:Destroy() end
  print(children)`, `
  local children, value = workspace:GetChildren()
  for _, child in next, children, value do child:Destroy() end
  print(children)`);

becomes('nil at the end', 'for k, v in next, list, nil do print(k, v) end', 'for k, v in next, list do print(k, v) end');
becomes('nil that cuts off the other results of a call', 'for k in f(), nil, nil do print(k) end', 'for k in f(), nil do print(k) end');
becomes('nil behind the arguments of the function', 'local function f(...) for k in ..., nil do print(k) end end f(1)', 'local function f(...) for k in ..., nil do print(k) end end f(1)');

suite.finish();
