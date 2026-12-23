'use strict';
/*
 * Expressions and local variables of the decompiler (lib/dec, lib/vm/registers.js): programs with a known source go through the test
 * compiler, the clean-up of the evaluator's output, the decompiler and the idioms.
 *
 *   1. random programs still print the same
 *   2. small programs come back the way they were written, apart from names and layout
 */
const { compile } = require('./minicompiler');
const { mess } = require('./mess');
const { generate } = require('./generator');
const { runSource, same, firstDifference, Suite } = require('./harness');
const { heads } = require('./bench/similarity');
const { simplifyFn } = require('../lib/vm/simplify');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const { separateNames } = require('../lib/dec/names');
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const { E, S, T, Up, block, fn, program } = require('../lib/ir/ir');

const SECONDS = Number(process.env.SECONDS) || 12; // for the random programs
const DIALECTS = [['luau', 'roblox'], ['lua51', 'lua51'], ['cfx', 'fivem'], ['luajit', 'luajit']];

const suite = new Suite('expressions');
const print = (ast, dialect) => (printer.print ? printer.print(ast, { dialect }) : printer.make({}).blk(ast.main.body));

function roundTrip(source, { seed = 1, style = {}, isMessy = false, dialect = 'luau', profile = 'roblox' } = {}) {
  let program = compile(source, { seed, style });
  if (isMessy) program = mess(program, { seed });
  for (const id in program.fns) simplifyFn(program.fns[id]);
  const ast = decompile(program, { dialect });
  improve(ast, { dialect, profile });
  separateNames(ast);
  return print(ast, dialect);
}

// ---- 1. behaviour ----

const first = Number(process.env.SEED) || 1, end = Date.now() + SECONDS * 1000;
for (let seed = first; seed < first + 400 && Date.now() < end; seed++) {
  const [dialect, profile] = DIALECTS[seed % DIALECTS.length], source = generate(seed, 40, { luau: dialect === 'luau' }), expected = runSource(source);
  for (const isMessy of [false, true]) {
    const label = `random program ${seed}${isMessy ? ', obfuscated' : ''}, ${dialect}`;
    suite.test(label, () => {
      const text = roundTrip(source, { seed, isMessy, dialect, profile }), result = runSource(text);
      if (!same(expected, result)) throw new Error(firstDifference(expected, result));
    });
  }
}

// what is easily lost when a branch becomes an expression
const VALUES = {
  'the variable of a loop in code that ends the loop around it as well': `
    local function find(last, isEnough)
      local n = 0
      repeat
        n = n + 1
        for i = 1, n do
          if i == last then
            print("found", i)
            return nil
          end
        end
      until n > 3 or isEnough
    end
    for last = 1, 5 do print(find(last, false)) print(find(last, true)) end`,
  'a call in a test that decides nothing, because the test behind it always fails': `
    local function test(x)
      local function show(i) print("show", i) return i end
      if show(5) and x then
        if not x then print(function() x = 4 end) end
      end
      if not show(6) or x then
        if not (show(7) or x) then print(function() x = 8 end) end
      end
      return x
    end
    print(test(1)) print(test(false)) print(test(nil))`,
  'a boolean made of values that are none': `
    local function test(x, y)
      local isBoth, isNone, a, b = not not (x and y or nil), not (x and y or nil), nil, nil
      if not (x and y or nil) then a = false else a = y end
      if not (x and y or nil) then b = y else b = true end
      return isBoth, isNone, a, b
    end
    print(test(1, 2)) print(test(nil, 2)) print(test(1, nil)) print(test(false, false))`,
  'one value of a call': `
    local function two(a) return a, 7 end
    local function first(a) return false or (two(a)) end
    print(first(1)) print(nil or (two(2))) print(#{ nil or (two(3)) }, #{ two(3) }, (two(4)))`,
};
for (const [label, source] of Object.entries(VALUES)) {
  suite.test(label, () => {
    const expected = runSource(source);
    for (let seed = 1; seed <= 12; seed++) for (const isMessy of [false, true]) {
      const result = runSource(roundTrip(source, { seed, isMessy }));
      if (!same(expected, result)) throw new Error(`seed ${seed}: ${firstDifference(expected, result)}`);
    }
  });
}

// ---- 2. shape ----

const STYLE = { numfor: 'pre', genfor: 'gen', capture: 'val', results: 'copy', bools: 'value' };

const SHAPES = {
  'locals that are used once': `
    local function check(player)
      local isMuted = player:GetAttribute("Muted")
      if isMuted == true then return false end
      local level = getLevel(player)
      if level < 10 then return false end
      return player.Name ~= "x"
    end
    local distance = (a.Position - b.Position).Magnitude
    print(distance, check)`,
  'temporaries of long expressions': `
    local root = game:GetService("Players").LocalPlayer.Character.Head
    root.Position = Vector3.new(root.Position.X, 5 + root.Position.Y * 2, 0)
    print(root:GetChildren(), #root:GetChildren(), root.Name .. ": " .. tostring(root.Size))`,
  'locals nobody reads': `
    local Players = game:GetService("Players")
    local Lighting = game:GetService("Lighting")
    local Debris = game:GetService("Debris")
    game:GetService("TweenService")
    local ok, message = pcall(Players.Kick, Players)
    if ok then print(ok) end`,
  'one variable that is assigned again': `
    local text = read("file")
    text = text:gsub("a", "b")
    text = text:gsub("c", "d")
    print(text)
    local name = tostring(text) .. "."
    print(name, name)`,
  'an if in an if': `
    local function find(character)
      if character then
        local root = character:FindFirstChild("Root")
        if root then
          root.Size = 2
          print(root)
        end
      end
    end
    print(find, find)`,
  'loops whose body is the next value': `
    local function top(node, look)
      local found = look()
      while not found do found = look() end
      while node.parent do node = node.parent end
      local item = node.first
      while item do item = item.next end
      print("done")
      return node, found, item
    end
    print(top, top)`,
  'and in the value of a local': `
    local filters = frame:FindFirstChild("Filters")
    local region = filters and filters:FindFirstChild("Region")
    local box = region and region:FindFirstChild("Box")
    if not box then return end
    box.Text = "x"
    print(box)`,
  'a variable that is replaced by one of its fields': `
    local function find(storage)
      local folder = storage:FindFirstChild("A")
      folder = folder and folder:FindFirstChild("B")
      folder = folder and folder:FindFirstChild("C")
      print(folder)
      local first = storage.First
      first = first or first.Second
      print(first)
    end
    print(find, find)`,
  'conditions with several comparisons': `
    local function allowed(player)
      if me.Team and me.Team.Name == "Marines" and player.Team and player.Team == me.Team then return false end
      return true
    end
    print(allowed, allowed)`,
  'a clock or a value of the host in the table that is stored': `
    local entries = {}
    local start = 0
    local function touch(player, x)
      entries[player.Name] = { lastUpdate = tick(), at = Vector3.new(x, 0, start) }
      entries.color = Color3.fromRGB(x, x, x)
    end
    local function reset()
      entries = {}
      start = os.clock()
    end
    print(touch, touch, reset, reset)`,
  'loop variables nobody reads': `
    for key, player in pairs(list) do print(player) end
    for i = 1, 3 do print("x") end`,
  'a table with a name': `
    local args = { "Buso", true }
    local remote = game:WaitForChild("Remote")
    remote:FireServer(unpack(args))
    remote:Destroy()
    send({ key = { x = 1 }, "Buso", { 1, 2 } })`,
};

for (const [name, source] of Object.entries(SHAPES)) {
  suite.test(name, () => {
    const wanted = heads(source).lines.join('\n'), text = roundTrip(source, { style: STYLE }), got = heads(text).lines.join('\n');
    if (got !== wanted) throw new Error(`not the shape of the source, got ${got.split("\n").filter(x => !wanted.includes(x)).join(" // ")} instead of ${wanted.split("\n").filter(x => !got.includes(x)).join(" // ")}`);
  });
}

// ---- 3. idioms: source text in, source text out ----

const IDIOMS = [
  ['alias of a global', 'local g = game\nlocal function f() return g.Players end\nprint(f, f, g)', 'local function f()\n    return game.Players\nend\nprint(f, f, game)'],
  ['alias of a global the program assigns', 'local old = print\nprint = nil\nold(1)\nold(2)', 'local old = print\nprint = nil\nold(1)\nold(2)'],
  ['alias of the source of a FiveM event', 'local src = source\nWait(0)\nf(src)\nf(src)', 'local src = source\nWait(0)\nf(src)\nf(src)'],
  ['brackets around the last value', 'local a = (...)\nlocal b, c = 1, (f())\nlocal d, e = (f())\nprint(a, b, c, d, e, (...))', 'local a = ...\nlocal b, c = 1, f()\nlocal d, e = (f())\nprint(a, b, c, d, e, (...))'],
  ['generic for over a table', 'for k, v in t, nil, nil do\n    print(k, v)\nend', 'for k, v in t do\n    print(k, v)\nend'],
  ['generic for over one result', 'for k in f(), nil, nil do\n    print(k)\nend', 'for k in f(), nil do\n    print(k)\nend'],
  ['loop variable with another value later on', 'for _, x in ipairs(t) do\n    local y = x\n    if y.z then\n        y = y.z\n    end\n    print(y)\nend', 'for _, x in ipairs(t) do\n    if x.z then\n        x = x.z\n    end\n    print(x)\nend'],
  ['loop variable next to a copy that changes', 'for i = 1, 3 do\n    local y = i\n    if t[i] then\n        y = t[i]\n    end\n    print(y)\nend', 'for i = 1, 3 do\n    local y = i\n    if t[i] then\n        y = t[i]\n    end\n    print(y)\nend'],
  ['condition nobody needs', 'local function f(on)\n    if on then\n        g()\n    else\n        g()\n    end\nend\nf(1)\nf(2)', 'local function f(on)\n    g()\nend\nf(1)\nf(2)'],
  ['results that go to globals', 'local a, b = f()\ny = b\nx = a\nprint(x, y)', 'x, y = f()\nprint(x, y)'],
  ['results that go to fields', 'local function g(t)\n    local a, b = f()\n    t.x = a\n    t.y = b\nend\ng(g)', 'local function g(t)\n    t.x, t.y = f()\nend\ng(g)'],
  ['results that go to fields in another order', 'local function g(t)\n    local a, b = f()\n    t.y = b\n    t.x = a\nend\ng(g)', 'local function g(t)\n    local a, b = f()\n    t.y = b\n    t.x = a\nend\ng(g)'],
  ['results for a table and its field', 'local t = g()\nlocal function h()\n    return t\nend\nlocal a, b = f()\nt = a\nt.x = b\nprint(h, h)', 'local t = g()\nlocal function h()\n    return t\nend\nlocal a, b = f()\nt = a\nt.x = b\nprint(h, h)'],
  ['a step of a field', 'local function g(t)\n    local old = t.n\n    t.n = old + 1\nend\ng(g)', 'local function g(t)\n    t.n += 1\nend\ng(g)'],
  ['a step of a field of a table that a call may exchange', 'local t = g()\nlocal function h()\n    t = g()\n    return 1\nend\nlocal old = t.n\nt.n = old + h()\nprint(h, h)', 'local t = g()\nlocal function h()\n    t = g()\n    return 1\nend\nlocal old = t.n\nt.n = old + h()\nprint(h, h)'],
  ['unpack from the first item on', 'f(unpack(t, 1))\nf(table.unpack(t, 1))\nf(unpack(t, 2))\nf(unpack(t, 1, n))', 'f(unpack(t))\nf(table.unpack(t))\nf(unpack(t, 2))\nf(unpack(t, 1, n))'],
];
const lines = text => text.trim().split('\n').map(l => l.trim()).filter(Boolean).join('\n');

for (const [name, source, expected] of IDIOMS) {
  suite.test(name, () => {
    const ast = parse(source);
    improve(ast, { dialect: 'luau', profile: 'roblox' });
    const got = lines(print(ast, 'luau'));
    if (got !== lines(expected)) throw new Error(`expected\n${lines(expected)}\ngot\n${got}`);
  });
}

// ---- 4. statements whose parts the VM evaluates in another order than the source ----

// The VM reads the variable of the table when it stores, behind the call: `r1 = who; r2 = f(); last[r1] = r2`.
const storeOf = name => program('main', {
  main: fn('main', { blocks: { 0: block(0, [
    S.set(E.reg(1), E.table([])), S.set(E.reg(2), E.str('a')),
    S.set(E.reg(3), E.closure('F1', [Up.reg(1), Up.reg(2)])), S.set(E.reg(4), E.closure('F2', [Up.reg(1), Up.reg(2)])),
    S.call(E.call(E.global('print'), [E.reg(3), E.reg(4)])),
  ], T.return([])) } }),
  F1: fn('F1', { parent: 'main', nups: 2, blocks: { 0: block(0, [
    S.set(E.reg(1), E.up(2)), S.mcall('c1', E.call(E.global(name), [])), S.set(E.reg(2), E.res('c1', 1)), S.setidx(E.up(1), E.reg(1), E.reg(2)),
  ], T.return([])) } }),
  F2: fn('F2', { parent: 'main', nparams: 1, nups: 2, blocks: { 0: block(0, [S.set(E.up(2), E.param(1)), S.set(E.up(1), E.table([]))], T.return([])) } }),
});
for (const [label, name, wanted] of [
  ['asking for the time changes no variable', 'tick', /^\s*\w+\[\w+\] = tick\(\)$/m],
  ['an unknown function may change the table that is stored into', 'compute', /^\s*local (\w+) = \w+\n\s*local (\w+) = compute\(\)\n\s*\w+\[\1\] = \2$/m],
]) {
  suite.test(label, () => {
    const ast = decompile(storeOf(name), { dialect: 'luau' });
    improve(ast, { dialect: 'luau', profile: 'roblox' });
    const text = print(ast, 'luau').replace(/\n\s*\n/g, '\n');
    if (!wanted.test(text)) throw new Error(text);
  });
}

// local entry = data and data.list and data.list[1]; return entry and entry.url or nil     with everything but data in one register
suite.test('a value that is tested and then used is complete, even if its register is used again', () => {
  const r = E.reg, field = (o, k) => E.index(o, E.str(k)), arm = to => T.arm([], T.goto(to)), test = (e, yes, no) => T.if(e, arm(yes), arm(no));
  const ast = decompile(program('main', {
    main: fn('main', { blocks: { 0: block(0, [S.set(r(1), E.closure('F1', [])), S.call(E.call(E.global('print'), [r(1), r(1)]))], T.return([])) } }),
    F1: fn('F1', { parent: 'main', nparams: 1, blocks: {
      0: block(0, [S.set(r(1), E.param(1))], test(r(1), 1, 2)),
      1: block(1, [S.set(r(2), field(r(1), 'list'))], T.goto(3)),
      2: block(2, [S.set(r(2), r(1))], T.goto(3)),
      3: block(3, [], test(r(2), 4, 5)),
      4: block(4, [S.set(r(3), field(r(1), 'list')), S.set(r(2), E.index(r(3), E.num(1)))], T.goto(5)),
      5: block(5, [], test(r(2), 6, 7)),
      6: block(6, [S.set(r(2), field(r(2), 'url'))], T.goto(7)),
      7: block(7, [], test(r(2), 9, 8)),
      8: block(8, [S.set(r(2), E.nil())], T.goto(9)),
      9: block(9, [], T.return([r(2)])),
    } }),
  }), { dialect: 'luau' });
  improve(ast, { dialect: 'luau', profile: 'roblox' });
  const text = print(ast, 'luau');
  if (!/local (\w+) = (\w+) and \2\.list and \2\.list\[1\]\s+return \1 and \1\.url or nil/.test(text)) throw new Error(text);
});

suite.test('an interpreter that joins texts from the left adds no brackets', () => {
  const join = (...operands) => operands.reduce((l, r) => E.bin('..', l, r));
  const ast = decompile(program('main', { main: fn('main', { blocks: { 0: block(0, [
    S.set(E.reg(1), E.global('a')), S.set(E.reg(2), E.global('b')), S.set(E.reg(3), E.global('c')),
    S.set(E.reg(4), join(E.reg(1), E.str(':'), E.reg(2), E.str(':'), E.reg(3))), // one instruction
    S.set(E.reg(5), join(E.reg(1), E.reg(2))), S.set(E.reg(5), join(E.reg(5), E.reg(3))), // two of them: the author wrote brackets
    S.call(E.call(E.global('print'), [E.reg(4), E.reg(5)])),
  ], T.return([])) } }) }), { dialect: 'luau' });
  improve(ast, { dialect: 'luau', profile: 'roblox' });
  const text = print(ast, 'luau').trim();
  if (!text.endsWith('print(v1 .. ":" .. v2 .. ":" .. v3, (v1 .. v2) .. v3)')) throw new Error(text);
});

suite.test('numbers the engine stores in single precision are as short as possible', () => {
  const ast = parse('print(Vector3.new(543.7999877929688, 0.1, -364.79998779296875), Color3.new(0.8627451062202454, 1, 0.5), math.max(543.7999877929688, 1))');
  improve(ast, { dialect: 'luau', profile: 'roblox' });
  const text = print(ast, 'luau').replace(/\s+/g, ' ').trim();
  const wanted = 'print(Vector3.new(543.8, 0.1, -364.8), Color3.new(0.8627451, 1, 0.5), math.max(543.7999877929688, 1))';
  if (text !== wanted) throw new Error(`expected ${wanted}\n        got      ${text}`);
});

suite.test('a colour that was stored in single precision is written in bytes', () => {
  const colours = {
    '0.2235294133424759, 1, 0.0784313753247261': 'fromRGB(57, 255, 20)',
    '0.8627451062202454, 1, 0.5': 'new(0.8627451, 1, 0.5)', // half of 255 is no byte
    '0.20000000298023224, 0.4000000059604645, 0': 'new(0.2, 0.4, 0)',
    '0.376471, 1, 0.168627': 'new(0.376471, 1, 0.168627)',
    '1, 1, 1': 'new(1, 1, 1)',
  };
  for (const [numbers, wanted] of Object.entries(colours)) {
    const ast = parse(`print(Color3.new(${numbers}))`);
    improve(ast, { dialect: 'luau', profile: 'roblox' });
    const text = print(ast, 'luau').trim();
    if (text !== `print(Color3.${wanted})`) throw new Error(`expected ${wanted}, got ${text}`);
  }
});

suite.test('a choice between two tables with one value each is an if-expression, in Luau only', () => {
  const source = `local function two() return 1, 2 end
for i, flag in ipairs({ true, false }) do
  print((flag and { false } or { two() })[1], (i > 1 and { two() } or { nil })[1], (flag and { i, 2 } or { 3 })[1])
end`;
  const improved = dialect => { const ast = parse(source); improve(ast, { dialect, profile: 'roblox' }); return print(ast, dialect).replace(/\s+/g, ' '); };
  const text = improved('luau'), wanted = 'print(if flag then false else two(), if i > 1 then two() else nil, (flag and { i, 2 } or { 3 })[1])';
  if (!text.includes(wanted)) throw new Error(`expected ${wanted}\n        got      ${text}`);
  if (!same(runSource(source), runSource(text))) throw new Error(firstDifference(runSource(source), runSource(text)));
  if (/ if .* then .* else /.test(improved('lua51'))) throw new Error(improved('lua51'));
});

suite.test('a step of a field without an operator for it', () => {
  const ast = parse('local function g(t)\n    local old = t.n\n    t.n = old + 1\nend\ng(g)');
  improve(ast, { dialect: 'lua51', profile: 'lua51' });
  const text = print(ast, 'lua51');
  if (!/local (\w+) = (\w+)\.n\s+\2\.n = \1 \+ 1/.test(text)) throw new Error(text);
});

suite.test('two answers of the host keep their order', () => {
  const ast = decompile(compile('local a = tick() local b = tick() print(b - a)', { seed: 1, style: STYLE }), { dialect: 'luau' });
  improve(ast, { dialect: 'luau', profile: 'roblox' });
  const text = print(ast, 'luau');
  if (!/local (\w+) = tick\(\)\s+(local (\w+) = tick\(\)\s+print\(\3 - \1\)|print\(tick\(\) - \1\))/.test(text)) throw new Error(text);
});

suite.finish();
